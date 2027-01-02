// 工作台聚合读面（agent-fleet-workbench-dashboard §2.7 / §6.3）。
//
// 每条断言都对应 spec 里一个 Scenario：
//  · 无波次 ⇒ 诚实空态（不渲染空表格、不补零）
//  · 有波次 ⇒ 四栏都有数据
//  · 页面上每个数字与直接 SQL 复算相等
//
// Run: node --test server/workbench/index.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const __wbTestDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-view-"));
const __wbDbFile = path.join(__wbTestDir, "fleets.db");

const w = await import("../../lib/wave-ledger.js");
w.configureWaveLedgerDb(__wbDbFile);
const { buildWaveView, computeStale } = await import("./index.js");

// The ledger connection is a PROCESS-WIDE singleton, and scripts/
// test-runner-modules-load.mjs imports every lib/server test as a module —
// another suite's top-level configure can claim it AFTER ours ran (measured
// shard 8, 2026-12-14: wipUsed counted a foreign wave's claim, 1 !== 2).
// Re-pin our own db before each test; configure is idempotent.
const pin = () => w.configureWaveLedgerDb(__wbDbFile);

test("无 open 波次 ⇒ 诚实空态，不渲染空表格不补零", () => {
  pin();
  const vm = buildWaveView({ db: {}, now: 1_000_000 });
  assert.equal(vm.wave, null);
  assert.equal(vm.empty?.reason, "no_open_wave");
  assert.deepEqual(vm.clusters, []);
  assert.deepEqual(vm.completed, []);
});

test("有波次 ⇒ 四栏都有真实数据", () => {
  pin();
  const wave = w.createWave({ capacity: 3 });
  w.setWaveClusters(wave.waveId, [
    { clusterId: "C1", changeIds: ["c1", "c2"], sharedFiles: ["server.js"], width: 2 },
    { clusterId: "C2", changeIds: ["c3"], width: 1 },
  ]);
  w.claimCluster(wave.waveId, "C1", "impl-1", "implementer", "br1");
  w.recordEscalation(wave.waveId, { category: "ci-red", payload: "x", clusterId: "C1" });

  const vm = buildWaveView({ db: {}, now: Date.now(), waveId: wave.waveId });
  assert.ok(vm.wave, "波次卡必须存在");
  assert.equal(vm.wave.capacity, 3);
  assert.equal(vm.wave.clusterCount, 2);
  assert.equal(vm.clusters.length, 2, "簇泳道");
  assert.equal(vm.escalations.length, 1, "升级收件箱");
  assert.ok(vm.wave && Array.isArray(vm.completed), "完成列表存在（可以为空）");
});

test("簇泳道带持有者与已运行时长", () => {
  pin();
  const wave = w.createWave({ capacity: 2 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "H1", changeIds: ["x"], width: 1 }]);
  w.claimCluster(wave.waveId, "H1", "impl-A", "implementer", "brA");
  const vm = buildWaveView({ db: {}, now: Date.now() + 5000, waveId: wave.waveId });
  const c = vm.clusters.find((c) => c.clusterId === "H1");
  assert.equal(c.holder.agent, "impl-A");
  assert.equal(c.holder.role, "implementer");
  assert.ok(c.holder.runningMs >= 5000, "已运行时长必须真实计时");
});

test("WIP 使用率与直接 SQL 复算相等（数字可复算）", () => {
  pin();
  const wave = w.createWave({ capacity: 2 });
  w.setWaveClusters(wave.waveId, [
    { clusterId: "W1", changeIds: ["a"], width: 1 },
    { clusterId: "W2", changeIds: ["b"], width: 1 },
  ]);
  w.claimCluster(wave.waveId, "W1", "i1", "implementer", "b1");
  w.claimCluster(wave.waveId, "W2", "i2", "implementer", "b2");

  // Explicit waveId: the no-waveId path picks "the most recent OPEN wave", and
  // earlier tests in this file leave their own waves open — on CI the pick
  // landed on a foreign wave and wipUsed read 1 (the foreign wave's claim)
  // instead of this test's 2 (shard 8 red, 2026-12-14). A WIP-equality test
  // must name the wave it recomputes against.
  const vm = buildWaveView({ db: {}, now: Date.now(), waveId: wave.waveId });
  const activeClaims = w.listWaveClaims(wave.waveId).filter((c) => c.status === "active").length;
  assert.equal(vm.wave.wipUsed, activeClaims, "页面 WIP 必须等于 claim 表复算值");
  assert.equal(vm.wave.wipUsed, 2);
});

test("打回轮次分布覆盖全部 change（含 0 轮）", () => {
  pin();
  const wave = w.createWave({ capacity: 3 });
  w.setWaveClusters(wave.waveId, [{
    clusterId: "R1",
    changeIds: ["pass-first-try", "one-block", "two-block"],
    width: 3,
  }]);
  w.recordReview(wave.waveId, { changeId: "one-block", verdict: "block", reasons: ["类型不符"] });
  w.recordReview(wave.waveId, { changeId: "two-block", verdict: "block", reasons: ["r1"] });
  w.recordReview(wave.waveId, { changeId: "two-block", verdict: "block", reasons: ["r2"] });

  const vm = buildWaveView({ db: {}, now: Date.now(), waveId: wave.waveId });
  const d = vm.metrics.reviewRounds;
  assert.equal(d.zero, 1, "pass-first-try 0 轮");
  assert.equal(d.one, 1, "one-block 1 轮");
  assert.equal(d.twoPlus, 1, "two-block 2 轮");
  assert.equal(vm.metrics.reviewRoundsTotal, 3, "分布之和 = change 总数");
});

test("打回理由逐条可读（页面显示的素材）", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "D1", changeIds: ["dc"], width: 1 }]);
  w.recordReview(wave.waveId, {
    changeId: "dc",
    clusterId: "D1",
    verdict: "block",
    reasons: ["类型不符：status 不是 DomainEvidence", "as any 绕过"],
  });
  const vm = buildWaveView({ db: {}, now: Date.now(), waveId: wave.waveId });
  const c = vm.clusters.find((c) => c.clusterId === "D1");
  assert.equal(c.reviews.length, 1);
  assert.equal(c.reviews[0].round, 1);
  assert.deepEqual(c.reviews[0].reasons, ["类型不符：status 不是 DomainEvidence", "as any 绕过"]);
});

test("CI 结论取不到时如实标 unknown，不猜绿", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "M1", changeIds: ["mc"], width: 1 }]);
  w.claimCluster(wave.waveId, "M1", "i", "implementer", "b");
  w.releaseCluster(wave.waveId, "M1", "i", "merged");
  const vm = buildWaveView({ db: {}, now: Date.now(), waveId: wave.waveId });
  const done = vm.completed.find((c) => c.clusterId === "M1");
  assert.ok(done, "merged 簇必须进完成列表");
  assert.equal(done.ci.status, "unknown");
});

test("岗位空列表时 posts 为空数组（不是 [null]）", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "P1", changeIds: ["p"], width: 1 }]);
  const vm = buildWaveView({ db: {}, now: Date.now(), waveId: wave.waveId });
  assert.deepEqual(vm.posts, []);
});

test("token 无记录时标 unknown，不补零", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "T1", changeIds: ["t"], width: 1 }]);
  const dbStub = {
    listMembers: () => [{ id: "m1", title: "实施岗" }],
    spendProjection: () => ({ allTime: { runs: 0, turns: 0 }, windows: {} }),
    listRunningTurnEvents: () => [],
  };
  const vm = buildWaveView({ db: dbStub, now: Date.now(), waveId: wave.waveId });
  const p = vm.posts[0];
  assert.equal(p.state, "idle", "无 running 回合必须标空闲");
  assert.equal(p.tokens.status, "unknown", "无用量必须标 unknown 而不是 0");
});

test("running 回合让岗位显示运行中并计时", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "X1", changeIds: ["x"], width: 1 }]);
  const now = Date.now();
  const dbStub = {
    listMembers: () => [{ id: "m9", title: "调度岗" }],
    spendProjection: () => ({ allTime: { runs: 1, turns: 1, usageInput: 100, usageOutput: 50 }, windows: {} }),
    listRunningTurnEvents: () => [{ memberId: "m9", status: "running", startedAt: now - 30000 }],
  };
  const vm = buildWaveView({ db: dbStub, now, waveId: wave.waveId });
  const p = vm.posts[0];
  assert.equal(p.state, "running");
  assert.ok(p.runningMs >= 30000);
  assert.deepEqual(p.tokens, { input: 100, output: 50 });
});

test("每个读数都带可追源定位", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "S1", changeIds: ["s"], width: 1 }]);
  const vm = buildWaveView({ db: {}, now: Date.now(), waveId: wave.waveId });
  for (const key of ["wave", "clusters", "escalations", "reviews", "posts"]) {
    assert.ok(vm.sources[key], `sources.${key} 必须声明出处`);
  }
});

// ── 1.3: stale 判据测试 ─────────────────────────────────────────────────────

test("wave.stale.isStale = true 超过阈值（默认 2h）", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "S1", changeIds: ["s"], width: 1 }]);
  // wave.startedAt 约等于创建时刻；构造 now 比 startedAt 晚 3h，模拟无活动 3h
  const startedAtMs = Date.parse(wave.startedAt);
  const now = startedAtMs + 3 * 60 * 60 * 1000;
  const vm = buildWaveView({ fleetId: null, now, waveId: wave.waveId });
  assert.ok(vm.wave, "波次必须存在");
  assert.ok(vm.wave.stale, "stale 字段必须存在");
  assert.equal(vm.wave.stale.isStale, true, "超过 2h 无活动应标为 stale");
  assert.equal(vm.wave.stale.lastActivityMs, startedAtMs, "无回合时回退到 wave.startedAt");
});

test("wave.stale.isStale = false 在阈值内（有近期回合活动）", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "S2", changeIds: ["s"], width: 1 }]);
  const startedAtMs = Date.parse(wave.startedAt);
  const now = Date.now();
  // 注入 wave 启动 10 分钟后的回合活动（必须晚于 wave.startedAt 才会被采纳）
  const turnEvents = [{ startedAt: startedAtMs + 10 * 60 * 1000, status: "running" }];
  const vm = buildWaveView({ fleetId: null, now, waveId: wave.waveId, turnEvents });
  assert.ok(vm.wave, "波次必须存在");
  assert.ok(vm.wave.stale, "stale 字段必须存在");
  assert.equal(vm.wave.stale.isStale, false, "wave 启动后有活动不应 stale");
  assert.equal(vm.wave.stale.lastActivityMs, turnEvents[0].startedAt, "lastActivityMs 取最新回合时间");
});

test("wave.stale.isStale = false 在阈值内（无回合但 wave 刚创建）", () => {
  pin();
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "S3", changeIds: ["s"], width: 1 }]);
  const startedAtMs = Date.parse(wave.startedAt);
  // wave 刚创建，now 接近 startedAt（差 10 分钟）
  const now = startedAtMs + 10 * 60 * 1000;
  const vm = buildWaveView({ fleetId: null, now, waveId: wave.waveId });
  assert.ok(vm.wave, "波次必须存在");
  assert.ok(vm.wave.stale, "stale 字段必须存在");
  assert.equal(vm.wave.stale.isStale, false, "创建 10 分钟内不应 stale");
});

test("STALE_MS 环境变量可覆盖阈值（通过 computeStale 直接验证）", () => {
  pin();
  // computeStale 内部每次读 process.env.TIDE_WAVE_STALE_MS，无需重新 import
  const original = process.env.TIDE_WAVE_STALE_MS;
  process.env.TIDE_WAVE_STALE_MS = "3600000"; // 1h
  try {
    const wave = { startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() }; // 2h 前
    const now = Date.now();
    // 1h 阈值下，2h 前的活动应 stale
    const s1 = computeStale({ wave, turnEvents: null, now });
    assert.equal(s1.isStale, true, "1h 阈值下 2h 无活动应 stale");
    // 1h 阈值下，30min 前的活动不 stale
    const s2 = computeStale({ wave, turnEvents: [{ startedAt: now - 30 * 60 * 1000 }], now });
    assert.equal(s2.isStale, false, "1h 阈值下 30min 有活动不 stale");
  } finally {
    if (original === undefined) delete process.env.TIDE_WAVE_STALE_MS;
    else process.env.TIDE_WAVE_STALE_MS = original;
  }
});

// ── 1.4: 打回分布之和 = change 总数（buildWaveView 也要覆盖） ────────────────

test("buildWaveView: 打回轮次分布之和等于 change 总数", () => {
  pin();
  const wave = w.createWave({ capacity: 3 });
  w.setWaveClusters(wave.waveId, [{
    clusterId: "R2",
    changeIds: ["a", "b", "c", "d"],
    width: 4,
  }]);
  w.recordReview(wave.waveId, { changeId: "b", verdict: "block", reasons: ["r1"] });
  w.recordReview(wave.waveId, { changeId: "c", verdict: "block", reasons: ["r1"] });
  w.recordReview(wave.waveId, { changeId: "c", verdict: "block", reasons: ["r2"] });
  w.recordReview(wave.waveId, { changeId: "d", verdict: "block", reasons: ["r1"] });
  w.recordReview(wave.waveId, { changeId: "d", verdict: "block", reasons: ["r2"] });
  w.recordReview(wave.waveId, { changeId: "d", verdict: "block", reasons: ["r3"] });

  const vm = buildWaveView({ fleetId: null, now: Date.now(), waveId: wave.waveId });
  const d = vm.metrics.reviewRounds;
  assert.equal(d.zero, 1, "a: 0 轮");
  assert.equal(d.one, 1, "b: 1 轮");
  assert.equal(d.twoPlus, 2, "c: 2 轮, d: 3 轮 → 都归入 twoPlus");
  assert.equal(vm.metrics.reviewRoundsTotal, 4, "分布之和 = 4 个 change");
});