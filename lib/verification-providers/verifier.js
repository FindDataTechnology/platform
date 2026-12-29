// provider: verifier · 内置实现 l0-numeric（maxLevel=L0）
// 高于 maxLevel 的 claim 一律 undetermined / not_implemented：不抛错、不返回 pass。
const LEVELS = ["L0", "L1", "L2", "L3"];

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

export function createL0NumericVerifier() {
  return {
    kind: "verifier",
    id: "l0-numeric",
    maxLevel() {
      return "L0";
    },
    check(claim) {
      const claimId = claim?.id ?? null;
      if (levelIndex(claim?.level) > 0) return verdict(claimId, "undetermined", "not_implemented", 0);
      const list = Array.isArray(claim?.evidence) ? claim.evidence : [];
      const ev = list.find((e) => e && typeof e.value === "number" && Number.isFinite(e.value));
      if (!ev) return verdict(claimId, "undetermined", "missing_evidence", 0);

      const target = Number(claim?.target?.value);
      if (!Number.isFinite(target)) return verdict(claimId, "undetermined", "unmeasurable_target", 0);
      const tolerance = Math.abs(Number(claim?.target?.tolerance ?? 0));
      const bound = Math.abs(Number(ev.bound ?? 0));
      const low = target - Math.abs(target * tolerance);
      const high = target + Math.abs(target * tolerance);
      const evLow = Number(ev.value) - bound;
      const evHigh = Number(ev.value) + bound;

      if (evHigh < low || evLow > high) return verdict(claimId, "fail", "out_of_tolerance", bound);
      if (evLow >= low && evHigh <= high) return verdict(claimId, "pass", "within_tolerance", bound);
      return verdict(claimId, "undetermined", "bound_overlaps_target", bound);
    },
  };
}
