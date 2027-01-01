// 验证脚手架 · 判定核（L0，纯确定性，无 IO / 无网络 / 无随机）
// 契约见 docs/verification/contracts.md D1：claim + 证据 + 误差界 → pass / fail / undetermined。
// 不变量：undetermined 永不等于 pass；父误差界不小于子件最大误差界（区间只能变宽）。

const LEVELS = ["L0", "L1", "L2", "L3"];

export const VERDICT_REASONS = Object.freeze([
  "within_tolerance",
  "out_of_tolerance",
  "missing_evidence",
  "no_verifier",
  "bound_overlaps_target",
  "not_implemented",
  "unmeasurable_target",
  "weakest_child",
]);

function levelIndex(level) {
  const i = LEVELS.indexOf(String(level ?? "L0"));
  return i < 0 ? 0 : i;
}

function verdict(claimId, state, reason, bound) {
  return {
    schema: "verification-verdict/1",
    claim_id: claimId ?? null,
    state,
    reason,
    bound,
    children: [],
    demoted_by: [],
  };
}

/** 取第一条带数值的证据；无则返回 null。 */
function firstUsableEvidence(claim) {
  const list = Array.isArray(claim?.evidence) ? claim.evidence : [];
  for (const e of list) {
    if (e && typeof e.value === "number" && Number.isFinite(e.value)) return e;
  }
  return null;
}

/**
 * 单条 claim 求值（D1.1 五步，短路、先严后宽）。
 * @param {object} claim verification-claim/1
 * @param {{maxLevel?: string}} [opts] 当前环境可用的最高校验等级，缺省 L0
 */
export function evaluate(claim, { maxLevel = "L0" } = {}) {
  const claimId = claim?.id ?? null;
  const evidence = firstUsableEvidence(claim);
  if (!evidence) return verdict(claimId, "undetermined", "missing_evidence", 0);
  if (levelIndex(claim?.level) > levelIndex(maxLevel)) return verdict(claimId, "undetermined", "no_verifier", 0);

  const target = Number(claim?.target?.value);
  const tolerance = Math.abs(Number(claim?.target?.tolerance ?? 0));
  if (!Number.isFinite(target)) return verdict(claimId, "undetermined", "unmeasurable_target", 0);

  const bound = Math.abs(Number(evidence.bound ?? 0));
  const value = Number(evidence.value);
  const low = target - Math.abs(target * tolerance);
  const high = target + Math.abs(target * tolerance);
  const evLow = value - bound;
  const evHigh = value + bound;

  if (evHigh < low || evLow > high) return verdict(claimId, "fail", "out_of_tolerance", bound);
  if (evLow >= low && evHigh <= high) return verdict(claimId, "pass", "within_tolerance", bound);
  return verdict(claimId, "undetermined", "bound_overlaps_target", bound);
}

/**
 * 组合（D1.3 最弱环）：state 取最弱，bound 取各件最大，demoted_by 记全部非 pass 子件。
 * fail 与 undetermined 同时存在时取 fail。
 */
export function combine(verdicts) {
  const list = Array.isArray(verdicts) ? verdicts : [];
  const children = list.map((v) => ({
    claim_id: v?.claim_id ?? null,
    state: v?.state ?? "undetermined",
    bound: Number(v?.bound) || 0,
  }));
  const bound = children.reduce((max, c) => Math.max(max, c.bound), 0);
  const nonPass = children.filter((c) => c.state !== "pass");
  const state = nonPass.some((c) => c.state === "fail") ? "fail" : nonPass.length ? "undetermined" : "pass";
  const reason = nonPass.length ? "weakest_child" : "within_tolerance";
  return {
    schema: "verification-verdict/1",
    claim_id: null,
    state,
    reason,
    bound,
    children,
    demoted_by: nonPass.map((c) => c.claim_id),
  };
}
