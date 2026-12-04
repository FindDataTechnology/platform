// ── Usage union tests (union-facet-wanxing-usage-telemetry) ─────────────────
//
// The curation board's usage column reads BOTH ledgers: the chat lane's per-cell
// pack_usage_events (keyed by pack id) and the wanxing facade's catalog
// `turns7d` (A2A + chat lanes, keyed by agent slug). A pack with only external
// traffic must stop rendering as "no usage": chatTurns=0, wanxingTurns7d>0,
// totalTurns>0.
//
//   node --test scripts/test-usage-union.mjs

import test from "node:test";
import assert from "node:assert/strict";

const { mergeUsageRows } = await import("../gateway/usage-union.js");

// Deployment bookkeeping rows carry the pack id; the public slug is slugFor(agentPath).
const dep = (packId, agentId) => ({ packId, agentPath: `packs/${packId}/${agentId}` });
const agent = (slug, turns7d) => ({ slug, turns7d });

test("a pack with only external (wanxing) traffic still reports usage", () => {
  const rows = mergeUsageRows({
    chatRows: [],
    deployments: [dep("p-data", "a1")],
    agents: [agent("packs-p-data-a1", 5)],
  });
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { packId: rows[0].packId, chatTurns: rows[0].chatTurns, wanxingTurns7d: rows[0].wanxingTurns7d, totalTurns: rows[0].totalTurns },
    { packId: "p-data", chatTurns: 0, wanxingTurns7d: 5, totalTurns: 5 },
  );
});

test("both lanes of the same pack merge into one row", () => {
  const rows = mergeUsageRows({
    chatRows: [{ packId: "p1", turns: 3, activeUsers: 2, lastUsedAt: 100 }],
    deployments: [dep("p1", "a1")],
    agents: [agent("packs-p1-a1", 2)],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chatTurns, 3);
  assert.equal(rows[0].wanxingTurns7d, 2);
  assert.equal(rows[0].totalTurns, 5);
  assert.equal(rows[0].activeUsers, 2);
});

test("several agents of one pack sum their turns7d", () => {
  const rows = mergeUsageRows({
    chatRows: [],
    deployments: [dep("p2", "a1"), dep("p2", "a2"), dep("p2", "a3")],
    agents: [agent("packs-p2-a1", 2), agent("packs-p2-a2", 3), agent("packs-p2-a3", 0)],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].wanxingTurns7d, 5);
  assert.equal(rows[0].totalTurns, 5);
});

test("an agent slug without a deployment mapping contributes nothing", () => {
  const rows = mergeUsageRows({
    chatRows: [],
    deployments: [],
    agents: [agent("packs-orphan-a1", 9)],
  });
  assert.deepEqual(rows, []);
});

test("chat-only packs and packless turns survive the merge", () => {
  const rows = mergeUsageRows({
    chatRows: [
      { packId: "p-chat", turns: 4, activeUsers: 1, lastUsedAt: 50 },
      { packId: null, turns: 1, activeUsers: 1, lastUsedAt: 10 },
    ],
    deployments: [],
    agents: [],
  });
  const byId = Object.fromEntries(rows.map((r) => [String(r.packId), r]));
  assert.equal(byId["p-chat"].chatTurns, 4);
  assert.equal(byId["p-chat"].totalTurns, 4);
  assert.equal(byId["null"].totalTurns, 1);
});

test("rows sort by totalTurns descending", () => {
  const rows = mergeUsageRows({
    chatRows: [{ packId: "small", turns: 1, activeUsers: 1, lastUsedAt: 0 }],
    deployments: [dep("big", "a1")],
    agents: [agent("packs-big-a1", 9)],
  });
  assert.deepEqual(rows.map((r) => r.packId), ["big", "small"]);
});
