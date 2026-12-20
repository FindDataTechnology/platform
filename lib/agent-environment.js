// Agent environments — per-agent granularity over the per-user pool
// (openspec: virtualized-agent-environments, design D8 / spec agent-environment).
//
// The platform's isolation substrate is the per-user *cell* (server+data dir).
// This module models the ENVIRONMENT as a per-AGENT object carved from that
// substrate: a user has one pool (their total cap), and each agent gets its own
// environment (own envId, own budget) inside it. Nothing here spawns anything —
// it is the pure shape + pool-scoping the reconciler will read.
//
// envId is assigned by the registry, NOT derived from the agent name — a rename
// must not move the environment (spec: 身份不随改名漂移). So it is a required
// input, never a hash of other fields.

import { normalizeDims, computePoolShadow } from "./environment-pool.js";

/**
 * Normalize an environment descriptor bound to (user, agent).
 *
 * @param {{envId:string, userId:string, agentId:string, dims?:object, capabilities?:string[]}} spec
 * @returns {{envId:string, userId:string, agentId:string, dims:object, capabilities:string[]}}
 * @throws when envId / userId / agentId is missing (never invent an identity)
 */
export function createEnvironment({ envId, userId, agentId, dims = {}, capabilities = [] } = {}) {
  const id = String(envId ?? "").trim();
  const user = String(userId ?? "").trim();
  const agent = String(agentId ?? "").trim();
  if (!id) throw new Error("environment requires a stable envId");
  if (!user) throw new Error("environment requires a userId (pool owner)");
  if (!agent) throw new Error("environment requires an agentId");
  const caps = [...new Set((Array.isArray(capabilities) ? capabilities : []).map((c) => String(c)).filter(Boolean))];
  return { envId: id, userId: user, agentId: agent, dims: normalizeDims(dims), capabilities: caps };
}

/** Environments owned by one user. */
export function environmentsForUser(environments = [], userId) {
  const u = String(userId ?? "").trim();
  return environments.filter((e) => e?.userId === u);
}

/**
 * Shadow pool read per user: each user's pool is computed over only that user's
 * environments (per-agent usage aggregated by owner). Environments with an
 * unknown owner are grouped under the empty-string key so they are still counted
 * somewhere rather than silently dropped.
 *
 * @param {Array<{userId:string, dims:object, hot?:boolean, envId:string}>} environments
 * @param {(userId:string)=>object} poolOf user id → that user's total cap
 * @returns {Record<string, object>} userId → computePoolShadow result
 */
export function poolShadowByUser(environments = [], poolOf = () => ({})) {
  const byUser = new Map();
  for (const e of environments) {
    const key = String(e?.userId ?? "");
    if (!byUser.has(key)) byUser.set(key, []);
    byUser.get(key).push(e);
  }
  const out = {};
  for (const [userId, envs] of byUser) {
    out[userId] = computePoolShadow({ environments: envs, pool: poolOf(userId) });
  }
  return out;
}
