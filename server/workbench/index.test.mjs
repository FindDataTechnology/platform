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

const w = await import("../../lib/wave-ledger.js");
w.configureWaveLedgerDb(path.join(__wbTestDir, "fleets.db"));
const { buildWorkbenchView } = await import("./index.js");

test("无 open 波次 ⇒ 诚实空态，不渲染空表格不补零", () => {
  const vm = buildWorkbenchView({}, { now: 1_000_000 });
  assert.equal(vm.wave, null);
  assert.equal(vm.empty?.reason, "no_open_wave");
  assert.deepEqual(vm.clusters, []);
  assert.deepEqual(vm.completed, []);
});

test("有波次 ⇒ 四栏都有真实数据", () => {
  const wave = w.createWave({ capacity: 3 });
  w.setWaveClusters(wave.waveId, [
    { clusterId: "C1", changeIds: ["c1", "c2"], sharedFiles: ["server.js"], width: 2 },
    { clusterId: "C2", changeIds: ["c3"], width: 1 },
  ]);
  w.claimCluster(wave.waveId, "C1", "impl-1", "implementer", "br1");
  w.recordEscalation(wave.waveId, { category: "ci-red", payload: "x", clusterId: "C1" });

  const vm = buildWorkbenchView({}, { now: Date.now() });
  assert.ok(vm.wave, "波次卡必须存在");
  assert.equal(vm.wave.capacity, 3);
  assert.equal(vm.wave.clusterCount, 2);
  assert.equal(vm.clusters.length, 2, "簇泳道");
  assert.equal(vm.escalations.length, 1, "升级收件箱");
  assert.ok(vm.wave && Array.isArray(vm.completed), "完成列表存在（可以为空）");
});

test("簇泳道带持有者与已运行时长", () => {
  const wave = w.createWave({ capacity: 2 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "H1", changeIds: ["x"], width: 1 }]);
  w.claimCluster(wave.waveId, "H1", "impl-A", "implementer", "brA");
  const vm = buildWorkbenchView({}, { now: Date.now() + 5000 });
  const c = vm.clusters.find((c) => c.clusterId === "H1");
  assert.equal(c.holder.agent, "impl-A");
  assert.equal(c.holder.role, "implementer");
  assert.ok(c.holder.runningMs >= 5000, "已运行时长必须真实计时");
});

test("WIP 使用率与直接 SQL 复算相等（数字可复算）", () => {
  const wave = w.createWave({ capacity: 2 });
  w.setWaveClusters(wave.waveId, [
    { clusterId: "W1", changeIds: ["a"], width: 1 },
    { clusterId: "W2", changeIds: ["b"], width: 1 },
  ]);
  w.claimCluster(wave.waveId, "W1", "i1", "implementer", "b1");
  w.claimCluster(wave.waveId, "W2", "i2", "implementer", "b2");

  const vm = buildWorkbenchView({}, { now: Date.now() });
  const activeClaims = w.listWaveClaims(wave.waveId).filter((c) => c.status === "active").length;
  assert.equal(vm.wave.wipUsed, activeClaims, "页面 WIP 必须等于 claim 表复算值");
  assert.equal(vm.wave.wipUsed, 2);
});

test("打回轮次分布覆盖全部 change（含 0 轮）", () => {
  const wave = w.createWave({ capacity: 3 });
  w.setWaveClusters(wave.waveId, [{
    clusterId: "R1",
    changeIds: ["pass-first-try", "one-block", "two-block"],
    width: 3,
  }]);
  w.recordReview(wave.waveId, { changeId: "one-block", verdict: "block", reasons: ["类型不符"] });
  w.recordReview(wave.waveId, { changeId: "two-block", verdict: "block", reasons: ["r1"] });
  w.recordReview(wave.waveId, { changeId: "two-block", verdict: "block", reasons: ["r2"] });

  const vm = buildWorkbenchView({}, { now: Date.now() });
  const d = vm.metrics.reviewRounds;
  assert.equal(d.zero, 1, "pass-first-try 0 轮");
  assert.equal(d.one, 1, "one-block 1 轮");
  assert.equal(d.twoPlus, 1, "two-block 2 轮");
  assert.equal(vm.metrics.reviewRoundsTotal, 3, "分布之和 = change 总数");
});

test("打回理由逐条可读（页面显示的素材）", () => {
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "D1", changeIds: ["dc"], width: 1 }]);
  w.recordReview(wave.waveId, {
    changeId: "dc",
    clusterId: "D1",
    verdict: "block",
    reasons: ["类型不符：status 不是 DomainEvidence", "as any 绕过"],
  });
  const vm = buildWorkbenchView({}, { now: Date.now() });
  const c = vm.clusters.find((c) => c.clusterId === "D1");
  assert.equal(c.reviews.length, 1);
  assert.equal(c.reviews[0].round, 1);
  assert.deepEqual(c.reviews[0].reasons, ["类型不符：status 不是 DomainEvidence", "as any 绕过"]);
});

test("CI 结论取不到时如实标 unknown，不猜绿", () => {
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "M1", changeIds: ["mc"], width: 1 }]);
  w.claimCluster(wave.waveId, "M1", "i", "implementer", "b");
  w.releaseCluster(wave.waveId, "M1", "i", "merged");
  const vm = buildWorkbenchView({}, { now: Date.now() });
  const done = vm.completed.find((c) => c.clusterId === "M1");
  assert.ok(done, "merged 簇必须进完成列表");
  assert.equal(done.ci.status, "unknown");
});

test("岗位空列表时 posts 为空数组（不是 [null]）", () => {
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "P1", changeIds: ["p"], width: 1 }]);
  const vm = buildWorkbenchView({}, { now: Date.now() });
  assert.deepEqual(vm.posts, []);
});

test("token 无记录时标 unknown，不补零", () => {
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "T1", changeIds: ["t"], width: 1 }]);
  const dbStub = {
    listMembers: () => [{ id: "m1", title: "实施岗" }],
    spendProjection: () => ({ allTime: { runs: 0, turns: 0 }, windows: {} }),
    listRunningTurnEvents: () => [],
  };
  const vm = buildWorkbenchView(dbStub, { now: Date.now() });
  const p = vm.posts[0];
  assert.equal(p.state, "idle", "无 running 回合必须标空闲");
  assert.equal(p.tokens.status, "unknown", "无用量必须标 unknown 而不是 0");
});

test("running 回合让岗位显示运行中并计时", () => {
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "X1", changeIds: ["x"], width: 1 }]);
  const now = Date.now();
  const dbStub = {
    listMembers: () => [{ id: "m9", title: "调度岗" }],
    spendProjection: () => ({ allTime: { runs: 1, turns: 1, usageInput: 100, usageOutput: 50 }, windows: {} }),
    listRunningTurnEvents: () => [{ memberId: "m9", status: "running", startedAt: now - 30000 }],
  };
  const vm = buildWorkbenchView(dbStub, { now });
  const p = vm.posts[0];
  assert.equal(p.state, "running");
  assert.ok(p.runningMs >= 30000);
  assert.deepEqual(p.tokens, { input: 100, output: 50 });
});

test("每个读数都带可追源定位", () => {
  const wave = w.createWave({ capacity: 1 });
  w.setWaveClusters(wave.waveId, [{ clusterId: "S1", changeIds: ["s"], width: 1 }]);
  const vm = buildWorkbenchView({}, { now: Date.now() });
  for (const key of ["wave", "clusters", "escalations", "reviews", "posts"]) {
    assert.ok(vm.sources[key], `sources.${key} 必须声明出处`);
  }
});