import test from "node:test";
import assert from "node:assert/strict";
import {
  DISPATCH_MODE_CATALOG,
  classifyChangeRows,
  dispatchModeAdvice,
  modesForChange,
  profileOfCards,
  validateSmallBatch,
} from "./dispatch-modes.js";

test("机制目录覆盖三种能力且字段自洽", () => {
  assert.deepEqual(DISPATCH_MODE_CATALOG.map((m) => m.id), ["single", "small-batch", "goal-session"]);
  for (const m of DISPATCH_MODE_CATALOG) {
    assert.ok(m.label && m.mechanism && m.whenToUse && m.guardrail && m.command);
  }
  assert.match(DISPATCH_MODE_CATALOG.find((m) => m.id === "single").guardrail, /大 change/);
  assert.match(DISPATCH_MODE_CATALOG.find((m) => m.id === "small-batch").guardrail, /大 change/);
});

test("体量边界沿用 isBigCard：acc≥3 或 files≥4 为大 change", () => {
  assert.equal(profileOfCards([{ acceptance: ["a", "b"], files: ["1", "2", "3"] }]).big, false);
  assert.equal(profileOfCards([{ acceptance: ["a", "b", "c"], files: ["1"] }]).big, true);
  const f = profileOfCards([{ acceptance: ["a"], files: ["1", "2", "3", "4"] }]);
  assert.equal(f.big, true);
  assert.deepEqual(f.reasons, ["files=4 ≥ 4"]);
});

test("classifyChangeRows 聚合同 change 的 implement 卡并跳过 cancelled", () => {
  const rows = [
    { kind: "implement", status: "done", acceptance: ["a", "b"], fileWhitelist: ["x.js"] },
    { kind: "implement", status: "ready", acceptance: ["c"], fileWhitelist: ["y.js"] },
    { kind: "implement", status: "cancelled", acceptance: ["z"], fileWhitelist: ["z.js"] },
    { kind: "review", status: "ready", acceptance: ["r"], fileWhitelist: ["r.js"] },
  ];
  const p = classifyChangeRows(rows);
  assert.equal(p.big, true, "两卡合计 acceptance=3");
  assert.equal(p.acceptanceCount, 3);
  assert.equal(p.fileCount, 2, "cancelled 不参与");
  assert.equal(p.taskRows, 2);
});

test("大 change 建议 single，small-batch 标为当前不适用", () => {
  const big = profileOfCards([{ acceptance: ["a", "b", "c"], files: ["x.js"] }]);
  const advice = dispatchModeAdvice({ profile: big, peerSmallCount: 4 });
  assert.equal(advice.recommendedMode, "single");
  assert.equal(advice.agentChoice, true);
  const sb = advice.modes.find((m) => m.id === "small-batch");
  assert.equal(sb.available, false);
  assert.equal(sb.recommended, false);
  assert.match(sb.reason, /大 change 不进小批/);
});

test("小 change 且有同伴 → small-batch 推荐；无同伴 → single；多 change 同目标 → goal-session 推荐", () => {
  const small = profileOfCards([{ acceptance: ["a"], files: ["x.js"] }]);
  const withPeer = dispatchModeAdvice({ profile: small, peerSmallCount: 2 });
  assert.equal(withPeer.recommendedMode, "small-batch");
  assert.equal(withPeer.modes.find((m) => m.id === "small-batch").available, true);

  const alone = dispatchModeAdvice({ profile: small, peerSmallCount: 0 });
  assert.equal(alone.recommendedMode, "single");

  const goal = dispatchModeAdvice({ profile: small, peerSmallCount: 2, changeCount: 8, sameGoal: true });
  assert.equal(goal.recommendedMode, "goal-session");
  const goalMsg = goal.modes.find((m) => m.id === "goal-session");
  assert.equal(goalMsg.recommended, true);
  assert.match(goalMsg.reason, /8 个/);
});

test("goal-session 含大 change 时给出警告但仍可协调", () => {
  const advice = modesForChange([{ kind: "implement", status: "ready", acceptance: ["a", "b", "c"], fileWhitelist: ["x.js"] }], { sameGoal: true, changeCount: 6, peerSmallCount: 2 });
  assert.equal(advice.profile.big, true);
  assert.equal(advice.recommendedMode, "goal-session");
  const goal = advice.modes.find((m) => m.id === "goal-session");
  assert.match(goal.warning, /大 change 仍按 single 独立走/);
});

test("validateSmallBatch 拒绝任何大 change", () => {
  const small = profileOfCards([{ acceptance: ["a"], files: ["x.js"] }]);
  const big = profileOfCards([{ acceptance: ["a", "b", "c"], files: ["y.js"] }]);
  assert.equal(validateSmallBatch([small]).ok, true);
  const check = validateSmallBatch([small, big]);
  assert.equal(check.ok, false);
  assert.equal(check.rejected.length, 1);
  assert.equal(check.rejected[0].big, true);
});

test("CLI 命令表包含 dispatch-modes", async () => {
  const { TIDE_COMMANDS } = await import("../scripts/tide.mjs");
  assert.ok(TIDE_COMMANDS.includes("dispatch-modes"));
});