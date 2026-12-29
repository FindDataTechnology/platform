// ── Ability promotion gate (pure evaluation) ─────────────────────────────────
//
// Decides whether a channel move (promote/rollback) may proceed based on:
//   · windowed contract health of the target version (samples + blocked rate)
//   · observed spawn outcomes of the target version (samples + failure rate)
//   · high-risk manifest diffs between current and target (requires confirmation)
//
// Pure + deterministic: callers pass the health report and diff; this module
// never touches storage, clocks or the network.

export const PROMOTION_SCHEMA = "ability-promotion-eval/1";
export const HIGH_RISK_WARNING_CODES = Object.freeze([
  "major_version_bump",
  "contract_changed",
  "skills_removed",
  "mcp_required_added",
  "permissions_added",
]);

export const DEFAULT_PROMOTION_POLICY = Object.freeze({
  windowDays: 30,
  minContractSamples: 0,
  maxBlockedRate: null,
  minOutcomeSamples: 0,
  maxFailureRate: null,
  requireHighRiskConfirmation: true,
});

function policyError(message, details = null) {
  const err = new Error(message);
  err.code = "ABILITY_PROMOTION_POLICY_INVALID";
  err.status = 400;
  if (details) err.details = details;
  return err;
}

function normalizeRate(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 1) throw policyError(`${label} must be a number between 0 and 1`);
  return num;
}

function normalizeCount(value, label, { integer = true } = {}) {
  if (value === undefined || value === null || value === "") return 0;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || (integer && !Number.isInteger(num))) {
    throw policyError(`${label} must be a non-negative${integer ? " integer" : " number"}`);
  }
  return num;
}

/** Normalize/validate a promotion policy; null/undefined → documented defaults. */
export function normalizePromotionPolicy(input = null, overrides = {}) {
  const raw = { ...(input && typeof input === "object" ? input : {}), ...(overrides && typeof overrides === "object" ? overrides : {}) };
  let windowDays = raw.windowDays ?? DEFAULT_PROMOTION_POLICY.windowDays;
  windowDays = Number(windowDays);
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 365) {
    throw policyError("windowDays must be an integer between 1 and 365");
  }
  const requireHighRiskConfirmation = raw.requireHighRiskConfirmation !== false;
  return {
    windowDays,
    minContractSamples: normalizeCount(raw.minContractSamples, "minContractSamples"),
    maxBlockedRate: normalizeRate(raw.maxBlockedRate, "maxBlockedRate"),
    minOutcomeSamples: normalizeCount(raw.minOutcomeSamples, "minOutcomeSamples"),
    maxFailureRate: normalizeRate(raw.maxFailureRate, "maxFailureRate"),
    requireHighRiskConfirmation,
  };
}

/**
 * Evaluate a candidate channel move.
 * Returns `{ schema, decision, blockers, highRisk, requiresConfirmation, policy, signals }`.
 */
export function evaluateAbilityPromotion({
  abilityId = null,
  channel = "stable",
  fromVersion = null,
  toVersion = null,
  diff = null,
  health = null,
  policy = null,
  confirm = false,
} = {}) {
  const normalizedPolicy = normalizePromotionPolicy(policy);
  const versionHealth = Array.isArray(health?.versions)
    ? health.versions.find((row) => row.version === toVersion) ?? null
    : null;
  const contract = versionHealth?.contract ?? null;
  const outcomes = versionHealth?.outcomes ?? null;

  const contractSamples = Number(contract?.window ?? 0);
  const blockedRate = contract?.windowBlockedRate ?? null;
  const outcomeSamples = Number(outcomes?.withOutcome ?? 0);
  const failureRate = outcomes?.failureRate ?? null;

  const blockers = [];
  if (normalizedPolicy.minContractSamples > 0 && contractSamples < normalizedPolicy.minContractSamples) {
    blockers.push({
      code: "insufficient_contract_samples",
      message: `contract samples in window ${contractSamples} < required ${normalizedPolicy.minContractSamples}`,
      have: contractSamples,
      require: normalizedPolicy.minContractSamples,
    });
  }
  if (normalizedPolicy.maxBlockedRate != null) {
    if (blockedRate == null) {
      blockers.push({
        code: "no_contract_data",
        message: "no windowed contract samples available to evaluate maxBlockedRate",
        threshold: normalizedPolicy.maxBlockedRate,
      });
    } else if (blockedRate > normalizedPolicy.maxBlockedRate) {
      blockers.push({
        code: "blocked_rate_exceeded",
        message: `window blocked rate ${blockedRate} exceeds ${normalizedPolicy.maxBlockedRate}`,
        value: blockedRate,
        threshold: normalizedPolicy.maxBlockedRate,
      });
    }
  }
  if (normalizedPolicy.minOutcomeSamples > 0 && outcomeSamples < normalizedPolicy.minOutcomeSamples) {
    blockers.push({
      code: "insufficient_outcome_samples",
      message: `outcome samples ${outcomeSamples} < required ${normalizedPolicy.minOutcomeSamples}`,
      have: outcomeSamples,
      require: normalizedPolicy.minOutcomeSamples,
    });
  }
  if (normalizedPolicy.maxFailureRate != null) {
    if (failureRate == null) {
      blockers.push({
        code: "no_outcome_data",
        message: "no observed outcome samples available to evaluate maxFailureRate",
        threshold: normalizedPolicy.maxFailureRate,
      });
    } else if (failureRate > normalizedPolicy.maxFailureRate) {
      blockers.push({
        code: "failure_rate_exceeded",
        message: `outcome failure rate ${failureRate} exceeds ${normalizedPolicy.maxFailureRate}`,
        value: failureRate,
        threshold: normalizedPolicy.maxFailureRate,
      });
    }
  }

  const warnings = Array.isArray(diff?.warnings) ? diff.warnings : [];
  const highRisk = warnings.filter((warning) => HIGH_RISK_WARNING_CODES.includes(warning?.code));
  const requiresConfirmation = normalizedPolicy.requireHighRiskConfirmation && highRisk.length > 0 && confirm !== true;
  const decision = blockers.length > 0 ? "blocked" : requiresConfirmation ? "confirmation_required" : "allow";

  return {
    schema: PROMOTION_SCHEMA,
    abilityId: abilityId ?? null,
    channel: String(channel ?? "stable").toLowerCase(),
    fromVersion: fromVersion ?? null,
    toVersion: toVersion ?? null,
    decision,
    blockers,
    highRisk,
    requiresConfirmation,
    policy: normalizedPolicy,
    signals: {
      contractSamples,
      contractEvents: Number(contract?.events ?? 0),
      contractBlocked: Number(contract?.windowBlocked ?? 0),
      blockedRate,
      windowViolationRate: contract?.windowViolationRate ?? null,
      outcomeSamples,
      failureRate,
      successRate: outcomes?.successRate ?? null,
      avgDurationMs: outcomes?.durationMs?.avg ?? null,
      avgTokens: outcomes?.tokens?.avg ?? null,
      avgCostUsd: outcomes?.costUsd?.avg ?? null,
    },
  };
}
