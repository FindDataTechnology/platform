/**
 * rolePreferenceFor — 岗位级 harness/model 偏好的纯解析器（user 2026-12-13）。
 *
 * 用户原话：「不同的岗位的 ai harness 和 model 的偏好也应该处理… 规划岗用 codex
 * 配合 smart 模型，合并岗用 claude 配合 smart 模型，执行岗用 doubao 或者 claude
 * 用 deepseek 模型」。
 *
 * 三层，逐层回退（卡 > 岗位 > 默认）：
 *   1. 卡级声明（tasks.yaml `harness:` / `model:`）——作者最知道这张卡多难；
 *   2. 岗位偏好（本模块，来自 ~/.facet/harness.json `rolePrefs`，随看板可改）；
 *   3. 调用方传入的默认（run 级 --harness / resolveHarness 链 / 档位推断）。
 *
 * 返回值里的 `harness` 为 null 表示「岗位未偏好，交给默认」——绝不在这里硬编码
 * 岗位→harness 映射，那是配置（人可见可改），不是代码。
 *
 * 纯函数：配置以参数传入，零 IO，可直接 node --test。
 */

/** 岗位 → 卡角色字段的别名表：卡上的 role 值就是 pack agent id（tide-reviewer…）。 */
export const ROLE_ALIASES = Object.freeze({
  "tide-implementer": "implementer",
  "tide-reviewer": "reviewer",
  "tide-verifier": "verifier",
  "tide-steward": "steward",
  "tide-dispatch": "dispatcher",
  "tide-proposer": "proposer",
  "tide-planner": "planner",
  planner: "planner",
  proposer: "proposer",
  steward: "steward",
  dispatcher: "dispatcher",
  implementer: "implementer",
  reviewer: "reviewer",
  verifier: "verifier",
});

/** 偏好表的岗位闭集（看板下拉与校验共用；与 ROLE_ALIASES 的值域一致）。 */
export const PREF_ROLES = Object.freeze(["planner", "proposer", "implementer", "reviewer", "verifier", "steward", "dispatcher"]);

/**
 * 岗位包的默认来源 = facet 市场包 id（2026-12-17 用户裁决：岗位能力是 facet 的能力，
 * tide 只是调用方）。tide 的两个发起点（tide-role / tide-run-backlog）都从这里取，
 * 不许各自再拼本地目录。`--pack <本地目录>` 仍是显式覆盖（离线开发 / A-B 对照）。
 * packId 台账在 fleet-packs/README.md；改版 = 先在 fleet-packs 铸好再发布，id 不变。
 */
export const ROLE_PACK_REF = "k-LyGsXsyG1dE313M967Lg";

/** 规范化岗位名：pack agent id 或裸名都收，未知返回 null（调用方决定是否报错）。 */
export function normalizeRoleName(role) {
  if (typeof role !== "string") return null;
  const key = role.trim();
  if (!key) return null;
  return ROLE_ALIASES[key] ?? (PREF_ROLES.includes(key) ? key : null);
}

/**
 * @param {object} o
 * @param {string|null} o.role        卡/回合的岗位（pack agent id 或裸名）
 * @param {string|null} o.declaredHarness 卡级 harness 声明
 * @param {string|null} o.declaredModel   卡级 model 声明
 * @param {object|null} o.config      harness.json 全文（读 .rolePrefs）
 * @returns {{harness: string|null, model: string|null, via: string}}
 *   via ∈ declared(pick) | role | default —— 记录每个值来自哪一层，
 *   看板「为什么这张卡跑在 X」直接展示它，不靠人猜。
 */
export function rolePreferenceFor({ role = null, declaredHarness = null, declaredModel = null, config = null } = {}) {
  const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const roleKey = normalizeRoleName(role);
  const pref = roleKey ? config?.rolePrefs?.[roleKey] ?? null : null;
  const roleHarness = pick(pref?.harness);
  const roleModel = pick(pref?.model);
  const cardHarness = pick(declaredHarness);
  const cardModel = pick(declaredModel);
  // Card wins per FIELD: a card may declare harness only and inherit the role's
  // model — but a model belonging to a DIFFERENT harness must never ride along
  // (12-13: fable on a doubao card = 1s deaths). So model falls back to the role
  // only when the winner harness equals the harness the role model was chosen for.
  const harness = cardHarness ?? roleHarness ?? null;
  let model = cardModel;
  let via = cardHarness ? "declared" : roleHarness ? "role" : "default";
  if (!model) {
    const modelHarness = roleHarness === harness ? harness : null;
    if (roleModel && modelHarness) {
      model = roleModel;
      if (via === "default") via = "role";
    }
  }
  return { harness, model: model ?? null, via, role: roleKey };
}
