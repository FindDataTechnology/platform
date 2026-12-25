// ── Capability permissions → agent RBAC decision point (host bridge) ─────────
//
// capability-set/1 atoms declare `permissions: ["<domain>.<action>", ...]`.
// This bridge answers them through the ONE decision point (lib/rbac-decision.js)
// instead of a hand-kept allowlist: action "call", resource
// "capability:<permission>", defaultEffect "deny". Only verdict === "allow"
// grants. No DB, no env, no memoization — policies are passed in on every call,
// so revoking a policy takes effect on the very next call
// (us-rbac-live-revocation-audit).

import { PRINCIPAL_KINDS, decisionRecord, evaluate, validatePolicy } from "./rbac-decision.js";

export const CAPABILITY_PERMISSION_RESOURCE_PREFIX = "capability:";
export const CAPABILITY_PERMISSION_ACTION = "call";

function rbacError(code, message, details) {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}

/** The RBAC resource an atom permission name is decided on: `capability:<name>`. */
export function capabilityPermissionResource(permission) {
  return `${CAPABILITY_PERMISSION_RESOURCE_PREFIX}${permission}`;
}

/** Every permission name any atom in the catalog declares (sorted, unique). */
export function permissionsFromCatalog(atoms) {
  const out = new Set();
  for (const atom of Array.isArray(atoms) ? atoms : []) {
    for (const raw of Array.isArray(atom?.permissions) ? atom.permissions : []) {
      const name = typeof raw === "string" ? raw.trim() : "";
      if (name) out.add(name);
    }
  }
  return [...out].sort();
}

/**
 * Parse a principal spec: `"<kind>:<id>"` (CLI flag form) or `{kind, id}`.
 * Fails closed: unknown kind / missing id is a USAGE error, never a guess.
 */
export function parsePrincipalSpec(raw) {
  let kind = "";
  let id = "";
  if (typeof raw === "string") {
    const text = raw.trim();
    const idx = text.indexOf(":");
    if (idx <= 0 || idx === text.length - 1) {
      throw rbacError("USAGE", `principal must be <kind>:<id> (got '${raw}')`);
    }
    kind = text.slice(0, idx).trim();
    id = text.slice(idx + 1).trim();
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    kind = String(raw.kind ?? "").trim();
    id = String(raw.id ?? "").trim();
  } else {
    throw rbacError("USAGE", "principal must be <kind>:<id> or {kind, id}");
  }
  if (!PRINCIPAL_KINDS.includes(kind)) {
    throw rbacError("USAGE", `principal kind must be one of ${PRINCIPAL_KINDS.join("/")} (got '${kind}')`);
  }
  if (!id) throw rbacError("USAGE", "principal id is required");
  return { kind, id };
}

/**
 * Normalize a policies document: either an array of policies or `{policies: [...]}`.
 * Every policy is validated with the decision point's own validatePolicy; any
 * invalid entry fails the whole document closed (no silent skip).
 */
export function normalizeRbacPolicies(input) {
  const list = Array.isArray(input)
    ? input
    : input && typeof input === "object" && Array.isArray(input.policies)
      ? input.policies
      : null;
  if (!list) return { ok: false, errors: ["rbac policies must be an array or {policies: [...]}"], policies: [] };
  const errors = [];
  const policies = [];
  list.forEach((policy, i) => {
    const verdict = validatePolicy(policy);
    if (!verdict.ok) {
      for (const message of verdict.errors) errors.push(`policies[${i}]: ${message}`);
      return;
    }
    policies.push(policy);
  });
  if (errors.length > 0) return { ok: false, errors, policies: [] };
  return { ok: true, errors: [], policies };
}

/**
 * Decide each permission name through lib/rbac-decision.js evaluate().
 * Returns `{granted: [...], decisions: [{permission, verdict, decision, reason, policyId, mode}]}`.
 * verdict === "allow" is the only grant; default (no policy / deny) is a denial.
 */
export function rbacPermissionDecisions({ principal, policies, permissions } = {}) {
  const who = parsePrincipalSpec(principal);
  const list = Array.isArray(policies) ? policies : [];
  const names = [...new Set((Array.isArray(permissions) ? permissions : []).map((p) => (typeof p === "string" ? p.trim() : "")).filter(Boolean))].sort();
  const decisions = [];
  const granted = [];
  for (const permission of names) {
    const result = evaluate({
      principal: who,
      action: CAPABILITY_PERMISSION_ACTION,
      resource: capabilityPermissionResource(permission),
      policies: list,
      defaultEffect: "deny",
    });
    const record = decisionRecord(result, { channel: "capability-assembly" });
    decisions.push({
      permission,
      verdict: record.verdict,
      decision: record.decision,
      reason: record.reason,
      policyId: record.policyId,
      mode: record.mode,
    });
    if (record.verdict === "allow") granted.push(permission);
  }
  return { granted, decisions };
}