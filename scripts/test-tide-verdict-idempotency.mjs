// verdict-idempotency 判据（criterion-must-fire-on-real-data）：用真实形态的
// wave_reviews 样本对拍 verdictStreak / planRound / escalate 幂等决策，正负例各一。
import test from "node:test";
import assert from "node:assert/strict";
const { verdictStreak, shouldWriteEscalation, planRound } = await import("./tide-drive.mjs");

const T = "bl-demo--2.1";
const at = (n) => `2026-12-12T${String(8 + n).padStart(2, "0")}:00:00.000Z`;

// ── verdictStreak：尾部连续同非-pass verdict ────────────────────────────────
test("尾部连续 3× block → streak=3，firstAt/lastAt 取该段首尾", () => {
  const reviews = [
    { taskId: T, verdict: "pass", at: at(0) },
    { taskId: T, verdict: "block", at: at(1) },
    { taskId: T, verdict: "block", at: at(2) },
    { taskId: T, verdict: "block", at: at(3) },
  ];
  assert.deepEqual(verdictStreak({ reviews, taskId: T }), {
    verdict: "block", streak: 3, firstAt: at(1), lastAt: at(3),
  });
});

test("尾部 pass → 空结果（pass 打断 streak）", () => {
  const reviews = [
    { taskId: T, verdict: "block", at: at(1) },
    { taskId: T, verdict: "block", at: at(2) },
    { taskId: T, verdict: "pass", at: at(3) },
  ];
  assert.deepEqual(verdictStreak({ reviews, taskId: T }), {
    verdict: null, streak: 0, firstAt: null, lastAt: null,
  });
});

test("verdict 交替 block,pass,block → streak=1（仅尾部最后一条）", () => {
  const reviews = [
    { taskId: T, verdict: "block", at: at(1) },
    { taskId: T, verdict: "pass", at: at(2) },
    { taskId: T, verdict: "block", at: at(3) },
  ];
  assert.equal(verdictStreak({ reviews, taskId: T }).streak, 1);
});

test("verdict 交替 block,reject,block → streak=1（不同非-pass 亦打断）", () => {
  const reviews = [
    { taskId: T, verdict: "block", at: at(1) },
    { taskId: T, verdict: "reject", at: at(2) },
    { taskId: T, verdict: "block", at: at(3) },
  ];
  assert.equal(verdictStreak({ reviews, taskId: T }).streak, 1);
});

test("只统计目标 taskId 的行；epoch ms 时间戳原样返回", () => {
  const reviews = [
    { taskId: "other", verdict: "block", at: 1000 },
    { taskId: T, verdict: "block", at: 2000 },
    { taskId: T, verdict: "block", at: 3000 },
  ];
  assert.deepEqual(verdictStreak({ reviews, taskId: T }), {
    verdict: "block", streak: 2, firstAt: 2000, lastAt: 3000,
  });
});

test("无行 / 无 taskId → 空结果（fail-open）", () => {
  assert.equal(verdictStreak({ reviews: [], taskId: T }).streak, 0);
  assert.equal(verdictStreak({ reviews: [{ taskId: T, verdict: "block", at: at(1) }] }).streak, 0);
});

// ── shouldWriteEscalation：幂等决策 ─────────────────────────────────────────
test("无现存事件 → 写入", () => {
  assert.equal(shouldWriteEscalation({ latest: null, streak: 2 }), true);
});

test("同 reason 且 streak >= 当前 → 不重复写入", () => {
  const detail = JSON.stringify({ reason: "verdict-idempotent", taskId: T, verdict: "block", streak: 2 });
  assert.equal(shouldWriteEscalation({ latest: detail, streak: 2 }), false);
  assert.equal(shouldWriteEscalation({ latest: detail, streak: 1 }), false);
});

test("streak 增长 → 写入新事件；reason 不同 → 写入", () => {
  const detail = JSON.stringify({ reason: "verdict-idempotent", taskId: T, verdict: "block", streak: 2 });
  assert.equal(shouldWriteEscalation({ latest: detail, streak: 3 }), true);
  assert.equal(shouldWriteEscalation({ latest: detail, streak: 2, reason: "other" }), true);
});

test("嵌套 detail 形态与坏 JSON → 正确判", () => {
  assert.equal(shouldWriteEscalation({ latest: JSON.stringify({ detail: { reason: "verdict-idempotent", streak: 4 } }), streak: 3 }), false);
  assert.equal(shouldWriteEscalation({ latest: "{not json", streak: 2 }), true);
});

// ── planRound escalate 模式 ─────────────────────────────────────────────────
// reworkAttempted: true —— 本测试钉的是「返工过、判词依旧重复」的升级形态；
// 无返工史的判词对不许拦 rework（b7 2026-12-13 d314cd7，另一测试覆盖）。
const streak = (over = {}) => ({ taskId: T, verdict: "block", count: 2, firstAt: at(1), lastAt: at(2), treeChangedSince: false, reworkAttempted: true, ...over });
const change = (over = {}) => ({
  changeId: "demo", archived: null, judgementPending: true,
  cards: [{ taskId: T, status: "ready", kind: "verify" }],
  implementIds: ["bl-demo--1.1"], streak: streak(), ...over,
});

test("streak>=2 + 树未变 + 判官待决 → mode=escalate，不派判官不重跑实施", () => {
  const { launch } = planRound({ changes: [change()] });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "escalate");
  assert.deepEqual(launch[0].escalate, {
    taskId: T, verdict: "block", streak: 2, reason: "verdict-idempotent",
  });
  assert.equal(launch[0].redo, undefined);
});

test("树在首次 block 后有提交 → 不升级，走现有 rework/pool 路径", () => {
  const { launch } = planRound({ changes: [change({ streak: streak({ treeChangedSince: true }) })] });
  assert.ok(launch.length >= 1);
  assert.ok(launch.every((p) => p.mode !== "escalate"));
});

test("streak=1（交替判词）→ 不升级", () => {
  const { launch } = planRound({ changes: [change({ streak: streak({ count: 1 }) })] });
  assert.ok(launch.every((p) => p.mode !== "escalate"));
});

test("无 streak 数据 / 判官不待决 → fail-open，现有行为", () => {
  const a = planRound({ changes: [change({ streak: undefined })] });
  assert.ok(a.launch.every((p) => p.mode !== "escalate"));
  const b = planRound({ changes: [change({ judgementPending: false })] });
  assert.ok(b.launch.every((p) => p.mode !== "escalate"));
});

test("已归档 change 即使 streak 满足也优先 skip", () => {
  const { launch, skip } = planRound({ changes: [change({ archived: "2026-12-12-demo" })] });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /archived/);
});

// ── wait 行不是判词（2026-12-14 finddata-39 实证：digest 3.1 streak=5 里 2 行
//    是 missing:[ci] 的等待；重判就会升级，而卡实际健康）──────────────────────
test("ci 等待行不计数：2 真 block + 2 ci-wait → streak=2 而非 4", () => {
  const reviews = [
    { taskId: T, verdict: "block", at: at(0), reasons: ["missing: acceptance", "acceptance: fail — x"] },
    { taskId: T, verdict: "block", at: at(1), reasons: ["missing: acceptance", "acceptance: fail — x"] },
    { taskId: T, verdict: "block", at: at(2), reasons: ["missing: ci", "ci: unknown — no CI run for commit abc yet"] },
    { taskId: T, verdict: "block", at: at(3), reasons: ["missing: ci", "ci: unknown — CI: in_progress"] },
  ];
  assert.equal(verdictStreak({ reviews, taskId: T }).streak, 2);
});

test("尾部全是 ci-wait → streak=0（纯等待，不升级）", () => {
  const reviews = [
    { taskId: T, verdict: "block", at: at(0), reasons: ["missing: ci", "ci: unknown — x"] },
    { taskId: T, verdict: "block", at: at(1), reasons: ["missing: ci", "ci: unknown — y"] },
  ];
  const s = verdictStreak({ reviews, taskId: T });
  assert.equal(s.streak, 0);
  assert.equal(s.verdict, null);
});

test("wait 行也不打断真判词 streak（unique 判词在 wait 前后连续）", () => {
  const reviews = [
    { taskId: T, verdict: "block", at: at(0), reasons: ["missing: acceptance"] },
    { taskId: T, verdict: "block", at: at(1), reasons: ["missing: ci", "ci: unknown — x"] },
    { taskId: T, verdict: "block", at: at(2), reasons: ["missing: acceptance"] },
  ];
  assert.equal(verdictStreak({ reviews, taskId: T }).streak, 2);
});

test("isWaitRow 反向：混有真缺项的行不是等待行", () => {
  // missing: ci, acceptance 两条都缺 = 真判词（acceptance 是可行动红）
  const s = verdictStreak({
    reviews: [{ taskId: T, verdict: "block", at: at(0), reasons: ["missing: ci, acceptance", "acceptance: fail — x"] }],
    taskId: T,
  });
  assert.equal(s.streak, 1);
});
