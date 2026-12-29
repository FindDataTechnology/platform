// ── Ability write authorization (unified RBAC decision + legacy group fallback) ──
//
// Ability write routes carry stable semantic resources (`api:ability/<action>`) so
// policies can target them directly. The route gate calls the pure decision point
// with the live policy snapshot supplied by the host:
//   · explicit policy allow  → allow (overrides the legacy group allowlist)
//   · policy deny (enforced) → deny
//   · no matching policy     → keep the legacy creators/platform/admin group gate
// Failure to load policies fails closed with RBAC_ERROR.

import { evaluate } from "./rbac-decision.js";

export const ABILITY_WRITE_ACTIONS = Object.freeze({
  publish: Object.freeze({ action: "create", resource: "api:ability/publish", method: "POST", path: "/api/abilities" }),
  channelMove: Object.freeze({ action: "update", resource: "api:ability/channel-move", method: "PUT", path: "/api/abilities/:id/channels/:channel" }),
  channelRollback: Object.freeze({ action: "update", resource: "api:ability/channel-rollback", method: "POST", path: "/api/abilities/:id/channels/:channel/rollback" }),
  rolloutSet: Object.freeze({ action: "update", resource: "api:ability/rollout-set", method: "PUT", path: "/api/abilities/:id/channels/:channel/rollout" }),
  lifecycleSet: Object.freeze({ action: "update", resource: "api:ability/lifecycle-set", method: "POST", path: "/api/abilities/:id/versions/:version/lifecycle" }),
  relationRecord: Object.freeze({ action: "create", resource: "api:ability/relation-record", method: "POST", path: "/api/abilities/relations" }),
  mountRefresh: Object.freeze({ action: "update", resource: "api:ability/mount-refresh", method: "POST", path: "/api/abilities/mounts/:id/refresh" }),
  mountsRefresh: Object.freeze({ action: "update", resource: "api:ability/mounts-refresh", method: "POST", path: "/api/abilities/mounts/refresh" }),
  grantsSet: Object.freeze({ action: "update", resource: "api:ability/grants-set", method: "PUT", path: "/api/abilities/grants" }),
  executionOutcome: Object.freeze({ action: "update", resource: "api:ability/execution-outcome", method: "POST", path: "/api/abilities/executions/:id/outcome" }),
  validate: Object.freeze({ action: "call", resource: "api:ability/validate", method: "POST", path: "/api/abilities/validate" }),
  resolve: Object.freeze({ action: "call", resource: "api:ability/resolve", method: "POST", path: "/api/abilities/resolve" }),
});

function principalFor(user) {
  if (!user || typeof user !== "object" || !user.email) return null;
  return { kind: "user", id: String(user.email) };
}

/**
 * Decide whether `user` may invoke an ability write action.
 * Returns `{ ok: true }` or `{ ok: false, status, error, message, extra }`.
 */
export async function decideAbilityWrite({ req = null, user, descriptor, allowedGroups, rbac = null } = {}) {
  const desc = typeof descriptor === "string" ? ABILITY_WRITE_ACTIONS[descriptor] : descriptor;
  if (!desc || typeof desc.resource !== "string") {
    return { ok: false, status: 400, error: "ability_action_invalid", message: "Unknown ability write action" };
  }
  if (!user || !user.email) {
    return { ok: false, status: 401, error: "authentication_required", message: "Authentication is required for this ability operation" };
  }
  const groups = allowedGroups instanceof Set
    ? allowedGroups
    : new Set((Array.isArray(allowedGroups) ? allowedGroups : ["creators", "platform", "admin"]).map((g) => String(g).toLowerCase()));
  const inGroup = Array.isArray(user.groups) && user.groups.some((g) => groups.has(String(g).toLowerCase()));

  const rbacStore = rbac && typeof rbac === "object" ? (rbac.store ?? rbac) : null;
  const canLoadPolicies = rbacStore && typeof rbacStore.livePolicies === "function";
  if (canLoadPolicies) {
    try {
      const policies = await rbacStore.livePolicies();
      const principal = principalFor(user);
      const result = evaluate({
        principal,
        action: desc.action,
        resource: desc.resource,
        policies,
        defaultEffect: "allow",
        context: {
          args: req?.body && typeof req.body === "object" ? req.body : {},
          resource: { id: desc.resource, path: desc.path, method: desc.method },
          principal,
        },
      });
      if (result.verdict === "allow") return { ok: true, verdict: result.verdict, explicit: true };
      if (!result.decision) {
        return {
          ok: false,
          status: 403,
          error: "rbac_denied",
          message: result.reason || "permission denied",
          extra: {
            verdict: result.verdict,
            policyId: result.policyId ?? null,
            reason: result.reason ?? null,
            action: desc.action,
            resource: desc.resource,
          },
        };
      }
    } catch (err) {
      return {
        ok: false,
        status: 403,
        error: "rbac_error",
        message: `permission check failed: ${err?.message || String(err)}`,
      };
    }
  }
  if (!inGroup) {
    return {
      ok: false,
      status: 403,
      error: "forbidden",
      message: `This ability operation requires one of groups: ${[...groups].join(", ")}`,
    };
  }
  return { ok: true, verdict: "group-allow", explicit: false };
}
