/**
 * dispatch-policy — 卡级 harness/model 路由规则引擎（tide-card-harness-routing 1.1）。
 *
 * routeCard(inputs, policy) → {harness, model, ruleId}：纯函数，规则按序取首个命中，
 * node --test 直接覆盖（1.2 才接线：resolveCardHarness 改调它，读
 * ~/.facet/dispatch-policy.json，缺文件 = 内置默认）。
 *
 * 内置默认规则表**就是**现行 resolveCardHarness 的行为搬家（不是另一条代码路径）：
 *   escalate(空转换人) > declared(卡声明) > big-card/big-files(大卡保护 claude)
 *   > role-pref(岗位偏好) > fallback(doubao)。
 * 阈值 3/4 即 lib/harness-tiering.mjs 硬编码值的搬家——解码不重建行为。
 *
 * when 键拼错在 loadPolicy 具名拒收：一条永远不命中的规则比没有更坏
 * （静默永不命中 = 新 harness 永远不生效，还没人知道该查哪）。
 */

import { harnessKnowsModel, KNOWN_HARNESSES, canonicalHarness } from "../scripts/lib/harness-models.mjs";
import { primaryHarness, ladderEnd, nextHarness, DEFAULT_LADDER } from "./harness-ladder.js";
import { tieredHarnessBySize } from "../scripts/lib/harness-tiering.mjs";
import { canonicalHarnessName } from "./harness-alias.js";

export const POLICY_SCHEMA = "tide-dispatch-policy/v1";

/** harness 变量引用（$declared 取卡声明；$rolePref 取岗位偏好层；$ladderPrimary/$ladderEnd 取阶梯）。 */
export const HARNESS_REFS = Object.freeze({
  $declared: "declaredHarness",
  $rolePref: "rolePref",
  $ladderPrimary: "ladderPrimary",
  $ladderEnd: "ladderEnd",
  // 三车道（2026-12-20）：体量分层去向（大→doubao-cdp、小→doubao-acp）与阶梯内下一家（换人）。
  $tiered: "tiered",
  $escalateTo: "escalateTo",
});

/** when 键闭集。rolePref 为内部键：岗位偏好层由解析器算好注入，规则作者不必也不该写它。 */
export const WHEN_KEYS = Object.freeze([
  "role", "kind", "attempt", "escalation", "declared",
  "minAcceptance", "minFiles", "busy", "rolePref",
]);

/**
 * 内置默认规则表。escalation/busy 真值三态：true / "any" = 该状态为真，false = 该状态为假。
 *
 * 三车道（2026-12-20 用户裁决）：大卡 → doubao-cdp（桌面 CDP 桥），小卡 → doubao-acp
 * （官方 ACP CLI），claude-acp 兜底（阶梯终点）。规则用派生变量引用，不写死名字：
 *   $tiered    = 体量分层去向（acc>=3 ∨ files>=4 → big，否则 small）
 *   $escalateTo = 阶梯里 base 的下一家（base 由 inputs.baseHarness 注入；无下一家 → 留 base）
 * 缺 ladder 时按内置默认阶梯解析（[doubao-cdp, doubao-acp, claude-acp]）。
 *
 * 顺序即优先级：换人 > 声明 > 体量分层 > （岗位偏好回落）> 兜底。
 * 大卡/大文件两条规则保留只为 `tide inspect` 的 ruleId 可读，去向 = $tiered。
 */
export const BUILTIN_DEFAULT_RULES = Object.freeze([
  { id: "escalate", when: { escalation: "any" }, harness: "$escalateTo" },
  { id: "declared", when: { declared: true }, harness: "$declared" },
  { id: "big-card", when: { minAcceptance: 3 }, harness: "$tiered" },
  { id: "big-files", when: { minFiles: 4 }, harness: "$tiered" },
  { id: "fallback", when: {}, harness: "$tiered" },
]);

function named(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * when 匹配（空 when = 永远命中）。
 * 未知键防御性不命中——loadPolicy 已拒收，正常路径到不了这里。
 */
function whenMatches(rule, inputs) {
  const when = rule.when;
  if (!when || typeof when !== "object") return false;
  for (const [key, val] of Object.entries(when)) {
    switch (key) {
      case "role":
        if (typeof val !== "string" || val !== inputs.role) return false;
        break;
      case "kind":
        if (val !== inputs.kind) return false;
        break;
      case "attempt": {
        const gte = val?.gte;
        if (typeof gte !== "number" || !Number.isFinite(gte) || gte < 0) return false;
        if ((inputs.attempt ?? 0) < gte) return false;
        break;
      }
      case "escalation":
      case "busy": {
        const want = val === true || val === "any";
        const got = key === "escalation" ? inputs.escalation === true : inputs.busy === true;
        if (want !== got) return false;
        break;
      }
      case "declared":
        if (val !== true || inputs.declared !== true) return false;
        break;
      case "minAcceptance":
        if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return false;
        if ((inputs.minAcceptance ?? 0) < val) return false;
        break;
      case "minFiles":
        if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return false;
        if ((inputs.minFiles ?? 0) < val) return false;
        break;
      case "rolePref":
        if (val !== true || typeof inputs.rolePref?.harness !== "string") return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

/** 规则的 harness：字面量；变量引用在运行期解析（缺声明 = 具名拒收，不静默空转）。 */
function resolveHarnessRef(rule, inputs) {
  const h = rule.harness;
  if (typeof h !== "string" || !h.trim()) {
    throw named("missing_harness", `dispatch-policy: rule '${rule.id}': harness must be a non-empty string or a $ variable ref`);
  }
  if (HARNESS_REFS[h] != null) {
    // 三车道派生变量（2026-12-20）：$tiered = 体量分层去向；$escalateTo = 阶梯里 base 的下一家（无下一家 → 留 base）。
    if (h === "$tiered") {
      const n = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
      return tieredHarnessBySize({
        acceptance: Array.from({ length: n(inputs.minAcceptance) }),
        files: Array.from({ length: n(inputs.minFiles) }),
      }).harness;
    }
    if (h === "$escalateTo") {
      const ladder = inputs.ladder && Array.isArray(inputs.ladder.priority) && inputs.ladder.priority.length
        ? inputs.ladder
        : DEFAULT_LADDER;
      const base = typeof inputs.baseHarness === "string" && inputs.baseHarness.trim() ? inputs.baseHarness.trim() : null;
      // 2026-12-21 用户裁决：大卡（acc>=3 ∨ files>=4）从 doubao-cdp 失败时优先
      // codex-acp（旧配置含 claude-acp 时兼容），跳过同账号 doubao-acp；
      // 与 resolveCardHarness 的 escalationLadder 保持对拍等价。
      const nBig = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
      const big = nBig(inputs.minAcceptance) >= 3 || nBig(inputs.minFiles) >= 4;
      const order = (Array.isArray(ladder.priority) ? ladder.priority : []).map(canonicalHarnessName);
      const preferred = order.includes("codex-acp") ? "codex-acp" : (order.includes("claude-acp") ? "claude-acp" : null);
      if (big && base === "doubao-cdp" && preferred) return preferred;
      return nextHarness(base, ladder) ?? base ?? "";
    }
    // 阶梯变量：$ladderPrimary = 主力（首位），$ladderEnd = 终点（末位）。
    if (h === "$ladderPrimary" || h === "$ladderEnd") {
      const ladder = inputs.ladder && Array.isArray(inputs.ladder.priority) && inputs.ladder.priority.length
        ? inputs.ladder
        : DEFAULT_LADDER;
      const v = h === "$ladderPrimary" ? primaryHarness(ladder) : ladderEnd(ladder);
      if (typeof v !== "string" || !v.trim()) {
        throw named("missing_harness", `dispatch-policy: rule '${rule.id}': ${h} resolved to empty (ladder has no harness)`);
      }
      return v.trim();
    }
    const v = HARNESS_REFS[h] === "rolePref" ? inputs.rolePref?.harness : inputs[HARNESS_REFS[h]];
    if (typeof v !== "string" || !v.trim()) {
      throw named("missing_harness", `dispatch-policy: rule '${rule.id}': ${h} is not declared on this card (fired without a declaration)`);
    }
    // tide-harness-doubao-cdp：声明/岗位偏好里的旧名（doubao）与 resolveCardHarness 同一处归一。
    return canonicalHarnessName(v.trim()) || v.trim();
  }
  return h.trim();
}

/** model 回落链：rule.model > rolePrefs[role].model(若 harness 同家) > models[harness] > harness 默认。 */
function chooseModel(rule, harness, inputs) {
  if (rule.model != null) {
    if (!harnessKnowsModel(harness, rule.model)) {
      throw named("cross_family_model", `dispatch-policy: rule '${rule.id}': model '${rule.model}' is not a ${harness} model`);
    }
    return rule.model;
  }
  const rolePref = inputs.rolePref;
  if (rolePref?.model && canonicalHarnessName(rolePref.harness) === harness) return rolePref.model;
  const m = inputs.models?.[harness];
  return typeof m === "string" && m.trim() ? m.trim() : null;
}

/**
 * 校验 + 规范化一份规则表。null/缺规则 = 内置默认（旧行为逐字节等价）。
 * 非法即具名抛错：unknown_when_key / bad_attempt / bad_when_value /
 * bad_rule_id / duplicate_rule_id / bad_harness / unknown_harness /
 * bad_model / cross_family_model / bad_schema / bad_rules。
 */
export function validatePolicy(raw) {
  if (raw == null) return { schema: POLICY_SCHEMA, rules: BUILTIN_DEFAULT_RULES };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw named("bad_policy_shape", `dispatch-policy: expected an object, got ${Array.isArray(raw) ? "array" : typeof raw}`);
  }
  if (raw.schema != null && raw.schema !== POLICY_SCHEMA) {
    throw named("bad_schema", `dispatch-policy: schema '${raw.schema}' ≠ '${POLICY_SCHEMA}'`);
  }
  const list = raw.rules;
  if (list == null) return { schema: POLICY_SCHEMA, rules: BUILTIN_DEFAULT_RULES };
  if (!Array.isArray(list)) throw named("bad_rules", "dispatch-policy: rules must be an array");
  if (list.length === 0) return { schema: POLICY_SCHEMA, rules: BUILTIN_DEFAULT_RULES };

  const seen = new Set();
  const rules = list.map((rule, i) => {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      throw named("bad_rule", `dispatch-policy: rules[${i}] must be an object`);
    }
    const id = rule.id;
    if (typeof id !== "string" || !id.trim()) {
      throw named("bad_rule_id", `dispatch-policy: rules[${i}].id must be a non-empty string`);
    }
    if (seen.has(id)) throw named("duplicate_rule_id", `dispatch-policy: duplicate rule id '${id}'`);
    seen.add(id);

    const when = rule.when ?? {};
    if (typeof when !== "object" || Array.isArray(when)) {
      throw named("bad_when", `dispatch-policy: rule '${id}': when must be an object`);
    }
    for (const [key, val] of Object.entries(when)) {
      if (!WHEN_KEYS.includes(key)) {
        throw named("unknown_when_key", `dispatch-policy: rule '${id}': unknown when key '${key}' (known: ${WHEN_KEYS.join("|")})`);
      }
      if ((key === "declared" || key === "rolePref") && val !== true) {
        throw named("bad_when_value", `dispatch-policy: rule '${id}': when.${key} must be true`);
      }
      if ((key === "role" || key === "kind") && typeof val !== "string") {
        throw named("bad_when_value", `dispatch-policy: rule '${id}': when.${key} must be a string`);
      }
      if ((key === "escalation" || key === "busy") && ![true, false, "any"].includes(val)) {
        throw named("bad_when_value", `dispatch-policy: rule '${id}': when.${key} must be true / false / "any"`);
      }
      if ((key === "minAcceptance" || key === "minFiles") && (typeof val !== "number" || !Number.isFinite(val) || val < 0)) {
        throw named("bad_when_value", `dispatch-policy: rule '${id}': when.${key} must be a non-negative number`);
      }
      if (key === "attempt" && (typeof val !== "object" || val === null || Array.isArray(val) || typeof val.gte !== "number" || !Number.isFinite(val.gte) || val.gte < 0)) {
        throw named("bad_attempt", `dispatch-policy: rule '${id}': when.attempt must be {"gte": <non-negative number>}`);
      }
    }

    const harness = rule.harness;
    if (typeof harness !== "string" || !harness.trim()) {
      throw named("bad_harness", `dispatch-policy: rule '${id}': harness must be a non-empty string (or $declared / $rolePref)`);
    }
    const literal = HARNESS_REFS[harness] ? null : harness.trim();
    if (literal != null && !KNOWN_HARNESSES.includes(canonicalHarness(literal))) {
      throw named("unknown_harness", `dispatch-policy: rule '${id}': unknown harness '${literal}'`);
    }
    if (rule.model != null) {
      if (typeof rule.model !== "string" || !rule.model.trim()) {
        throw named("bad_model", `dispatch-policy: rule '${id}': model must be a non-empty string`);
      }
      // 变量引用的 harness 无法在加载期解析 → 放宽到运行期（resolveHarnessRef/chooseModel 具名拒收）。
      if (literal != null && !harnessKnowsModel(literal, rule.model)) {
        throw named("cross_family_model", `dispatch-policy: rule '${id}': model '${rule.model}' is not a ${literal} model`);
      }
    }
    return { ...rule, when, harness: harness.trim(), model: typeof rule.model === "string" && rule.model.trim() ? rule.model.trim() : null };
  });
  return { schema: POLICY_SCHEMA, rules };
}

/** 加载入口（1.2 接文件读取）：null/缺/空 = 内置默认。 */
export function loadPolicy(raw) {
  return validatePolicy(raw);
}

/**
 * 纯路由：inputs → {harness, model, ruleId}。
 * inputs.rolePref 由 rolePreferenceFor 算好注入（岗位偏好层）；escalation 布尔化。
 * 无任何规则命中 = 具名抛错 no_rule_matched（不静默兜底——配置缺口要响）。
 */
export function routeCard(inputs = {}, policy = {}) {
  const rules = validatePolicy(policy).rules;
  for (const rule of rules) {
    if (whenMatches(rule, inputs)) {
      const harness = resolveHarnessRef(rule, inputs);
      return { harness, model: chooseModel(rule, harness, inputs), ruleId: rule.id };
    }
  }
  throw named("no_rule_matched", "dispatch-policy: no rule matched — add a fallback rule");
}