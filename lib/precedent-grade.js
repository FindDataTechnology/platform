// ── Precedent grading (widen-deputy-to-personal-domains 2.2-2.4) ────────────
//
// A precedent is only worth what its provenance is worth. The discipline this
// module encodes:
//
//   owner-authored  — the owner wrote it themselves (typed reply, no agent draft)
//   owner-approved  — the owner sent the agent's draft VERBATIM
//   deputy-ruled    — the agent decided; never citable as precedent
//
// Why `deputy-ruled` is not citable: a draft the owner sends unmodified reads,
// to everyone downstream, as the owner's own words. Feeding those back as
// precedent makes the agent progressively agree with itself while the record
// looks like the owner's judgement.
//
// Why an EDITED draft is graded `deputy-ruled` rather than `owner-authored`:
// we can record "the parameters were changed" but not how much. A one-character
// fix and a full rewrite are indistinguishable, so the honest grade is the
// conservative one. This is the same direction as the migration backfill.
//
// Leaf module: imports nothing.

export const GRADES = Object.freeze({
  OWNER_AUTHORED: "owner-authored",
  OWNER_APPROVED: "owner-approved",
  DEPUTY_RULED: "deputy-ruled",
});

const CITABLE = new Set([GRADES.OWNER_AUTHORED, GRADES.OWNER_APPROVED]);

export function isCitableGrade(grade) {
  return CITABLE.has(grade);
}

export function citableGrades() {
  return [...CITABLE];
}

/**
 * Classify by the path that produced the record — never by what the agent says
 * it is.
 *
 *   { resolvedBy: 'deputy' }                                  → deputy-ruled
 *   { resolvedBy: 'owner', sourceKind: 'owner-direct' }       → owner-authored
 *   { resolvedBy: 'owner', sourceKind: 'agent-draft', amended: false }
 *                                                             → owner-approved
 *   { resolvedBy: 'owner', sourceKind: 'agent-draft', amended: true }
 *                                                             → deputy-ruled
 *   anything else / unknown                                   → deputy-ruled
 */
export function classifyProvenance(input) {
  // `= {}` would not cover an explicit null, and a null record is exactly the
  // case that must land on the conservative side instead of throwing.
  const { resolvedBy, sourceKind, amended } = input ?? {};
  if (resolvedBy === "deputy") return GRADES.DEPUTY_RULED;
  if (resolvedBy !== "owner") return GRADES.DEPUTY_RULED;
  if (sourceKind === "owner-direct") return GRADES.OWNER_AUTHORED;
  if (sourceKind === "agent-draft" && amended === false) return GRADES.OWNER_APPROVED;
  return GRADES.DEPUTY_RULED;
}

/**
 * Behavioural consistency: how often the agent's recommendation matched what
 * the owner actually decided.
 *
 * Sample = items the owner resolved AND that carried a recommendation; the
 * agent's own self-rulings are excluded on purpose — using them to prove the
 * agent reliable would be circular.
 *
 * A rejection counts as disagreement: the agent recommended something, the
 * owner did not take it. That is the conservative reading and it is the one
 * that feels right to an owner looking at the number.
 */
export function consistency(rows = []) {
  let samples = 0;
  let agrees = 0;
  for (const row of rows) {
    if (!row || row.resolvedBy !== "owner") continue;
    if (typeof row.recommendation !== "string" || row.recommendation === "") continue;
    if (row.state !== "approved" && row.state !== "rejected") continue;
    samples += 1;
    const choice = row.resolution?.choice ?? null;
    if (row.state === "approved" && choice === row.recommendation) agrees += 1;
  }
  return {
    samples,
    agrees,
    rate: samples === 0 ? null : agrees / samples,
  };
}

/**
 * The promotion gate: a domain may only move from `draft` to `act-notify` when
 * there is enough evidence. Returns { ok, reason, rate, samples }.
 *
 * Absent evidence is never permission — samples below the minimum refuse even
 * when the rate would be perfect.
 */
export function canPromoteToAuto(stats, { minRate = 0.8, minSamples = 20 } = {}) {
  if (!stats || !Number.isFinite(stats.samples) || stats.samples < minSamples) {
    return { ok: false, reason: "insufficient_samples", rate: stats?.rate ?? null, samples: stats?.samples ?? 0 };
  }
  if (!Number.isFinite(stats.rate) || stats.rate < minRate) {
    return { ok: false, reason: "rate_below_threshold", rate: stats.rate, samples: stats.samples };
  }
  return { ok: true, reason: null, rate: stats.rate, samples: stats.samples };
}
