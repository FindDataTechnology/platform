// Subagent dispatch policy derived from the runtime tier (runtime-profile
// 6.1/6.2/6.3). Pure seam: no runner/DB access. The runner/upstream enforces
// the policy at dispatch; this module owns the derived decision and the
// structured error codes so the gate and the contract tests share one source.

import { getTier, resolveSubagents } from "./runtime-profiles.js";

// Structured dispatch rejections. Surfaced as the `code` on a refused spawn;
// mirror the existing gate-error shape (RUNTIME_PROFILE_UNKNOWN /
// RUNTIME_KNOB_UNAVAILABLE) rather than a free-text failure.
export const SUBAGENT_ERROR_CODES = Object.freeze({
  SLOTS_EXHAUSTED: "SUBAGENT_SLOTS_EXHAUSTED",
  MODEL_NOT_ALLOWED: "SUBAGENT_MODEL_NOT_ALLOWED",
  DEPTH_LIMIT: "SUBAGENT_DEPTH_LIMIT",
});

/**
 * Model whitelist gate (6.2).
 *
 * - `allowedModels` empty → follow the parent model (v1: same persona, parent
 *   model; no free model invention).
 * - non-empty → the requested model must be in the set; otherwise reject with
 *   `SUBAGENT_MODEL_NOT_ALLOWED`, listing the allowed set. Never silently
 *   substitute a default.
 *
 * @param {{allowedModels?: string[], requestedModel?: string|null, parentModel?: string|null}} input
 */
export function resolveSubagentModel({ allowedModels = [], requestedModel = null, parentModel = null } = {}) {
  const whitelist = Array.isArray(allowedModels) ? allowedModels.filter((m) => typeof m === "string" && m) : [];
  if (whitelist.length === 0) {
    return { allowed: true, model: parentModel ?? null, source: "parent", code: null, allowedModels: [] };
  }
  if (requestedModel && whitelist.includes(requestedModel)) {
    return { allowed: true, model: requestedModel, source: "policy", code: null, allowedModels: whitelist };
  }
  return {
    allowed: false,
    model: null,
    source: "rejected",
    code: SUBAGENT_ERROR_CODES.MODEL_NOT_ALLOWED,
    allowedModels: whitelist,
  };
}

/**
 * Derive the dispatch policy for one tier.
 *
 * - `maxSlots`: tier `subagents.max` (0 = lane closed).
 * - `maxDepth`: service/minimal faces cap delegation at one hop (no second-level
 *   spawn); `null` keeps the upstream default for standard.
 * - `forkEnabled`: service face exposes the spawn provider only (D5); the fork
 *   provider/tool stays suppressed.
 * - `allowedModels`: tier model whitelist (`[]` = follow parent).
 *
 * @param {string} tierId
 */
export function subagentDispatchPolicy(tierId) {
  const tier = getTier(tierId);
  const sub = resolveSubagents(tier);
  const minimal = tier?.composition === "minimal";
  return {
    tier: tier?.id ?? "standard",
    maxSlots: sub?.max ?? 0,
    maxDepth: minimal ? 1 : null,
    forkEnabled: !minimal,
    allowedModels: sub?.models ?? [],
  };
}

/**
 * The host-row config fragment the runtime-profile patch carries. Keys the
 * upstream subagent host plugin understands (`maxActiveSubagents`, `maxDepth`);
 * the model whitelist stays in the policy seam and rides the selection-policy
 * event at dispatch — it is not a host-plugin config key.
 */
export function subagentHostConfig(tierId) {
  const policy = subagentDispatchPolicy(tierId);
  const config = { maxActiveSubagents: policy.maxSlots };
  if (policy.maxDepth != null) config.maxDepth = policy.maxDepth;
  return config;
}
