// Run: node --test lib/dispatch-policy.test.mjs
//
// tide-card-harness-routing 1.1 的验收（policy-engine-pure）：
//   builtin-equivalence — 内置默认规则表对拍现行 resolveCardHarness：20 张真实卡
//                         快照（todayAcc/files/declared/escalation 三态）harness 逐字节相等。
//   when-matching       — 八个 when 键各自单独命中（role/kind/attempt.gte/escalation/
//                         declared/minAcceptance/minFiles/busy + 内部 rolePref）。
//   negative            — when 键拼错 / 未知 harness / 跨家族 model / 坏 attempt /
//                         坏 when 值 加载时具名拒收（不静默永不命中）；空规则表 = 内置默认。
//   model-chain         — rule.model > rolePrefs[role].model(同家) > models[harness] > null。
import test from "node:test";
import assert from "node:assert/strict";

import { routeCard, loadPolicy, BUILTIN_DEFAULT_RULES, WHEN_KEYS } from "./dispatch-policy.js";
import { resolveCardHarness } from "../scripts/tide-run-backlog.mjs";
import { rolePreferenceFor } from "../scripts/lib/role-preference.mjs";
import { canonicalHarnessName } from "./harness-alias.js";

/** 20 张真实卡快照：todayAcc=acceptance 条数、files=files 数、declared、escalation 三态。 */
const SNAPSHOTS = [
  { id: "s01", todayAcc: 0, files: 0, declared: null, escalation: false, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s02", todayAcc: 0, files: 0, declared: null, escalation: true, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s03", todayAcc: 1, files: 2, declared: null, escalation: false, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s04", todayAcc: 2, files: 3, declared: null, escalation: false, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s05", todayAcc: 3, files: 1, declared: null, escalation: false, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s06", todayAcc: 2, files: 4, declared: null, escalation: false, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s07", todayAcc: 4, files: 0, declared: "claude", escalation: false, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s08", todayAcc: 1, files: 0, declared: "doubao", escalation: false, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s09", todayAcc: 3, files: 5, declared: "doubao", escalation: false, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s10", todayAcc: 0, files: 0, declared: "claude", escalation: true, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s11", todayAcc: 0, files: 0, declared: "doubao", escalation: true, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s12", todayAcc: 2, files: 2, declared: "claude", escalation: true, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s13", todayAcc: 5, files: 0, declared: null, escalation: true, role: "implementer", kind: "implement", attempt: 0 },
  { id: "s14", todayAcc: 1, files: 1, declared: null, escalation: false, role: "tide-reviewer", kind: "review", attempt: 0 },
  { id: "s15", todayAcc: 3, files: 1, declared: null, escalation: false, role: "implementer", kind: "implement", attempt: 1 },
  { id: "s16", todayAcc: 4, files: 4, declared: null, escalation: false, role: "implementer", kind: "implement", attempt: 3 },
  { id: "s17", todayAcc: 0, files: 6, declared: null, escalation: false, role: "tide-verifier", kind: "verify", attempt: 0 },
  { id: "s18", todayAcc: 0, files: 0, declared: null, escalation: false, role: "implementer", kind: "implement", attempt: 2 },
  { id: "s19", todayAcc: 2, files: 1, declared: null, escalation: true, role: "implementer", kind: "implement", attempt: 1 },
  { id: "s20", todayAcc: 2, files: 1, declared: null, escalation: false, role: "tide-verifier", kind: "verify", attempt: 0 },
];

/** 快照 → resolveCardHarness 的 task 形状（cardTierInputOf 读 card.source.tide.*）。 */
function taskOf(snap) {
  const tide = {
    acceptance: Array.from({ length: snap.todayAcc }, (_, i) => `acceptance-${i + 1}`),
    files: Array.from({ length: snap.files }, (_, i) => `file-${i + 1}.js`),
  };
  if (snap.declared) tide.harness = snap.declared;
  return { taskId: snap.id, card: { source: { tide } }, kind: snap.kind, attempt: snap.attempt };
}

/** escalation=true 时让真实 resolver 也走换人分支：两条连续空转收敛事件。 */
function eventsFor(snap) {
  if (!snap.escalation) return [];
  return [
    { kind: "task.convergence", detail: { attempt: 1, round: 1, reason: "opening_only_no_deliverable" } },
    { kind: "task.convergence", detail: { attempt: 1, round: 2, reason: "turn_timeout" } },
  ];
}

function inputsOf(snap) {
  return {
    role: snap.role,
    kind: snap.kind,
    attempt: snap.attempt ?? 0,
    escalation: snap.escalation === true,
    declared: snap.declared != null,
    declaredHarness: snap.declared,
    minAcceptance: snap.todayAcc,
    minFiles: snap.files,
    rolePref: null,
    models: null,
  };
}

test("builtin-equivalence: 20 张真实卡快照逐字节等于 resolveCardHarness", () => {
  for (const snap of SNAPSHOTS) {
    const task = taskOf(snap);
    const current = resolveCardHarness(task, { listEvents: () => eventsFor(snap) });
    const inputs = inputsOf(snap);
    // 三车道换人目标 = 阶梯里 base 的下一家（$escalateTo 读 inputs.baseHarness）。
    if (snap.escalation) inputs.baseHarness = routeCard({ ...inputs, escalation: false }).harness;
    const routed = routeCard(inputs);
    assert.equal(routed.harness, current.harness, `${snap.id}: routeCard=${routed.harness}(${routed.ruleId}) vs resolveCardHarness=${current.harness}(${current.via})`);
  }
});

test("builtin-equivalence: 带 rolePrefs 的配置下三车道分层仍与 resolver 逐字节相等（rolePref 落到 tiered 之下）", () => {
  // 真实 ~/.facet/harness.json 的 rolePrefs 形状。2026-12-20 三车道：tiered 压过 rolePref，
  // 无声明卡按体量落车道（小卡 doubao-acp、大卡 doubao-cdp），rolePref 只留模型归属。
  const config = {
    models: { claude: "fable", doubao: "DeepSeek V4.1 Flash" },
    rolePrefs: { implementer: { harness: "doubao", model: "DeepSeek V4.1 Flash" }, reviewer: { harness: "claude", model: "fable" } },
  };
  const cards = [
    { id: "r01", todayAcc: 1, files: 1, declared: null, escalation: false, role: "tide-implementer", kind: "implement", attempt: 0 },
    { id: "r02", todayAcc: 1, files: 1, declared: null, escalation: false, role: "tide-reviewer", kind: "review", attempt: 1 },
    { id: "r03", todayAcc: 4, files: 0, declared: null, escalation: false, role: "tide-reviewer", kind: "review", attempt: 0 }, // 大卡保护压过 reviewer 偏好
  ];
  for (const snap of cards) {
    const rolePref = rolePreferenceFor({
      role: snap.role,
      declaredHarness: snap.declared,
      declaredModel: null,
      config,
    });
    const task = taskOf(snap);
    const current = resolveCardHarness(task, { harnessConfig: config, role: snap.role, listEvents: () => [] });
    const routed = routeCard({ ...inputsOf(snap), rolePref, models: config.models });
    assert.equal(routed.harness, current.harness, `${snap.id}: routeCard=${routed.harness} vs resolveCardHarness=${current.harness}`);
    const expectedModel = rolePref?.model && canonicalHarnessName(rolePref.harness) === routed.harness ? rolePref.model : null;
    assert.equal(routed.model, expectedModel, `${snap.id}: model chain ${routed.model}`);
  }
});

test("when-matching: 八个 when 键各自单独命中", () => {
  const base = { role: "implementer", kind: "implement", attempt: 0, escalation: false, declared: false, declaredHarness: null, minAcceptance: 0, minFiles: 0, rolePref: null, models: null };
  const one = (when, extra = {}) => routeCard({ ...base, ...extra }, { rules: [{ id: "solo", when, harness: "claude" }] });
  assert.equal(one({ role: "reviewer" }, { role: "reviewer" }).ruleId, "solo");
  assert.equal(one({ kind: "review" }, { kind: "review" }).ruleId, "solo");
  assert.equal(one({ attempt: { gte: 2 } }, { attempt: 3 }).ruleId, "solo");
  assert.equal(one({ escalation: true }, { escalation: true }).ruleId, "solo");
  assert.equal(one({ escalation: "any" }, { escalation: true }).ruleId, "solo");
  assert.equal(one({ declared: true }, { declared: true, declaredHarness: "doubao" }).ruleId, "solo");
  assert.equal(one({ minAcceptance: 3 }, { minAcceptance: 3 }).ruleId, "solo");
  assert.equal(one({ minFiles: 4 }, { minFiles: 5 }).ruleId, "solo");
  assert.equal(one({ busy: false }).ruleId, "solo");
  assert.equal(one({ busy: true }, { busy: true }).ruleId, "solo");
  // 负向：值不满足就不命中，链到下一条
  const miss = routeCard(base, { rules: [
    { id: "miss", when: { minAcceptance: 5 }, harness: "claude" },
    { id: "fallback", when: {}, harness: "doubao" },
  ] });
  assert.equal(miss.ruleId, "fallback");
});

test("when-matching: 按序首个命中（proposal 的 rework 形状）", () => {
  const out = routeCard(
    { role: "implementer", kind: "implement", attempt: 1, escalation: false, declared: false, declaredHarness: null, minAcceptance: 1, minFiles: 1, rolePref: null, models: { claude: "fable", doubao: "x" } },
    { rules: [
      { id: "escalate", when: { escalation: "any" }, harness: "claude" },
      { id: "declared", when: { declared: true }, harness: "$declared" },
      { id: "rework", when: { attempt: { gte: 1 } }, harness: "claude", model: "opus" },
      { id: "implementer-default", when: { role: "implementer" }, harness: "doubao" },
      { id: "fallback", when: {}, harness: "doubao" },
    ] },
  );
  assert.deepEqual(out, { harness: "claude", model: "opus", ruleId: "rework" });
});

test("negative: when 键拼错 → 加载时具名拒收（不静默永不命中）", () => {
  const bad = { rules: [{ id: "typo", when: { rolee: "implementer" }, harness: "doubao" }] };
  assert.throws(() => loadPolicy(bad), (e) => e.code === "unknown_when_key" && /rolee/.test(e.message));
  assert.throws(() => routeCard({}, bad), (e) => e.code === "unknown_when_key" && /rolee/.test(e.message));
  // 未知名在运行期也不命中（loadPolicy 已拒；这里防御性验证）
  assert.equal(WHEN_KEYS.includes("rolee"), false);
});

test("negative: 未知 harness / 跨家族 model / 坏 attempt / 坏 when 值 / 坏 schema / 重复 id 具名拒收", () => {
  assert.throws(() => loadPolicy({ rules: [{ id: "x", when: {}, harness: "nope-not-a-harness" }] }), (e) => e.code === "unknown_harness");
  assert.throws(() => loadPolicy({ rules: [{ id: "x", when: {}, harness: "doubao", model: "fable" }] }), (e) => e.code === "cross_family_model");
  assert.throws(() => loadPolicy({ rules: [{ id: "x", when: { attempt: 1 }, harness: "doubao" }] }), (e) => e.code === "bad_attempt");
  assert.throws(() => loadPolicy({ rules: [{ id: "x", when: { declared: "yes" }, harness: "doubao" }] }), (e) => e.code === "bad_when_value");
  assert.throws(() => loadPolicy({ rules: [{ id: "x", when: { minAcceptance: "3" }, harness: "doubao" }] }), (e) => e.code === "bad_when_value");
  assert.throws(() => loadPolicy({ rules: [{ id: "x", when: {}, harness: "doubao", model: "fable" }] }), (e) => e.code === "cross_family_model");
  assert.throws(() => loadPolicy({ schema: "wrong/v9", rules: [] }), (e) => e.code === "bad_schema");
  assert.throws(() => loadPolicy({ rules: [{ id: "x", when: {}, harness: "doubao" }, { id: "x", when: {}, harness: "claude" }] }), (e) => e.code === "duplicate_rule_id");
  // 变量引用的跨家族 model 在运行期具名拒收（加载期无法解析 $declared）
  assert.throws(() => routeCard({ declared: true, declaredHarness: "doubao" }, { rules: [{ id: "x", when: { declared: true }, harness: "$declared", model: "fable" }] }), (e) => e.code === "cross_family_model");
});

test("negative: 空规则表 / 缺 rules / null → 走内置默认", () => {
  for (const raw of [null, undefined, {}, { rules: [] }, { schema: "tide-dispatch-policy/v1", rules: [] }]) {
    assert.deepEqual(loadPolicy(raw).rules, BUILTIN_DEFAULT_RULES);
  }
  // 内置默认本身：escalated declared doubao 卡（base=doubao-cdp）→ 阶梯下一家 doubao-acp（escalate 压过 declared）
  const out = routeCard({ role: "implementer", kind: "implement", attempt: 0, escalation: true, declared: true, declaredHarness: "doubao", baseHarness: "doubao-cdp", minAcceptance: 0, minFiles: 0, rolePref: null, models: null });
  assert.equal(out.ruleId, "escalate");
  assert.equal(out.harness, "doubao-acp");
  // 大卡声明 doubao → declared 压过大卡保护
  const big = routeCard({ role: "implementer", kind: "implement", attempt: 0, escalation: false, declared: true, declaredHarness: "doubao", minAcceptance: 5, minFiles: 0, rolePref: null, models: null });
  assert.equal(big.ruleId, "declared");
  assert.equal(big.harness, "doubao-cdp"); // tide-harness-doubao-cdp：声明旧名 doubao 归一 doubao-cdp
});

test("negative: 无任何规则命中 → 具名抛错 no_rule_matched（不静默兜底）", () => {
  assert.throws(() => routeCard({}, { rules: [{ id: "x", when: { kind: "review" }, harness: "claude" }] }), (e) => e.code === "no_rule_matched");
});

test("model-chain: rule.model > rolePrefs[role].model(若同家) > models[harness] > null", () => {
  const base = { role: "implementer", kind: "implement", attempt: 0, escalation: false, declared: false, declaredHarness: null, minAcceptance: 0, minFiles: 0, models: { claude: "fable", doubao: "DeepSeek V4.1 Flash" } };
  // rule.model 优先
  assert.equal(routeCard(base, { rules: [{ id: "a", when: {}, harness: "claude", model: "opus" }] }).model, "opus");
  // rolePref 同家 → rolePref.model；不同家 → 不吃 role 的 model
  assert.equal(routeCard({ ...base, rolePref: { harness: "claude", model: "fable" } }, { rules: [{ id: "a", when: {}, harness: "claude" }] }).model, "fable");
  assert.equal(routeCard({ ...base, rolePref: { harness: "doubao", model: "fable" } }, { rules: [{ id: "a", when: {}, harness: "claude" }] }).model, "fable");
  // models[harness] 兜底
  assert.equal(routeCard(base, { rules: [{ id: "a", when: {}, harness: "claude" }] }).model, "fable");
  assert.equal(routeCard({ ...base, models: null }, { rules: [{ id: "a", when: {}, harness: "doubao" }] }).model, null);
});