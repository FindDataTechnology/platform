// ── Gateway ⇄ cell transport ─────────────────────────────────────────────────
//
// Two directions, one rule: the identity headers a cell trusts are built from
// the gateway's VERIFIED identity and never copied from the client. A caller
// that sets `X-Forwarded-Email` on the way in has that value dropped here, so
// the header a cell sees can only ever be the one the gateway authenticated.

import http from "node:http";
import { connect } from "node:net";
import { GATEWAY_SECRET_HEADER } from "../server/auth.js";
import { pickLang, renderCellDownPage } from "./cell-down.js";

// Paths the browser never loads as a document: their failures must stay
// programmatic JSON. Mirrors gateway/index.js's SPA-fallback exclusion so the
// two cannot disagree about what "a navigation" is.
const PROGRAMMATIC_PATH = /^\/(?:api\/|external\/|auth\/|assets\/|zhiyu\/embed\/|zhiyu\/join\/|zhiyu\/widget)/;

/** A browser asking for a page (not an API/asset/ws) — gets the recoverable shell. */
export function isNavigationRequest(req) {
  if (req.method !== "GET") return false;
  if (typeof req.accepts === "function" && !req.accepts("html")) return false;
  const pathName = req.path || String(req.url || "/").split("?")[0] || "/";
  if (pathName === "/healthz" || pathName === "/readyz") return false;
  return !PROGRAMMATIC_PATH.test(pathName);
}

/**
 * One place decides what an unreachable cell looks like: a 503 HTML shell for
 * navigations, a 502 JSON error (byte-for-byte unchanged) for everything else.
 */
export function respondCellDown(req, res, err) {
  if (res.headersSent) return res.destroy(); // fail a half-stream; end() leaves a truncated body hanging
  if (isNavigationRequest(req)) {
    res.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(renderCellDownPage({ lang: pickLang(req.headers?.["accept-language"]), retrySecs: 5 }));
    return;
  }
  // Never hand err.message to the client: a transport error names the
  // executor's loopback host:port ("connect ECONNREFUSED 127.0.0.1:3123").
  // The caller gets a generic message; the address is redacted before logging.
  console.error(`[cell-down] ${redactAddress(err?.message ?? String(err))}`);
  res.writeHead(502, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "Cell unavailable" }));
}

/** Replace IP:port occurrences so an operator log never carries the address. */
export function redactAddress(message) {
  return String(message)
    .replace(/(?:\d{1,3}\.){3}\d{1,3}:\d+/g, "<host:port>")
    .replace(/\[[0-9a-f:]+\]:\d+/gi, "<host:port>");
}

/**
 * One failure branch for a cell that failed to START (registry.ensure threw),
 * not just one whose upstream dropped mid-request. A cold-start spawn failure
 * is the same "cell down" condition a page navigation must survive, so a
 * browser asking for a document gets the recoverable shell; API/asset callers
 * keep a programmatic JSON error. Demo capacity is an expected, benign refusal
 * (openspec: mp-demo-mode) and stays a friendly machine-readable 503.
 */
export function respondCellStartFailure(req, res, err) {
  if (err?.code === "demo_capacity") {
    return res.status(503).json({ error: err.friendly, code: "demo_capacity" });
  }
  return respondCellDown(req, res, err);
}

// Headers a proxy terminates rather than forwards. `host` is deliberately kept:
// the cell should see the public origin it is serving, not the loopback port.
const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

const IDENTITY_HEADERS = [
  "x-forwarded-email",
  "x-forwarded-groups",
  "x-forwarded-roles",
  "x-forwarded-role-admin",
  "x-forwarded-roles-self",
  "x-forwarded-layout",
  GATEWAY_SECRET_HEADER,
];

// Machine-caller headers (no platform identity): the ORIGINAL request headers
// pass through minus hop-by-hop and identity — a webhook's content-type and
// content-length are load-bearing (the cell's body parsers skip a request with
// no content-type; forwarding only a synthetic header set silently empties the
// body — the fd-prod lesson that cost a day).
export function machineHeaders(req, secret) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const name = key.toLowerCase();
    if (IDENTITY_HEADERS.includes(name)) continue;
    if (HOP_BY_HOP.includes(name)) continue;
    headers[name] = value;
  }
  headers[GATEWAY_SECRET_HEADER] = secret;
  return headers;
}

export function forwardedHeaders(req, user, secret, { keepUpgrade = false, roleHeaders = null, layoutHeader = null } = {}) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const name = key.toLowerCase();
    if (IDENTITY_HEADERS.includes(name)) continue;
    if (!keepUpgrade && HOP_BY_HOP.includes(name)) continue;
    headers[name] = value;
  }
  headers["x-forwarded-email"] = user.email;
  headers["x-forwarded-groups"] = (user.groups || []).join(",");
  // Business-role assignment (role-system): stamped by the gateway from its
  // own store, never copied from the caller — the IDENTITY_HEADERS skip above
  // drops any client-supplied value first.
  if (roleHeaders) {
    headers["x-forwarded-roles"] = roleHeaders.roles;
    headers["x-forwarded-role-admin"] = roleHeaders.admin;
    headers["x-forwarded-roles-self"] = roleHeaders.self ?? "0";
  }
  // The deployment layout layer (layout-configuration): same channel, same
  // rule — gateway-owned, client-supplied values dropped above. Absent when
  // the document is empty, and the cell falls through to its own copy.
  if (layoutHeader) headers["x-forwarded-layout"] = layoutHeader;
  headers[GATEWAY_SECRET_HEADER] = secret;
  if (keepUpgrade) {
    // A handshake we replay verbatim, so the upgrade headers the client sent
    // are part of the request rather than hop-by-hop noise.
    headers.connection = "Upgrade";
    headers.upgrade = req.headers.upgrade || "websocket";
  }
  return headers;
}

// A shard that accepts the TCP connection and then never answers hangs the
// request forever: the user waits with no bound and passive health never
// learns the executor is dead. `SHARD_UPSTREAM_TIMEOUT_MS` bounds connect +
// the first answer (HTTP response headers / the WS handshake; 0 disables);
// a stream that has started answering is never cut off.
const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000;
const MAX_UPSTREAM_TIMEOUT_MS = 2 ** 31 - 1; // setTimeout overflows above this and fires at 1ms
const TIMEOUT_RETRY_AFTER_SECS = 30; // mirrors router.js's RETRY_AFTER_SECS
export const TIMEOUT_RETRY_AFTER = String(TIMEOUT_RETRY_AFTER_SECS);

export function upstreamTimeoutMs(raw = process.env.SHARD_UPSTREAM_TIMEOUT_MS) {
  const text = raw == null ? "" : String(raw).trim();
  if (text === "") return DEFAULT_UPSTREAM_TIMEOUT_MS;
  const ms = Number(text);
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_UPSTREAM_TIMEOUT_MS) return DEFAULT_UPSTREAM_TIMEOUT_MS;
  return ms; // 0 disables
}

function upstreamTimeoutError(ms) {
  return Object.assign(new Error(`upstream did not respond within ${ms}ms`), { code: "ETIMEDOUT" });
}

/**
 * Abort `upstream` when no answer arrives within the deadline. Returns the
 * disarm to call once the first answer is in. For forwarding paths that build
 * their own request instead of calling proxyHttp/proxyUpgrade; without it a
 * silent executor hangs the caller just the same.
 */
export function armUpstreamTimeout(upstream, onTimeout) {
  const ms = upstreamTimeoutMs();
  if (ms <= 0) return () => {};
  const timer = setTimeout(() => {
    onTimeout(upstreamTimeoutError(ms));
    upstream.destroy();
  }, ms);
  return () => clearTimeout(timer);
}

// Bound a silent stream WITHOUT capping total duration (long SSE turns stay
// legal). 0 = disabled; upstream deaths are handled regardless.
function upstreamIdleTimeoutMs() {
  const n = Number(process.env.GATEWAY_PROXY_IDLE_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Relay an upstream response. If the cell dies AFTER its headers are on the
// wire, Node emits only `aborted`/`close` on the response — never `error` —
// and pipe() never ends `res`, so the client waits on a body that will never
// finish (UND_ERR_BODY_TIMEOUT). Destroy the client socket instead; `up.complete`
// separates a normal end from an abort (`close` fires for both).
function relayUpstream(up, res, target) {
  res.writeHead(up.statusCode, up.headers);
  const abort = (reason) => {
    if (res.writableEnded || res.destroyed) return;
    console.warn(
      `[gateway] upstream ${redactAddress(`${target.host}:${target.port}`)} ${reason} mid-body — closing client`,
    );
    res.destroy();
  };
  up.on("error", () => abort("errored"));
  up.on("close", () => {
    if (!up.complete) abort("closed");
  });
  const idle = upstreamIdleTimeoutMs();
  if (idle) up.setTimeout(idle, () => up.destroy(new Error("upstream idle timeout")));
  up.pipe(res);
}

export function proxyHttp(req, res, target) {
  const timeoutMs = upstreamTimeoutMs();
  let timedOut = false;
  let clientGone = false;
  const upstream = http.request(
    {
      host: target.host,
      port: target.port,
      method: req.method,
      path: req.originalUrl || req.url,
      headers: target.headers,
    },
    (up) => {
      clearTimeout(timer);
      relayUpstream(up, res, target);
    },
  );
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          const err = upstreamTimeoutError(timeoutMs);
          target.onError?.(err); // an executor that never answers is down
          if (!res.headersSent) {
            res.writeHead(503, { "content-type": "application/json", "retry-after": String(TIMEOUT_RETRY_AFTER_SECS) });
            res.end(JSON.stringify({ error: "upstream_timeout" }));
          } else {
            res.end();
          }
          upstream.destroy();
        }, timeoutMs)
      : null;
  // A client that gives up is not evidence the executor is down: abort quietly.
  res.once("close", () => {
    clearTimeout(timer);
    if (!res.writableEnded) {
      clientGone = true;
      upstream.destroy();
    }
  });
  upstream.on("error", (err) => {
    clearTimeout(timer);
    if (timedOut || clientGone) return; // already answered/reported, or the caller left
    target.onError?.(err);
    respondCellDown(req, res, err);
  });
  req.pipe(upstream);
}

// A door that must READ the body to pick a routing key, then forward the EXACT
// bytes it read (fd-bot's envelope names its binding inside the JSON, and the
// cell's own parser re-reads the same payload). One explicit content-length and
// one write — no stream left to pipe.
export function readBodyBounded(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        const err = new Error(`body exceeds ${limit} bytes`);
        err.code = "TOO_LARGE";
        reject(err);
        return; // stop buffering; the response is already on its way
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function proxyBufferedBody(req, res, body, target) {
  const headers = { ...target.headers, "content-length": String(body.length) };
  delete headers["transfer-encoding"];
  let timedOut = false;
  let clientGone = false;
  const upstream = http.request(
    {
      host: target.host,
      port: target.port,
      method: req.method,
      path: req.originalUrl || req.url,
      headers,
    },
    (up) => {
      disarm();
      relayUpstream(up, res, target);
    },
  );
  const disarm = armUpstreamTimeout(upstream, (err) => {
    timedOut = true;
    target.onError?.(err);
    if (!res.headersSent) {
      res.writeHead(503, { "content-type": "application/json", "retry-after": TIMEOUT_RETRY_AFTER });
      res.end(JSON.stringify({ error: "upstream_timeout" }));
    } else {
      res.end();
    }
  });
  res.once("close", () => {
    disarm();
    if (!res.writableEnded) {
      clientGone = true;
      upstream.destroy();
    }
  });
  upstream.on("error", (err) => {
    disarm();
    if (timedOut || clientGone) return; // already answered/reported, or the caller left
    target.onError?.(err);
    respondCellDown(req, res, err);
  });
  upstream.end(body);
}

// WebSocket stickiness is implicit: the same authenticated user resolves to the
// same cell record every time, so a reconnect lands on the same process while
// it lives. Done at the socket level (replay the request head, then pipe both
// directions) because the `ws` upgrade handshake has to reach the cell intact.
export function proxyUpgrade(req, socket, head, target) {
  // A target with no port is not a cell (e.g. a refusal value that leaked
  // through a caller). connect() would THROW synchronously here and the
  // uncaught exception takes the whole gateway — every user's cell — down.
  // One bad upgrade must cost one socket, nothing more.
  if (!target || !target.port) {
    socket.destroy();
    return;
  }
  const upstream = connect(target.port, target.host);
  const timeoutMs = upstreamTimeoutMs();
  let connected = false;
  let answered = false;
  let clientGone = false;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          if (answered) return;
          target.onError?.(upstreamTimeoutError(timeoutMs));
          socket.write(
            `HTTP/1.1 503 Service Unavailable\r\nRetry-After: ${TIMEOUT_RETRY_AFTER_SECS}\r\nConnection: close\r\n\r\n`,
          );
          socket.destroy();
          upstream.destroy();
        }, timeoutMs)
      : null;
  const failUpstream = (err) => {
    clearTimeout(timer);
    if (clientGone) return; // the caller left; not evidence the executor is down
    target.onError?.(err);
    socket.destroy();
    upstream.destroy();
  };
  // A client-side socket error/close is not evidence the executor is down.
  const failSocket = () => {
    clearTimeout(timer);
    clientGone = true;
    upstream.destroy();
  };
  upstream.once("error", failUpstream);
  upstream.once("data", () => {
    // The executor answered the handshake (or spoke first): the deadline is met.
    // shortcut: any first byte counts as answered — a truncated 101 is left to
    // the client's own handshake parser rather than re-armed here.
    answered = true;
    clearTimeout(timer);
  });
  socket.once("error", failSocket);
  socket.once("close", () => {
    clearTimeout(timer);
    clientGone = true; // learn nothing from an upstream error after the caller left
    if (!connected) upstream.destroy();
  });
  upstream.once("connect", () => {
    connected = true;
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [name, value] of Object.entries(target.headers)) {
      for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item}`);
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
}
