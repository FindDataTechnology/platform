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
