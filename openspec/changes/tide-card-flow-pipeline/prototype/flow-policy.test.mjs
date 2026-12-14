#!/usr/bin/env node
// Conformance tests for the card-flow policy kernel (change: tide-card-flow-pipeline).
//
// Lane note: `openspec/` is a declared non-unit lane (scripts/test-unit-shard-coverage.mjs
// OTHER_LANES: "openspec (change docs + archived fixtures, never unit-run)") — these tests
// run by hand with `node --test` and are the red/green evidence of this card, not CI units.
//
// The fixtures are the REAL ledger snapshot measured 2026-12-13 02:28 CST
// (sqlite3 ~/.facet/tide.db, NOWMS=1797100077509). A criterion that cannot go red on this
// snapshot is not a criterion (constraint: criterion-must-fire-on-real-data).

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_SEGMENT_PERMITS,
  admitBySegment,
  entitlements,
  globalOnlyAdmit,
  pairNeeds,
  planSegmentTurns,
  segmentCriterion,
  segmentOf,
  segmentWorkerAction,
  validateSegmentPermits,
  workerResidencyOk,
} from "./flow-policy.mjs";

// ── real snapshot (task_ledger grouped by kind) ─────────────────────────────
// kind | active | running | offered | queued
const SNAPSHOT = {
  active: { implement: 44, review: 61, verify: 31 },
  running: { implement: 3, review: 1, verify: 2 },
  offered: { implement: 19, review: 10, verify: 4 },
  queued: { implement: 5, review: 45, verify: 25 },
  // merge cards: ready 3 (oldest 1153 min), queued 22, offered 7
  mergeReady: 3,
  mergeQueued: 22,
  maxLive: 10,
};
const LIVE = 6; // 3 + 1 + 2 — running total in the snapshot
const GLOBAL_FREE = SNAPSHOT.maxLive - LIVE; // 4

function demandOf(snap = SNAPSHOT) {
  const d = {};
  for (const s of ["implement", "review", "verify"]) d[s] = snap.offered[s];
  d.merge = snap.mergeReady;
  return d;
}

test("今日快照上，现行「全局单闸」判据 MUST 红（判据能在真实数据上触发）", () => {
  const decision = globalOnlyAdmit({ demand: demandOf(), globalFree: GLOBAL_FREE });
  const verdict = segmentCriterion({
    decision,
    permits: DEFAULT_SEGMENT_PERMITS,
    used: SNAPSHOT.running,
    demand: demandOf(),
    globalFree: GLOBAL_FREE,
  });
  assert.equal(verdict.ok, false, "全局单闸在实测快照上必须被判红，否则本判据无意义");
  const codes = verdict.violations.map((v) => v.code);
  assert.ok(
    codes.includes("segment_over_permit") || codes.includes("segment_starved"),
    `expected over_permit/starved, got ${JSON.stringify(verdict.violations)}`,
  );
  // 具体红点：implement 吃满 4 槽（许可 4 - 在跑 3 = 1），review 许可 2 却 0 张进入
  const starved = verdict.violations.filter((v) => v.code === "segment_starved").map((v) => v.segment);
  assert.deepEqual(starved.sort(), ["merge", "review"], "review 与 merge 都被饿死");
});

test("段级 CONWIP 在今日快照上 MUST 绿，且不超许可", () => {
  const decision = admitBySegment({
    demand: demandOf(),
    permits: DEFAULT_SEGMENT_PERMITS,
    used: SNAPSHOT.running,
    globalFree: GLOBAL_FREE,
  });
  const verdict = segmentCriterion({
    decision,
    permits: DEFAULT_SEGMENT_PERMITS,
    used: SNAPSHOT.running,
    demand: demandOf(),
    globalFree: GLOBAL_FREE,
  });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.violations));
  // 允许量 = min(demand, permits - used)：implement 1 / review 2 / verify 0 / merge 1
  assert.deepEqual(decision.admitted.map((a) => `${a.segment}:${a.taskId}`).sort(), [
    "implement:i1",
    "merge:m1",
    "review:r1",
    "review:r2",
  ]);
  assert.equal(decision.admitted.length, GLOBAL_FREE);
  // verify 在跑 2/2 → 满段，被拒绝且点名
  const refusals = decision.refused.map((r) => r.segment);
  assert.ok(refusals.includes("verify"), "verify 满段必须被点名拒绝");
});

test("段许可之和大于 maxLive → fail-loud，不静默截断", () => {
  const ok = validateSegmentPermits({ implement: 4, review: 3, verify: 2, merge: 1 }, 10);
  assert.equal(ok.ok, true);
  const bad = validateSegmentPermits({ implement: 5, review: 4, verify: 3, merge: 2 }, 10);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "SEGMENT_PERMITS_OVER_MAX_LIVE");
  assert.equal(bad.sum, 14);
  assert.equal(bad.maxLive, 10);
});

test("entitlements 按 min(需求, 许可-在跑) 发放，超段在跑钳到 0 不给负数", () => {
  const ent = entitlements({
    permits: DEFAULT_SEGMENT_PERMITS, // implement 4 / review 3 / verify 2 / merge 1
    used: { implement: 3, review: 5, verify: 0, merge: 0 }, // review 在跑 5 > 许可 3
    demand: { implement: 19, review: 10, verify: 4, merge: 3 },
  });
  assert.deepEqual(ent, { implement: 1, review: 0, verify: 2, merge: 1 });
  assert.equal(ent.review, 0, "在跑超许可必须是 0，不能是 -2");
  assert.ok(Object.values(ent).every((v) => v >= 0), "任何段都不许出现负许可");
  const none = entitlements({ permits: DEFAULT_SEGMENT_PERMITS, used: {}, demand: {} });
  assert.deepEqual(none, { implement: 0, review: 0, verify: 0, merge: 0 }, "无需求 → 零许可");
});

test("缺省段许可之和 == maxLive(10)，开机不会自己 fail-loud", () => {
  const sum = Object.values(DEFAULT_SEGMENT_PERMITS).reduce((a, b) => a + b, 0);
  assert.equal(sum, 10, `DEFAULT_SEGMENT_PERMITS 合计 ${sum}，与默认 maxLive 10 不符`);
  assert.equal(validateSegmentPermits(DEFAULT_SEGMENT_PERMITS, 10).ok, true);
});

test("段许可缺段 → fail-loud（缺段的段会永久饥饿）", () => {
  const bad = validateSegmentPermits({ implement: 10 }, 10);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "SEGMENT_PERMITS_MISSING_SEGMENT");
  assert.deepEqual(bad.missing, ["review", "verify", "merge"]);
});

test("merge 卡按 --merge 后缀取段，不能按 kind 取（kind=review 恒取不到 merge）", () => {
  assert.equal(segmentOf({ taskId: "c-2.1--merge", kind: "review" }), "merge");
  assert.equal(segmentOf({ taskId: "c-2.1", kind: "review" }), "review");
  assert.equal(segmentOf({ taskId: "c-1.1", kind: "implement" }), "implement");
});

test("blocked 卡释放段许可（只在 done 释放会让 blocked 长占名额）", () => {
  const before = admitBySegment({
    demand: { review: 5 },
    permits: DEFAULT_SEGMENT_PERMITS,
    used: { review: 2 },
    globalFree: 3,
  });
  assert.equal(before.admitted.length, 1, "2/3 在跑 → 只剩 1 个许可");
  const after = admitBySegment({
    demand: { review: 5 },
    permits: DEFAULT_SEGMENT_PERMITS,
    used: { review: 1 }, // 一张 blocked 离段
    globalFree: 3,
  });
  assert.equal(after.admitted.length, 2, "blocked 离段后应恢复 2 个许可");
});

test("段内饱和但全局有槽 → 拒绝理由报 segment_full，不误导去调全局天花板", () => {
  const r = admitBySegment({
    demand: { review: 5 },
    permits: DEFAULT_SEGMENT_PERMITS,
    used: { review: 2 },
    globalFree: 3,
  });
  const refusal = r.refused.find((x) => x.segment === "review");
  assert.equal(refusal.reason, "segment_full");
  assert.equal(r.admitted.length, 1);
});

// ── R1 按件配对 needs ──────────────────────────────────────────────────────
test("产出件在盘 → 上游 blocked 也放行下游", () => {
  const r = pairNeeds({
    edges: [{ task: "x-1.1", via: "artifact", path: "notes/diff.md" }],
    upstreamStatus: { "x-1.1": "blocked" },
    upstreamWhitelist: ["notes/diff.md"],
    downstreamAcceptance: [],
    artifactExists: (p) => p === "notes/diff.md",
  });
  assert.equal(r.satisfied, true);
  assert.equal(r.pairedBy, "artifact");
});

test("产出件缺 → 保持 queued 并点名路径", () => {
  const r = pairNeeds({
    edges: [{ task: "x-1.1", via: "artifact", path: "notes/missing.md" }],
    upstreamStatus: { "x-1.1": "done" },
    upstreamWhitelist: ["notes/missing.md"],
    downstreamAcceptance: [],
    artifactExists: () => false,
  });
  assert.equal(r.satisfied, false);
  assert.equal(r.pending.length, 1);
  assert.equal(r.pending[0].task, "x-1.1");
  assert.equal(r.pending[0].path, "notes/missing.md");
  assert.equal(r.pending[0].reason, "artifact_missing");
});

test("缺 via 的边按整卡 done 解释，不被当成 artifact 放行", () => {
  const r = pairNeeds({
    edges: [{ task: "x-1.1", path: "notes/diff.md" }],
    upstreamStatus: { "x-1.1": "blocked" },
    upstreamWhitelist: ["notes/diff.md"],
    downstreamAcceptance: [],
    artifactExists: () => true,
  });
  assert.equal(r.satisfied, false);
  assert.equal(r.pending[0].reason, "upstream_not_done");
});

test("产出件必须同时出现在上游白名单或下游 acceptance 里，口头路径不算", () => {
  const r = pairNeeds({
    edges: [{ task: "x-1.1", via: "artifact", path: "notes/diff.md" }],
    upstreamStatus: { "x-1.1": "done" },
    upstreamWhitelist: ["src/a.js"],
    downstreamAcceptance: ["src/a.js"],
    artifactExists: () => true,
  });
  assert.equal(r.satisfied, false);
  assert.equal(r.pending[0].reason, "undeclared_artifact");
});

test("产出件路径越出 change 目录 → 不放行并点名（spec: 产出件须在 change 目录中存在）", () => {
  const r = pairNeeds({
    edges: [{ task: "x-1.1", via: "artifact", path: "../../outside/secret.md" }],
    upstreamStatus: { "x-1.1": "done" },
    upstreamWhitelist: ["../../outside/secret.md"],
    downstreamAcceptance: [],
    changeDir: "/tmp/change-A",
    artifactExists: () => true,
  });
  assert.equal(r.satisfied, false);
  assert.equal(r.pending[0].reason, "artifact_outside_change");
});

test("changeDir 内的相对路径照常放行", () => {
  const r = pairNeeds({
    edges: [{ task: "x-1.1", via: "artifact", path: "notes/diff.md" }],
    upstreamStatus: { "x-1.1": "blocked" },
    upstreamWhitelist: ["notes/diff.md"],
    downstreamAcceptance: [],
    changeDir: "/tmp/change-A",
    artifactExists: (p) => p === "notes/diff.md",
  });
  assert.equal(r.satisfied, true);
});

// ── R3 换段分批抑制 ────────────────────────────────────────────────────────
test("同 change 三张 review 齐备 → 只放一张进 verify，其余延后并落事件", () => {
  const r = planSegmentTurns({
    promotions: [
      { change: "A", taskId: "A-r1", from: "review", to: "verify" },
      { change: "A", taskId: "A-r2", from: "review", to: "verify" },
      { change: "A", taskId: "A-r3", from: "review", to: "verify" },
    ],
    perChangeCap: 1,
  });
  assert.deepEqual(r.admitted.map((p) => p.taskId), ["A-r1"]);
  assert.deepEqual(r.deferred.map((p) => p.taskId).sort(), ["A-r2", "A-r3"]);
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].kind, "tasks.segment_switch_deferred");
  assert.equal(r.events[0].detail.change, "A");
  assert.deepEqual(r.events[0].detail.deferred.sort(), ["A-r2", "A-r3"]);
});

test("同 change 推迟到不同段 → 每条事件报自己的段名", () => {
  const r = planSegmentTurns({
    promotions: [
      { change: "A", taskId: "A-i1", from: "implement", to: "review" },
      { change: "A", taskId: "A-r1", from: "review", to: "verify" },
      { change: "A", taskId: "A-v1", from: "verify", to: "merge" },
    ],
    perChangeCap: 1,
  });
  assert.deepEqual(r.admitted.map((p) => p.taskId), ["A-i1"]);
  assert.deepEqual(r.events.map((e) => e.detail.segment).sort(), ["merge", "verify"]);
  const verify = r.events.find((e) => e.detail.segment === "verify");
  const merge = r.events.find((e) => e.detail.segment === "merge");
  assert.deepEqual(verify.detail.deferred, ["A-r1"]);
  assert.deepEqual(merge.detail.deferred, ["A-v1"]);
});

test("抑制不跨 change 连坐", () => {
  const r = planSegmentTurns({
    promotions: [
      { change: "A", taskId: "A-r1", from: "review", to: "verify" },
      { change: "A", taskId: "A-r2", from: "review", to: "verify" },
      { change: "B", taskId: "B-r1", from: "review", to: "verify" },
    ],
    perChangeCap: 1,
  });
  assert.deepEqual(r.admitted.map((p) => p.taskId).sort(), ["A-r1", "B-r1"]);
  assert.deepEqual(r.deferred.map((p) => p.taskId), ["A-r2"]);
});

test("同段重派不计入跨段抑制", () => {
  const r = planSegmentTurns({
    promotions: [
      { change: "A", taskId: "A-i1", from: "implement", to: "implement", sameSegment: true },
      { change: "A", taskId: "A-i2", from: "implement", to: "implement", sameSegment: true },
      { change: "A", taskId: "A-r1", from: "implement", to: "review" },
    ],
    perChangeCap: 1,
  });
  assert.deepEqual(r.admitted.map((p) => p.taskId).sort(), ["A-i1", "A-i2", "A-r1"]);
  assert.equal(r.deferred.length, 0);
  assert.equal(r.events.length, 0);
});

// ── R4 段工人常驻化 ────────────────────────────────────────────────────────
test("连续三张卡只起一个 worker，空置超时才退出", () => {
  const seq = [];
  let idleMs = 0;
  for (const _ of ["c1", "c2", "c3"]) {
    seq.push(segmentWorkerAction({ segment: "review", queueLength: 1, idleMs, started: seq.includes("start") }));
    idleMs = 0;
  }
  assert.equal(seq[0], "start");
  assert.deepEqual(seq.slice(1), ["card", "card"]);
  assert.equal(segmentWorkerAction({ segment: "review", queueLength: 0, idleMs: 301_000, started: true }), "idle_exit");
  assert.equal(segmentWorkerAction({ segment: "review", queueLength: 0, idleMs: 10_000, started: true }), "wait");
});

test("逐卡新建可被判据辨出（真正钉住交付函数，不是本地副本）", () => {
  const perCard = { starts: 3, cards: 3 };
  const resident = { starts: 1, cards: 3 };
  assert.equal(workerResidencyOk(perCard), false);
  assert.equal(workerResidencyOk(resident), true);
});
