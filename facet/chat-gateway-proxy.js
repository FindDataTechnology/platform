// ── Facet chat → 壹座 socket/REST relay (conversation-multi-agent-ux 2.4) ────
//
// facet's `#/chat` mounts 壹座's ChatPage — the same component, chat store and
// socket protocol as platform.finddatatech.cloud. That socket lives in the
// platform gateway (one cell per user); facet only raises HTTP on 3200, so
// without this relay the page loads but its WebSocket never upgrades (visible
// symptom: composer dead / connection-lost banner).
//
// The relay routes the browser to the SAME conversation backend 壹座 uses:
//   · WS upgrade on `/` → authenticate the facet session cookie, mint a
//     short-lived session-eligible app bearer (the same HS256 token
//     gateway/app-auth already verifies with MP_TOKEN_SECRET, shared by both
//     deployments), and pipe the socket to PLATFORM_INTERNAL_URL;
//   · the handful of conversation REST prefixes the chat surface calls
//     (history rename/delete, clusters, input requests, action approvals,
//     supply annotations) → same bearer, streamed through to the gateway.
// Identity stays facet's own (Logto cookie verified here); the browser never
// sees the bearer. Without PLATFORM_INTERNAL_URL / MP_TOKEN_SECRET the relay
// is inert, so local `facet board` keeps booting unchanged.
import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";

export const CHAT_GATEWAY_REST_PREFIXES = [
  // Runtime readiness gate polled by 壹座 ChatPage (`useRuntimeReady`): without
  // it `#/chat` never flips to ready and every prompt stays queued forever
  // ("Waking the workspace…") because facet's own server has no /api/ready.
  "/api/ready",
  "/api/chat-history",
  "/api/chat",
  "/api/clusters",
  "/api/input-requests",
  "/api/actions",
  "/api/supply-annotations",
  // Voice lane for the ACP chat composer: status + multipart transcription.
  "/api/voice",
];

export const CHAT_GATEWAY_TOKEN_TTL_SEC = 300;

/** HS256 bearer accepted by the platform gateway's app-auth door. */
export function mintChatGatewayToken(user, secret, nowMs = Date.now(), ttlSec = CHAT_GATEWAY_TOKEN_TTL_SEC) {
  const email = user?.email;
  if (!secret || typeof email !== "string" || !email) return "";
  const enc = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const iat = Math.floor(nowMs / 1000);
  const head = enc({ alg: "HS256", typ: "JWT" });
  const body = enc({
    sub: `facet:${email}`,
    email,
    groups: Array.isArray(user.groups) ? user.groups : [],
    iat,
    exp: iat + ttlSec,
  });
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

function upstreamTarget(upstream) {
  try {
    const url = new URL(String(upstream || ""));
    if (url.protocol !== "http:") return null;
    return { host: url.hostname, port: Number(url.port || 80), hostHeader: url.host };
  } catch {
    return null;
  }
}

/**
 * Stream the chat surface's REST prefixes to the platform gateway.
 * Mounted BEFORE express.json() so request bodies stay unread and pipeable.
 */
export function registerChatGatewayHttpProxy(app, { resolveUser, upstream, tokenSecret, log = console } = {}) {
  const target = upstreamTarget(upstream);
  if (!target || !tokenSecret) {
    log.warn?.("[facet] chat gateway HTTP relay disabled (PLATFORM_INTERNAL_URL / MP_TOKEN_SECRET unset)");
    return;
  }
  app.use((req, res, next) => {
    const path = req.path || "";
    const hit = CHAT_GATEWAY_REST_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
    if (!hit) return next();
    let user = null;
    try {
      user = resolveUser(req);
    } catch {
      user = null;
    }
    if (!user?.email) {
      return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    }
    const headers = { ...req.headers };
    delete headers.cookie;
    headers.host = target.hostHeader;
    headers.authorization = `Bearer ${mintChatGatewayToken(user, tokenSecret)}`;
    const upReq = httpRequest(
      { host: target.host, port: target.port, method: req.method, path: req.originalUrl, headers },
      (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    upReq.on("error", (err) => {
      if (!res.headersSent) res.status(502).json({ error: `platform gateway unreachable (${err.message})` });
      else res.destroy(err);
    });
    req.pipe(upReq);
  });
}

/** Pipe the root WebSocket upgrade (`/`) to the platform gateway as the facet user. */
export function attachChatGatewayWs(server, { resolveUser, upstream, tokenSecret, log = console } = {}) {
  const target = upstreamTarget(upstream);
  if (!target || !tokenSecret) {
    log.warn?.("[facet] chat gateway WS relay disabled (PLATFORM_INTERNAL_URL / MP_TOKEN_SECRET unset)");
    return;
  }
  server.on("upgrade", (req, socket, head) => {
    const path = String(req.url || "").split("?")[0];
    if (path !== "/") {
      // 非 chat 根的 upgrade（如跨机 expose 的 /agent 节点隧道）：别的监听器已接管
      // 就不要动 socket；没人接管才销毁（保持旧行为：未知 upgrade 一律拒绝）。
      if (!socket.__facetExposeHandled) socket.destroy();
      return;
    }
    let user = null;
    try {
      user = resolveUser(req);
    } catch {
      user = null;
    }
    if (!user?.email) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const token = mintChatGatewayToken(user, tokenSecret);
    const up = connect(target.port, target.host);
    let connected = false;
    up.once("error", () => socket.destroy());
    socket.once("error", () => up.destroy());
    socket.once("close", () => {
      if (!connected) up.destroy();
    });
    up.once("connect", () => {
      connected = true;
      const lines = [`GET ${req.url || "/"} HTTP/1.1`];
      for (const [name, value] of Object.entries(req.headers)) {
        const lower = name.toLowerCase();
        if (lower === "cookie" || lower === "authorization" || lower === "host") continue;
        for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item}`);
      }
      lines.push(`host: ${target.hostHeader}`);
      lines.push(`authorization: Bearer ${token}`);
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
  });
}