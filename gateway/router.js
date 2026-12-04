// ── Stateless shard router (openspec: park-platform-cells-across-nodes 1.2/1.3) ─
//
// The front door that sits in front of N executor gateways, one per node. It
// does exactly three things — authenticate, choose the user's shard, forward
// the connection — and owns NO cell state:
//
//   router (any node)  ──  shard = resolveShard(email) ──►  executor gateway A/B
//
// WHY IT MUST NOT HOLD A DATA ROOT: the executor's own persistent registry is
// the one source of truth for cell state (cell-lifecycle "持久注册表与执行体重建"),
// and the cell data it describes lives only on that executor's disk. A second
// copy of that state here would drift, and a router restart would then lose the
// only thing that knows where users are.
//
// WHY AN UNHEALTHY SHARD IS A 503 AND NOT A REROUTE: a cell's bytes are on one
// shard. Sending the request elsewhere either fails (empty directory) or spawns
// a fresh empty cell that looks exactly like data loss (design D4). So a shard
// with no reachable executor answers 503 + Retry-After, named by its index only.

import { resolveShard } from "./shard.js";
import { proxyHttp, proxyUpgrade } from "./proxy.js";

const RETRY_AFTER_SECS = 30;

function unavailableBody(shard, reason) {
  if (reason === "migrating") return JSON.stringify({ error: "cell_migrating" });
  return JSON.stringify({ error: "shard_unavailable", reason, shard });
}

/**
 * Build the router's HTTP/upgrade handlers.
 *
 * `resolveUser(req)` returns `{email, ...}` or null. It is injected because the
 * deployment already has one identity path (Logto cookie + mini-program/app
 * tokens); re-implementing it here would silently drop a client kind.
 *
 * `executors` is an array indexed by shard: `[{host, port}]`. A missing/empty
 * entry means "this shard has no healthy executor" and yields 503 — the same
 * answer as an executor the caller has already marked down.
 */
export function createRouter({
  count,
  executors,
  overrides = null,
  migrationFlags = null,
  resolveUser,
  forwardHttp = proxyHttp,
  forwardUpgrade = proxyUpgrade,
}) {
  if (!Number.isInteger(count) || count < 1) throw new RangeError(`createRouter: count must be a positive integer, got ${count}`);
  if (typeof resolveUser !== "function") throw new TypeError("createRouter: resolveUser is required");
  if (!Array.isArray(executors)) throw new TypeError("createRouter: executors must be an array indexed by shard");

  const healthy = (shard) => Boolean(executors[shard] && executors[shard].port);

  // Decide where a request goes, or why it cannot go anywhere. Never falls back
  // to another shard: `resolveShard` reports the error and this returns it.
  function pick(req) {
    const user = resolveUser(req);
    if (!user || !user.email) return { error: "unauthenticated" };
    // A cell mid-migration must serve nothing (design D3): a half-copied DB
    // answers with corruption. Checked before shard selection so neither the
    // old nor the new shard is asked to open it.
    if (migrationFlags && migrationFlags.isMigrating(user.email)) return { error: "migrating" };
    const decided = resolveShard(user.email, { count, overrides, healthy });
    // Carry the user (for the log's email hash) and the override/hash origin on
    // the error path too, so a 503 names the same decision a forward would.
    const via = decided.viaOverride ? "override" : "hash";
    if (decided.error) return { error: decided.error, shard: decided.shard, user, via };
    return { user, shard: decided.shard, target: executors[decided.shard], via };
  }

  function handleRequest(req, res) {
    const p = pick(req);
    if (p.error === "unauthenticated") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Authentication required" }));
      return;
    }
    if (p.error) {
      res.writeHead(503, { "content-type": "application/json", "retry-after": String(RETRY_AFTER_SECS) });
      res.end(unavailableBody(p.shard, p.error));
      return;
    }
    // The executor gateway re-authenticates the cookie/token itself and injects
    // its own verified identity into the cell; forwarding the original headers
    // is therefore sufficient and cannot smuggle a client-supplied identity,
    // because the executor trusts none of them from an unauthenticated source.
    forwardHttp(req, res, { host: p.target.host, port: p.target.port, headers: req.headers });
  }

  function handleUpgrade(req, socket, head) {
    const p = pick(req);
    if (p.error === "unauthenticated") {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (p.error) {
      socket.write(
        `HTTP/1.1 503 Service Unavailable\r\nRetry-After: ${RETRY_AFTER_SECS}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${unavailableBody(p.shard, p.error)}`,
      );
      socket.destroy();
      return;
    }
    forwardUpgrade(req, socket, head, { host: p.target.host, port: p.target.port, headers: req.headers });
  }

  return { handleRequest, handleUpgrade, pick };
}
