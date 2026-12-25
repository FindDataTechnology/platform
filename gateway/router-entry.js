#!/usr/bin/env node
// ── Shard router entrypoint (openspec: park-platform-cells-across-nodes 4.1) ──
//
//   SHARD_COUNT=2 SHARD_EXECUTORS=hostA:3100,hostB:3100 node gateway/router-entry.js
//
// The runnable binding for gateway/router.js: it owns a plain HTTP listener,
// the shard count, the executor address table and the persistent override map.
// It owns NO cell state and NO data root — the executor registries do.
//
// Identity is reused from gateway/identity.js, the SAME resolver the executor
// gateway runs. A Logto-only door here would silently 401 mini-program and
// universal-client users (they authenticate with platform JWTs, not cookies).

import http from "node:http";
import { createHash, createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRouter, isConnectFailure, RETRY_AFTER_SECS } from "./router.js";
import { proxyHttp } from "./proxy.js";
import { createMigrationFlags, createShardOverrides } from "./shard.js";

// Structured shard-decision observation, opt-in via SHARD_DECISION_LOG=1 (the
// default is silent). It prints a prefix, never the email: the log answers
// "which shard did this request land on, and why" for L3 acceptance and
// troubleshooting without putting PII on stdout.
//
// The prefix is a keyed HMAC, not a bare SHA-256: an unkeyed hash of an email is
// dictionary-matchable from the log alone. Without a key the log fails closed;
// the old unkeyed prefix survives only behind an explicit opt-in for local
// debugging.
const decisionLogEnabled = () => process.env.SHARD_DECISION_LOG === "1";
const logKey = () => process.env.SHARD_LOG_HMAC_KEY || process.env.SESSION_SECRET || "";
const normalizeEmail = (email) => String(email || "").trim().toLowerCase();
let warnedNoKey = false;

function emailHashPrefix(email) {
  const key = logKey();
  const input = normalizeEmail(email);
  if (key) return createHmac("sha256", key).update(input).digest("hex").slice(0, 12);
  if (process.env.SHARD_DECISION_LOG_ALLOW_UNKEYED !== "1") {
    if (!warnedNoKey) {
      warnedNoKey = true;
      console.error(
        "[shard-decision] disabled: set SHARD_LOG_HMAC_KEY or SESSION_SECRET " +
          "(or SHARD_DECISION_LOG_ALLOW_UNKEYED=1 for the legacy unkeyed hash)",
      );
    }
    return null;
  }
  return createHash("sha256").update(input).digest("hex").slice(0, 12);
}

function logShardDecision(picked) {
  if (!decisionLogEnabled() || picked.error === "unauthenticated") return;
  const prefix = emailHashPrefix(picked.user?.email);
  if (!prefix) return;
  const event = { emailHashPrefix: prefix, shard: picked.shard, via: picked.via };
  if (picked.error) event.status = 503;
  console.log(`[shard-decision] ${JSON.stringify(event)}`);
}

/** Parse `host:port,host:port` into one executor per shard. Loud on drift. */
export function parseExecutors(raw, count) {
  const entries = String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (entries.length !== count) {
    throw new Error(`SHARD_EXECUTORS must list exactly SHARD_COUNT (${count}) host:port entries, got ${entries.length}`);
  }
  return entries.map((entry) => {
    const sep = entry.lastIndexOf(":");
    const host = sep > 0 ? entry.slice(0, sep) : "";
    const port = Number(entry.slice(sep + 1));
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`invalid SHARD_EXECUTORS entry "${entry}" (want host:port)`);
    }
    return { host, port };
  });
}

/**
 * Build the HTTP server that wires createRouter to a real listener.
 * Exported so the unit test can supply a resolver/forwarders without Logto
 * network discovery.
 */
export function createRouterServer({ count, executors, overrides = null, migrationFlags = null, resolveUser, forwardHttp, forwardUpgrade }) {
  const router = createRouter({ count, executors, overrides, migrationFlags, resolveUser, forwardHttp, forwardUpgrade });
  const forward = forwardHttp ?? proxyHttp;

  // The login/branding/health surface has no identity yet, so shard selection
  // cannot apply. It always goes to shard 0 — the shard that runs the legacy
  // gateway (Logto register, MP bind, /api/config, /healthz). Without this the
  // router would 401 the very requests that CREATE a session. Empty/missing
  // shard 0 is a 503, never a fallback to another shard (D4).
  const PUBLIC_PREFIXES = ["/auth/", "/api/mp/", "/api/auth/"];
  // `/api/health` belongs here next to `/healthz`: probes carry no session
  // cookie, and the shard-0 health handler distinguishes "platform dead" from
  // "identity degraded" for edge/monitor readers (server.js /api/health).
  const PUBLIC_EXACT = new Set(["/healthz", "/api/config", "/api/health"]);
  const isPublic = (url) => {
    const p = String(url || "").split("?")[0];
    return PUBLIC_EXACT.has(p) || PUBLIC_PREFIXES.some((prefix) => p.startsWith(prefix));
  };
  const first = executors[0];
  // API paths stay 401 at the router; everything else (pages, static assets,
  // the SPA shell) is forwarded unauthenticated to shard 0 so the executor can
  // redirect to login — otherwise a logged-out visitor gets a JSON 401 instead
  // of the sign-in page (2026-12-04 regression after the edge moved here).
  const isApiPath = (url) => String(url || "").split("?")[0].startsWith("/api/");
  function handle(req, res) {
    const picked = router.pick(req);
    logShardDecision(picked);
    if (picked.error === "unauthenticated") {
      if (first && first.port && (isPublic(req.url) || !isApiPath(req.url))) {
        // Shard 0 is the login/health shard; forwarding there while it is known
        // down reproduces the silent-void bug on the anonymous surface too.
        if (router.health.isDown(0)) {
          res.writeHead(503, { "content-type": "application/json", "retry-after": String(RETRY_AFTER_SECS) });
          res.end(JSON.stringify({ error: "shard_unavailable", reason: "shard_unhealthy", shard: 0 }));
          return;
        }
        // Same passive-health callback as the authenticated path: a transport
        // failure on the anonymous surface is evidence shard 0 is down, and the
        // next anonymous request must fail fast instead of paying the connect.
        forward(req, res, {
          host: first.host,
          port: first.port,
          headers: req.headers,
          onError: (err) => {
            if (isConnectFailure(err)) router.health.markDown(0);
          },
        });
        return;
      }
    }
    router.handleRequest(req, res);
  }

  const server = http.createServer(handle);
  server.on("upgrade", (req, socket, head) => router.handleUpgrade(req, socket, head));
  return { server, router, handle };
}

async function main() {
  const count = Number(process.env.SHARD_COUNT || 0);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`SHARD_COUNT must be a positive integer, got "${process.env.SHARD_COUNT ?? ""}"`);
  }
  const executors = parseExecutors(process.env.SHARD_EXECUTORS || "", count);
  const overrides = process.env.SHARD_OVERRIDES_FILE
    ? createShardOverrides({ file: process.env.SHARD_OVERRIDES_FILE })
    : null;
  // Optional: without a file the router cannot learn a cell is mid-migration,
  // so it routes normally (D3 flag simply off).
  const migrationFlags = process.env.SHARD_MIGRATING_FILE
    ? createMigrationFlags({ file: process.env.SHARD_MIGRATING_FILE })
    : null;

  // The router's own small data dir holds only the MP/app binding store; token
  // verification is stateless, so a missing file is the normal steady state.
  // Loaded here (not at module top) so the wiring stays testable without the
  // whole platform import graph / node_modules.
  const { createIdentity } = await import("./identity.js");
  const { resolveUser } = await createIdentity({ dataRoot: process.env.SHARD_DATA_DIR || "/tmp/shard-router" });

  const { server, router } = createRouterServer({ count, executors, overrides, migrationFlags, resolveUser });
  const port = Number(process.env.ROUTER_PORT || 3180);
  const host = process.env.ROUTER_HOST || "0.0.0.0";
  server.listen(port, host, () => {
    console.log(`[router] listening on ${host}:${port}, ${count} shard(s), overrides=${overrides ? "on" : "off"}`);
  });

  // Optional active probe: passive health only learns of a dead executor when a
  // user's request pays for it. Enabled by SHARD_ACTIVE_PROBE_SECS; unset/0
  // leaves passive-only behaviour. A timed-out probe counts as down.
  const probeSecs = Number(process.env.SHARD_ACTIVE_PROBE_SECS || 0);
  if (Number.isFinite(probeSecs) && probeSecs > 0) {
    const timer = setInterval(() => probeShards({ executors, health: router.health }), probeSecs * 1000);
    timer.unref();
    console.log(`[router] active probe every ${probeSecs}s`);
  }
}

/** Probe each executor's /healthz once and sync the router's passive flags. */
export async function probeShards({ executors, health, fetchImpl = fetch, timeoutMs = 2000 }) {
  await Promise.all(
    executors.map(async (ex, shard) => {
      if (!ex || !ex.port) return;
      try {
        const res = await fetchImpl(`http://${ex.host}:${ex.port}/healthz`, { signal: AbortSignal.timeout(timeoutMs) });
        health[res.ok ? "markUp" : "markDown"](shard);
      } catch {
        health.markDown(shard);
      }
    }),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[router] ${err.message}`);
    process.exit(1);
  });
}
