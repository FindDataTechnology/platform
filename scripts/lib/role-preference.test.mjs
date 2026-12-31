import test from "node:test";
import assert from "node:assert/strict";
import { rolePreferenceFor, normalizeRoleName, PREF_ROLES } from "./role-preference.mjs";
import { smartModelOf, harnessKnowsModel, KNOWN_HARNESSES } from "./harness-models.mjs";

const CFG = {
  rolePrefs: {
    planner: { harness: "codex", model: "smart" },
    steward: { harness: "claude", model: "fable" },
    implementer: { harness: "doubao", model: "DeepSeek V4.1 Flash" },
  },
};

test("岗位偏好：规划岗 codex+smart / 合并岗 claude+fable / 执行岗 doubao+deepseek", () => {
  assert.deepEqual(
    { h: rolePreferenceFor({ role: "tide-planner", config: CFG }).harness, m: rolePreferenceFor({ role: "tide-planner", config: CFG }).model },
    { h: "codex", m: "smart" },
  );
  const s = rolePreferenceFor({ role: "tide-steward", config: CFG });
  assert.equal(s.harness, "claude");
  assert.equal(s.model, "fable");
  const i = rolePreferenceFor({ role: "tide-implementer", config: CFG });
  assert.equal(i.harness, "doubao");
  assert.equal(i.model, "DeepSeek V4.1 Flash");
});

test("卡级声明压过岗位偏好（作者最知道这张卡）", () => {
  const p = rolePreferenceFor({ role: "tide-steward", declaredHarness: "codex", declaredModel: "smart", config: CFG });
  assert.equal(p.harness, "codex");
  assert.equal(p.model, "smart");
  assert.equal(p.via, "declared");
});

test("卡只声明 harness 时不得继承别家 model（fable 发给 doubao = 1 秒死的形态）", () => {
  // role says claude/fable; card says doubao with no model → model must NOT ride along.
  const p = rolePreferenceFor({ role: "tide-steward", declaredHarness: "doubao", config: CFG });
  assert.equal(p.harness, "doubao");
  assert.equal(p.model, null, "a claude-family model must never be attached to a doubao card");
});

test("岗位无偏好 → harness null 交给默认（默认不在这里硬编码）", () => {
  const p = rolePreferenceFor({ role: "tide-verifier", config: CFG });
  assert.equal(p.harness, null);
  assert.equal(p.model, null);
  assert.equal(p.via, "default");
});

test("未知岗位/未知人员不炸，返回 default", () => {
  assert.equal(normalizeRoleName("tide-wizard"), null);
  assert.equal(normalizeRoleName("planner"), "planner");
  assert.equal(rolePreferenceFor({ role: "nobody", config: CFG }).harness, null);
  assert.deepEqual([...PREF_ROLES].sort(), ["dispatcher", "implementer", "planner", "proposer", "reviewer", "steward", "verifier"]);
});

test("无模型表的 catalog harness 接受任意 model；不在 catalog 的仍拒", () => {
  assert.ok(harnessKnowsModel("gemini-cli", "gemini-3-pro"), "catalog 内无表 → 放行（由 harness 自校验）");
  assert.ok(!harnessKnowsModel("nope-not-a-harness", "x"), "catalog 外 → 拒");
});

test("模型事实表：codex smart / claude fable / doubao 显示名", () => {
  // 2026-12-23 巡检：上游 smart/deepseek-flash 别名 502/503，codex smart 档改回可用实名档
  assert.equal(smartModelOf("codex"), "deepseek-v4.1-flash");
  assert.equal(smartModelOf("claude"), "fable");
  assert.ok(KNOWN_HARNESSES.includes("doubao"));
  assert.ok(harnessKnowsModel("doubao", "deepseek v4.1 flash"), "case-insensitive display-name match");
  assert.ok(harnessKnowsModel("codex-acp", "deepseek-v4.1-flash"), "codex-acp 认可用实名模型");
  assert.ok(!harnessKnowsModel("doubao", "fable"), "cross-family is rejected");
});
