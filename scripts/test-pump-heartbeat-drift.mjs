// probe-pump-heartbeat 的 drift 维度：判「泵跑的是哪份代码」（不是判活）。
// 负例自证：读不到 ref → unknown（绝不折算 in-sync）；落后/缺文件 → behind 且具名。
import test from "node:test";
import assert from "node:assert/strict";
import { classifyDrift, DEFAULT_MARKERS } from "./probe-pump-heartbeat.mjs";

test("drift: 同步 → in-sync", () => {
  const d = classifyDrift({ head: "abc", ref: "gitee/main@abc", ahead: 0, behind: 0, missingMarkers: [] });
  assert.equal(d.state, "in-sync");
  assert.equal(d.behind, 0);
});

test("drift: 落后 → behind 且具名（含落后多少个提交）", () => {
  const d = classifyDrift({ head: "old", ref: "gitee/main@new", ahead: 0, behind: 9, missingMarkers: [] });
  assert.equal(d.state, "behind");
  assert.equal(d.behind, 9);
  assert.match(d.reason, /落后 9 个提交/);
});

test("drift: 缺关键文件也算 behind（即使提交数同步）", () => {
  const d = classifyDrift({ head: "a", ref: "r@a", ahead: 0, behind: 0, missingMarkers: ["lib/harness-ladder.js"] });
  assert.equal(d.state, "behind");
  assert.match(d.reason, /缺关键文件 lib\/harness-ladder\.js/);
});

test("drift: 分叉（本地另有提交）也要说清楚", () => {
  const d = classifyDrift({ head: "a", ref: "r@b", ahead: 6, behind: 9, missingMarkers: [] });
  assert.equal(d.state, "behind");
  assert.match(d.reason, /本地另有 6 个提交/);
});

test("drift 负例：读不到 reference → unknown，绝不折算成 in-sync", () => {
  const d = classifyDrift({ head: "a", ref: "gitee/main", refKnown: false });
  assert.equal(d.state, "unknown");
  assert.notEqual(d.state, "in-sync");
});

test("drift 判据能被真实数据触发：主树缺 harness-ladder 时必须 behind", () => {
  // 用真实 marker 清单，模拟「文件不存在」的实测形态。
  assert.ok(DEFAULT_MARKERS.includes("lib/harness-ladder.js"));
  const d = classifyDrift({ head: "dc90690c9", ref: "gitee/main@6f0e7256f", ahead: 6, behind: 9, missingMarkers: ["lib/harness-ladder.js"] });
  assert.equal(d.state, "behind");
});
