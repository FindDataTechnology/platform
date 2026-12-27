// ── ADM proposal (adm-proposal/1): validate + constraint gate + apply ──────
//
// The option-scorer sidecar may only PROPOSE a selection; the deterministic
// rule kernel (capability-assembly.js) stays the default and the fallback.
// This module is pure (zero IO, zero cache) so both the host sidecar client
// and the decision-record writer can share one definition of "legal proposal":
//   · validateAdmProposal: shape check of the sidecar response;
//   · checkAdmProposalConstraints: required set (explicit + role + dependency
//     closure) ⊆ selected, every selected atom's dependency closure is selected,
//     every selected atom's permissions are granted, total cost ≤ budget and
//     non-required selections ≤ maxOptional. Any violation rejects the proposal;
//   · buildSnapshotFromAdmProposal: turn a constraint-clean proposal into a
//     verifiable capability-set/1 snapshot (only enforce mode may apply it).

import {
  CAPABILITY_SET_SCHEMA,
  DEFAULT_MAX_OPTIONAL,
  DEFAULT_TOKEN_BUDGET,
  atomCost,
  capabilitySetDigest,
  catalogDigestOf,
  normalizeCatalogAtoms,
  scoreCapabilityAtom,
} from "./capability-assembly.js";

export const ADM_PROPOSAL_SCHEMA = "adm-proposal/1";
export const ADM_PROPOSAL_REQUEST_SCHEMA = "adm-proposal-request/1";

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function resolveRefFactory(atoms) {
  const byId = new Map(atoms.map((a) => [a.id, a]));
  const local = new Map();
  for (const atom of atoms) {
    const rows = local.get(atom.localId) ?? [];
    rows.push(atom);
    local.set(atom.localId, rows);
  }
  return (ref) => {
    const key = String(ref ?? "").trim();
    if (!key) return null;
    if (byId.has(key)) return byId.get(key);
    const rows = local.get(key) ?? [];
    return rows.length === 1 ? rows[0] : null;
  };
}

/** Shape check of a sidecar proposal. Does not look at the catalog. */
export function validateAdmProposal(proposal) {
  const errors = [];
  if (!isPlainObject(proposal)) return { ok: false, errors: ["proposal must be an object"] };
  if (proposal.schema !== ADM_PROPOSAL_SCHEMA) {
    errors.push(`proposal.schema must be '${ADM_PROPOSAL_SCHEMA}'`);
  }
  if (!Array.isArray(proposal.selectedIds) || proposal.selectedIds.length === 0) {
    errors.push("proposal.selectedIds must be a non-empty array of atom ids");
  } else {
    const seen = new Set();
    proposal.selectedIds.forEach((id, i) => {
      if (typeof id !== "string" || !id.trim()) {
        errors.push(`proposal.selectedIds[${i}] must be a non-empty string`);
        return;
      }
      if (seen.has(id)) errors.push(`proposal.selectedIds[${i}] duplicates '${id}'`);
      seen.add(id);
    });
  }
  if (proposal.confidence !== undefined) {
    if (typeof proposal.confidence !== "number" || !Number.isFinite(proposal.confidence) || proposal.confidence < 0 || proposal.confidence > 1) {
      errors.push("proposal.confidence must be a number in [0, 1]");
    }
  }
  if (proposal.scores !== undefined) {
    if (!isPlainObject(proposal.scores)) {
      errors.push("proposal.scores must be an object of finite numbers");
    } else {
      for (const [id, score] of Object.entries(proposal.scores)) {
        if (typeof score !== "number" || !Number.isFinite(score)) errors.push(`proposal.scores['${id}'] must be a finite number`);
      }
    }
  }
  if (proposal.adapterId !== undefined && (typeof proposal.adapterId !== "string" || !proposal.adapterId.trim())) {
    errors.push("proposal.adapterId must be a non-empty string");
  }
  return { ok: errors.length === 0, errors };
}

function requiredClosureOf(atoms, { role, required }) {
  const resolveRef = resolveRefFactory(atoms);
  const byId = new Map(atoms.map((a) => [a.id, a]));
  const requiredIds = new Set();
  const whyById = new Map();
  const unknownRequired = [];
  const add = (atom, why) => {
    if (requiredIds.has(atom.id)) return false;
    requiredIds.add(atom.id);
    whyById.set(atom.id, why);
    return true;
  };
  for (const ref of Array.isArray(required) ? required : []) {
    const atom = resolveRef(ref);
    if (!atom) {
      unknownRequired.push(String(ref));
      continue;
    }
    add(atom, "required");
  }
  const roleName = typeof role === "string" && role.trim() ? role.trim() : null;
  if (roleName) {
    for (const atom of atoms) if (atom.roles.includes(roleName)) add(atom, "role");
  }
  const missingDeps = [];
  const queue = [...requiredIds];
  while (queue.length > 0) {
    const current = byId.get(queue.shift());
    for (const dep of current.requires) {
      const depAtom = resolveRef(dep);
      if (!depAtom) {
        missingDeps.push({ id: current.id, requires: dep });
        continue;
      }
      if (add(depAtom, "dependency")) queue.push(depAtom.id);
    }
  }
  return { requiredIds, whyById, unknownRequired, missingDeps };
}

function budgetOf(budget) {
  const raw = Number(budget?.maxTokens);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_TOKEN_BUDGET;
}

function optionalCapOf(maxOptional) {
  return Number.isInteger(maxOptional) && maxOptional >= 0 ? maxOptional : DEFAULT_MAX_OPTIONAL;
}

/**
 * Check a shape-valid proposal against the same hard constraints the rule
 * resolver enforces. Returns { ok, violations[] }; `ok=false` means the host
 * MUST reject the proposal and fall back to the rule snapshot.
 */
export function checkAdmProposalConstraints({
  proposal,
  catalog,
  goal,
  role = null,
  permissions = [],
  budget = {},
  required = [],
  maxOptional = undefined,
} = {}) {
  const shape = validateAdmProposal(proposal);
  if (!shape.ok) return { ok: false, violations: [{ code: "invalid_proposal", errors: shape.errors }] };
  const atoms = normalizeCatalogAtoms(catalog);
  const resolveRef = resolveRefFactory(atoms);
  const violations = [];
  const selectedAtoms = [];
  const selectedSet = new Set();
  for (const id of proposal.selectedIds) {
    const atom = resolveRef(id);
    if (!atom) {
      violations.push({ code: "unknown_capability", id });
      continue;
    }
    if (selectedSet.has(atom.id)) {
      violations.push({ code: "duplicate_selection", id: atom.id });
      continue;
    }
    selectedSet.add(atom.id);
    selectedAtoms.push(atom);
  }
  const closure = requiredClosureOf(atoms, { role, required });
  for (const ref of closure.unknownRequired) violations.push({ code: "unknown_required", id: ref });
  for (const dep of closure.missingDeps) violations.push({ code: "dependency_unresolved", ...dep });
  for (const id of closure.requiredIds) {
    if (!selectedSet.has(id)) violations.push({ code: "required_missing", id });
  }
  for (const atom of selectedAtoms) {
    for (const dep of atom.requires) {
      const depAtom = resolveRef(dep);
      if (!depAtom) violations.push({ code: "dependency_unresolved", id: atom.id, requires: dep });
      else if (!selectedSet.has(depAtom.id)) violations.push({ code: "dependency_missing", id: atom.id, requires: depAtom.id });
    }
  }
  const granted = new Set((Array.isArray(permissions) ? permissions : []).map(String));
  const grantAll = granted.has("*");
  for (const atom of selectedAtoms) {
    const missing = grantAll ? [] : atom.permissions.filter((p) => !granted.has(p));
    if (missing.length > 0) violations.push({ code: "permission_denied", id: atom.id, missing });
  }
  const maxTokens = budgetOf(budget);
  const usedTokens = selectedAtoms.reduce((sum, atom) => sum + atomCost(atom), 0);
  if (usedTokens > maxTokens) violations.push({ code: "budget_exceeded", usedTokens, maxTokens });
  const optionalCap = optionalCapOf(maxOptional);
  const optionalCount = selectedAtoms.filter((atom) => !closure.requiredIds.has(atom.id)).length;
  if (optionalCount > optionalCap) violations.push({ code: "max_optional_exceeded", count: optionalCount, maxOptional: optionalCap });
  return { ok: violations.length === 0, violations };
}

/**
 * Build a capability-set/1 snapshot from a constraint-clean proposal. The
 * caller MUST run checkAdmProposalConstraints first; only enforce mode applies
 * the result. The snapshot carries a normal capabilitySetDigest and passes
 * verifyCapabilitySetSnapshot.
 */
export function buildSnapshotFromAdmProposal({
  proposal,
  catalog,
  goal,
  role = null,
  permissions = [],
  budget = {},
  required = [],
  maxOptional = undefined,
  catalogDigest = null,
} = {}) {
  const atoms = normalizeCatalogAtoms(catalog);
  const resolveRef = resolveRefFactory(atoms);
  const closure = requiredClosureOf(atoms, { role, required });
  const selectedAtoms = [];
  const selectedSet = new Set();
  for (const id of Array.isArray(proposal?.selectedIds) ? proposal.selectedIds : []) {
    const atom = resolveRef(id);
    if (!atom || selectedSet.has(atom.id)) continue;
    selectedSet.add(atom.id);
    selectedAtoms.push(atom);
  }
  const maxTokens = budgetOf(budget);
  const usedTokens = selectedAtoms.reduce((sum, atom) => sum + atomCost(atom), 0);
  const granted = new Set((Array.isArray(permissions) ? permissions : []).map(String));
  const grantAll = granted.has("*");
  const roleName = typeof role === "string" && role.trim() ? role.trim() : null;
  const goalText = typeof goal === "string" ? goal.trim() : "";
  const selected = selectedAtoms.map((atom) => ({
    id: atom.id,
    pack: atom.pack,
    kind: atom.kind,
    ref: atom.ref,
    summary: atom.summary,
    cost: atomCost(atom),
    why: closure.whyById.get(atom.id) ?? "adm",
    score: scoreCapabilityAtom(goalText, atom),
    ...(atom.ledgerId ? { ledgerId: atom.ledgerId } : {}),
  }));
  const deferred = [];
  const excluded = [];
  for (const atom of atoms) {
    if (selectedSet.has(atom.id)) continue;
    const missing = grantAll ? [] : atom.permissions.filter((p) => !granted.has(p));
    if (missing.length > 0 && !closure.requiredIds.has(atom.id)) {
      excluded.push({ id: atom.id, kind: atom.kind, summary: atom.summary, reason: "permission", missing });
      continue;
    }
    deferred.push({
      id: atom.id,
      kind: atom.kind,
      summary: atom.summary,
      cost: atomCost(atom),
      reason: "no_match",
      origin: atom.origin,
    });
  }
  const snapshot = {
    schema: CAPABILITY_SET_SCHEMA,
    goal: goalText,
    role: roleName,
    selected,
    deferred,
    excluded,
    budget: { maxTokens, usedTokens, remainingTokens: maxTokens - usedTokens },
    catalogDigest: typeof catalogDigest === "string" && catalogDigest ? catalogDigest : catalogDigestOf(atoms),
  };
  snapshot.digest = capabilitySetDigest(snapshot);
  return snapshot;
}