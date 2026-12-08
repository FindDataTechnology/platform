// test/mcp-roster-verify.test.mjs — the install-time roster proof (sh4-domains 1.5)
//
// Live failure it encodes: a pack install reported `fd-commitment-registry:
// installed`, mcp.patch.yml held the entry, the platform preflight answered
// `initialize 200` — and the child's own tool registry mounted 11 servers /
// 101 tools with zero `mcp__fd-commitment-registry__*`. The response said
// installed anyway. These cases pin the read-back: declared-but-absent gets
// exactly one idle restart, then a bounded re-read, and the answer rides back.
import test from "node:test";
import assert from "node:assert/strict";
import { missingDeclaredServers, createMcpRosterVerifier } from "../server/dsh-mcp-delivery.js";

const quiet = { log: () => {}, warn: () => {} };

test("missingDeclaredServers: unique names, trims, empty-tolerant", () => {
  assert.deepEqual(missingDeclaredServers(["a", " b ", "a", ""], ["a"]), ["b"]);
  assert.deepEqual(missingDeclaredServers([], ["a"]), []);
  assert.deepEqual(missingDeclaredServers(["a"], []), ["a"]);
  assert.deepEqual(missingDeclaredServers(null, null), []);
});

test("verified without restart when every declared server is mounted", async () => {
  let restarts = 0;
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => ({ byServer: { fleet: 7, "fd-commitment-registry": 6 } }),
    restart: async () => { restarts += 1; },
    log: quiet,
  });
  const res = await verify(["fd-commitment-registry"]);
  assert.equal(res.verified, true);
  assert.equal(res.repaired, false);
  assert.deepEqual(res.missing, []);
  assert.equal(restarts, 0);
});

test("one idle restart, then the bounded re-read proves the mount", async () => {
  let restarts = 0;
  let reads = 0;
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => {
      reads += 1;
      return reads === 1 ? { byServer: { fleet: 7 } } : { byServer: { fleet: 7, "fd-commitment-registry": 6 } };
    },
    restart: async () => { restarts += 1; },
    log: quiet,
    settleMs: 100,
    pollMs: 10,
  });
  const res = await verify(["fd-commitment-registry"]);
  assert.equal(res.repaired, true);
  assert.equal(res.verified, true);
  assert.equal(restarts, 1);
  assert.ok(reads >= 2);
});

test("still absent after the restart: verified false and the miss is named", async () => {
  let restarts = 0;
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => ({ byServer: { fleet: 7 } }),
    restart: async () => { restarts += 1; },
    log: quiet,
    settleMs: 40,
    pollMs: 10,
  });
  const res = await verify(["fd-commitment-registry"]);
  assert.equal(res.repaired, true);
  assert.equal(res.verified, false);
  assert.deepEqual(res.missing, ["fd-commitment-registry"]);
  assert.equal(restarts, 1);
});

test("busy child: repair is deferred, never a mid-turn restart", async () => {
  let restarts = 0;
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => ({ byServer: {} }),
    restart: async () => { restarts += 1; },
    isBusy: () => true,
    log: quiet,
  });
  const res = await verify(["fd-commitment-registry"]);
  assert.equal(res.deferred, true);
  assert.equal(res.verified, false);
  assert.equal(restarts, 0);
});

test("registry unreadable: verified false, error surfaced, no blind restart", async () => {
  let restarts = 0;
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => { throw new Error("dsh runtime not started"); },
    restart: async () => { restarts += 1; },
    log: quiet,
  });
  const res = await verify(["fd-commitment-registry"]);
  assert.equal(res.verified, false);
  assert.match(res.error, /dsh runtime not started/);
  assert.equal(restarts, 0);
});

test("nothing declared: no registry read, no restart", async () => {
  let calls = 0;
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => { calls += 1; return { byServer: {} }; },
    restart: async () => { throw new Error("must not restart"); },
    log: quiet,
  });
  const res = await verify([]);
  assert.equal(res.verified, true);
  assert.equal(calls, 0);
});

test("repair:false only reports the miss", async () => {
  let restarts = 0;
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => ({ byServer: {} }),
    restart: async () => { restarts += 1; },
    log: quiet,
  });
  const res = await verify(["fd-commitment-registry"], { repair: false });
  assert.equal(res.verified, false);
  assert.equal(restarts, 0);
});

// 2026-12-08 (cell 3fdc): `server is disconnected (fd-commitment-registry)`.
// The child knew why — mcp-client published `failed` / `lastError` — but the
// roster only reported a name list, so "not mounted" and "mounted then dropped"
// looked identical from the platform. The child now reports `connectState`
// beside `byServer`; it must reach the install response unchanged.
test("connectState: a declared server that failed to connect is named with its lastError", async () => {
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => ({
      byServer: { fleet: 7 },
      connectState: {
        "fd-commitment-registry": {
          state: "failed",
          lastError: "mcp-client(fd-commitment-registry): startup timed out",
          reason: "unclosed-generation",
          closeConfirmed: false,
          cleanupError: "MCP cleanup did not settle",
        },
        fleet: { state: "connected", toolCount: 7, connectedAt: 1 },
      },
    }),
    restart: async () => {},
    log: quiet,
    settleMs: 20,
    pollMs: 5,
  });
  const res = await verify(["fd-commitment-registry"]);
  assert.equal(res.verified, false);
  assert.equal(res.connectState["fd-commitment-registry"].connectState, "failed");
  assert.match(res.connectState["fd-commitment-registry"].lastError, /startup timed out/);
  assert.equal(res.connectState["fd-commitment-registry"].closeConfirmed, false);
  // Undeclared servers are not echoed back.
  assert.equal(res.connectState.fleet, undefined);
});

test("connectState: a healthy mount reports connected, and a server the child never instantiated says so", async () => {
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => ({ byServer: { "fd-commitment-registry": 6 }, connectState: { "fd-commitment-registry": { state: "connected", toolCount: 6 } } }),
    restart: async () => {},
    log: quiet,
  });
  const ok = await verify(["fd-commitment-registry"]);
  assert.equal(ok.verified, true);
  assert.equal(ok.connectState["fd-commitment-registry"].connectState, "connected");

  const absent = createMcpRosterVerifier({
    toolRegistry: async () => ({ byServer: {} }),
    restart: async () => {},
    log: quiet,
    settleMs: 20,
    pollMs: 5,
  });
  const res = await absent(["fd-commitment-registry"]);
  assert.equal(res.verified, false);
  assert.deepEqual(res.missing, ["fd-commitment-registry"]);
  // No connectState entry at all → the child never created the client (roster
  // problem), which is a different root cause from `failed` (connect problem).
  assert.equal(res.connectState?.["fd-commitment-registry"], undefined);
});
