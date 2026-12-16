// tide-timeout-burn-detection 2.1 — resume 按进度门控
// Run: node --test lib/timeout-progress.test.mjs
//
// 判据（tasks.yaml 2.1）：shouldResume({lastSessionId, lastOutcome}) — 上轮有进度
// （files/commits>0）且有 sessionId → true；零进度超时 → false（死会话新建）。
// 事件形状取自 ~/.facet/tide.db 真实落账：收敛轮 deliverable {files:[], commits:1}；
// 空转轮 deliverable {files:[], commits:0}；超时轮 progress {changedFiles, commits}。
import test from "node:test";
import assert from "node:assert/strict";
import { shouldResume, lastOutcomeOf } from "../scripts/tide-run-backlog.mjs";

test("上一轮有提交 → resume（真实形状 deliverable{files:[],commits:1}）", () => {
  assert.equal(shouldResume({
    lastSessionId: "sess-1",
    lastOutcome: { reason: "deliverable_observed", deliverable: { files: [], commits: 1 } },
  }), true);
});

test("上一轮改了白名单文件（超时轮 progress 形状）→ resume", () => {
  assert.equal(shouldResume({
    lastSessionId: "sess-2",
    lastOutcome: { reason: "turn_timeout", progress: { changedFiles: 2, commits: 0 } },
  }), true);
});

test("零进度超时 → 不 resume（死会话新建）", () => {
  assert.equal(shouldResume({
    lastSessionId: "sess-3",
    lastOutcome: { reason: "turn_timeout", progress: { changedFiles: 0, commits: 0 } },
  }), false);
});

test("opening_only 空转轮（真实形状）→ 不 resume", () => {
  assert.equal(shouldResume({
    lastSessionId: "sess-4",
    lastOutcome: { reason: "opening_only_no_deliverable", deliverable: { files: [], commits: 0 } },
  }), false);
});

test("有进度但没有 sessionId → 不 resume（没会话可接）", () => {
  assert.equal(shouldResume({
    lastSessionId: null,
    lastOutcome: { progress: { changedFiles: 1, commits: 0 } },
  }), false);
});

test("anyFiles 噪声不算进度", () => {
  assert.equal(shouldResume({
    lastSessionId: "sess-5",
    lastOutcome: { deliverable: { files: [], commits: 0, anyFiles: [".facet-acp-sessions.json"] } },
  }), false);
});

test("lastOutcomeOf 从事件序列取最近一轮：settled 补上超时轮", () => {
  const events = [
    { kind: "task.session", detail: { facetSessionId: "sess-1" } },
    { kind: "task.convergence", detail: { round: 1, reason: "deliverable_observed", deliverable: { files: ["a.mjs"], commits: 1 } } },
    { kind: "task.settled", detail: { reason: "incomplete", evidenceRef: { rounds: [
      { round: 1, reason: "deliverable_observed", deliverable: { files: ["a.mjs"], commits: 1 } },
      { round: 2, reason: "turn_timeout", progress: { changedFiles: 0, commits: 0 } },
    ] } } },
  ];
  const last = lastOutcomeOf(events);
  assert.equal(last.reason, "turn_timeout");
  assert.deepEqual(last.progress, { changedFiles: 0, commits: 0 });
  assert.equal(shouldResume({ lastSessionId: "sess-1", lastOutcome: last }), false);
});

test("lastOutcomeOf 无事件 → null，且不伪造进度", () => {
  assert.equal(lastOutcomeOf([]), null);
  assert.equal(shouldResume({ lastSessionId: "sess-1", lastOutcome: null }), false);
});

// ── 2.1 第 2 轮：补未钉分支（全部对真实落账形状；防御性分支标注）─────────────

test("lastOutcomeOf 命中收敛事件分支（真实形状：not_converged 空转轮）", () => {
  // 真实：task.convergence 事件不带 progress 键（实测 0/585 条含 progress），
  // 进度只在 deliverable{files[],commits}；此分支此前从未被走到。
  const events = [
    { kind: "task.session", detail: { facetSessionId: "sess-6" } },
    { kind: "task.convergence", detail: { round: 3, verdict: "not_converged", reason: "opening_only_no_deliverable", deliverable: { observed: false, files: [], commits: 0 } } },
  ];
  const last = lastOutcomeOf(events);
  assert.equal(last.reason, "opening_only_no_deliverable");
  assert.deepEqual(last.deliverable, { observed: false, files: [], commits: 0 });
  assert.equal(shouldResume({ lastSessionId: "sess-6", lastOutcome: last }), false);
});

test("最近一轮决定，而不是历史上有过进度", () => {
  // 生产注释字面语义：从后往前第一条带轮事实的事件胜出。上轮（收敛轮 3）
  // 零进度 ⇒ 不 resume，尽管历史里改过文件。
  const events = [
    { kind: "task.convergence", detail: { round: 1, reason: "deliverable_observed", deliverable: { files: ["a.mjs"], commits: 1 } } },
    { kind: "task.convergence", detail: { round: 2, reason: "turn_timeout", progress: { changedFiles: 0, commits: 0 } } },
  ];
  const last = lastOutcomeOf(events);
  assert.equal(last.reason, "turn_timeout");
  assert.equal(shouldResume({ lastSessionId: "sess-7", lastOutcome: last }), false);
});

test("settled 无 rounds 数组但有 evidenceRef → 回退结算层事实（防御性分支）", () => {
  const last = lastOutcomeOf([
    { kind: "task.settled", detail: { reason: "incomplete", evidenceRef: { rounds: null, deliverable: { files: ["a.mjs"], commits: 1 } } } },
  ]);
  assert.equal(last.reason, "incomplete");
  assert.deepEqual(last.deliverable, { files: ["a.mjs"], commits: 1 });
  assert.equal(shouldResume({ lastSessionId: "sess-8", lastOutcome: last }), true);
});

test("真实超时轮形状：progress 与 deliverable 同在且一致 → resume", () => {
  // 真实轮形状（~/.facet/tide.db settled.evidenceRef.rounds 首条 turn_timeout）：
  // progress {changedFiles:2,commits:0} 与 deliverable.files[2 个白名单文件] 同现。
  const last = lastOutcomeOf([
    { kind: "task.settled", detail: { reason: "incomplete", evidenceRef: { rounds: [
      { round: 1, reason: "turn_timeout", progress: { changedFiles: 2, commits: 0 }, deliverable: { files: ["server/tide-snapshot-pin.js", "server/tide-snapshot-pin.test.js"], commits: 0 } },
    ] } } },
  ]);
  assert.equal(last.reason, "turn_timeout");
  assert.equal(shouldResume({ lastSessionId: "sess-9", lastOutcome: last }), true);
});

test("sessionId 需 trim：空白字符串不是会话", () => {
  assert.equal(shouldResume({ lastSessionId: "   ", lastOutcome: { progress: { changedFiles: 5, commits: 0 } } }), false);
  assert.equal(shouldResume({ lastSessionId: "   ", lastOutcome: { deliverable: { files: ["a"], commits: 0 } } }), false);
});

test("sessionId 非字符串 → 不 resume", () => {
  assert.equal(shouldResume({ lastSessionId: 12345, lastOutcome: { progress: { changedFiles: 5, commits: 0 } } }), false);
});

test("deliverable 无 commits 键时按 files 计数裁决", () => {
  assert.equal(shouldResume({ lastSessionId: "sess-10", lastOutcome: { deliverable: { files: ["a.mjs"] } } }), true);   // commits=NaN，files=1
  assert.equal(shouldResume({ lastSessionId: "sess-11", lastOutcome: { deliverable: {} } }), false);                   // 两者都是 NaN
});
