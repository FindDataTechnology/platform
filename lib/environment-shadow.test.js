// end-to-end shadow read — compose inventory → per-user pool → placement
// (openspec: virtualized-agent-environments)
//
// Unit files prove each piece; this proves the SEAM between them: real cell
// rows become environment facts, aggregate into a user's pool, and a new
// agent's environment gets a placement decision against the remaining capacity.
// Still pure — no IO, no spawning.

import assert from "node:assert/strict";
import { test } from "node:test";

const { environmentFactsFromCells } = await import("./environment-inventory.js");
const { poolShadowByUser } = await import("./agent-environment.js");
const { placeEnvironment } = await import("./environment-placement.js");

test("cell 行 → 用户池影子 → 为新 agent 环境做放置，整链一致", () => {
  // Two running cells for user u1 (each with calibrated footprint), one for u2.
  const cells = [
    { cellId: "c1", ownerEmail: "u1", state: "running", lastFootprintBytes: 600 * 1024 * 1024 },
    { cellId: "c2", ownerEmail: "u1", state: "unbound", lastFootprintBytes: 400 * 1024 * 1024 },
    { cellId: "c3", ownerEmail: "u2", state: "running", lastFootprintBytes: 800 * 1024 * 1024 },
  ];
  const facts = environmentFactsFromCells(cells);
  // ownerEmail maps to the env's userId.
  const envs = facts.map((f) => ({ ...f, userId: f.owner ?? "" }));

  // Each user's pool: u1 has 2048MB, u2 has 1024MB.
  const poolOf = (u) => (u === "u1" ? { memMB: 2048 } : { memMB: 1024 });
  const shadow = poolShadowByUser(envs, poolOf);

  // u1: declared 1000MB (600 hot + 400 cold), hot floor 600, well under 2048.
  assert.equal(shadow.u1.declaredTotals.memMB, 1000);
  assert.equal(shadow.u1.hotFloor.memMB, 600);
  assert.ok(shadow.u1.vsCap.memMB.ok);

  // Now place a NEW agent env for u1 needing browser + 500MB from candidate hosts.
  // Only the host that can still fit 500MB on its node should win.
  const decision = placeEnvironment({
    required: { capabilities: ["browser"], dims: { memMB: 500 } },
    candidates: [
      { hostId: "full", capabilities: { browser: true }, capacity: { memMB: 4096 }, used: { memMB: 3900 }, load: 1 }, // only 196 free
      { hostId: "roomy", capabilities: { browser: true }, capacity: { memMB: 8192 }, used: { memMB: 1000 }, load: 3 },
      { hostId: "nose", capabilities: { browser: false }, capacity: { memMB: 8192 }, used: { memMB: 0 }, load: 0 },
    ],
  });

  assert.equal(decision.chosen, "roomy", "满的与无能力的都不该被选中");
  assert.equal(decision.currentOk, false);
  assert.equal(decision.verdict, "eligible");
  // full 报容量不足、nose 报能力缺失，两者可区分
  assert.equal(decision.reasons.find((r) => r.hostId === "full").reason, "capacity_short");
  assert.equal(decision.reasons.find((r) => r.hostId === "nose").reason, "capability_missing");
});
