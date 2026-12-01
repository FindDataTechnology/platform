// Environment placement — capability three-state + pool capacity + migration target
// (openspec: virtualized-agent-environments, tasks 3.1/3.2; modifies
//  host-capability-placement).
//
// The existing placement spec already mandates a capability three-state where
// "unknown ≠ eligible". This module adds the two things this change needs on top:
//   • pool capacity — an `eligible` host with no room is NOT a valid target, and
//     its refusal must be distinguishable from a capability mismatch;
//   • a migration target — when the current host can no longer serve, name where
//     to move to instead of only declaring the current host ineligible.
//
// Pure: it takes declared facts and returns a decision. No probing, no IO.

import { normalizeDims, POOL_DIMS } from "./environment-pool.js";

const MISSING = "absent";
const UNKNOWN = "unknown";
const PRESENT = "present";

// A capability entry may be a boolean (present/absent) or one of the three
// strings. Anything unrecognized is UNKNOWN, never PRESENT.
function capState(entry) {
  if (entry === true || entry === PRESENT) return PRESENT;
  if (entry === false || entry === MISSING) return MISSING;
  return UNKNOWN;
}

// Required capabilities with no declaration are UNKNOWN for that candidate.
function capabilityVerdict(required = [], capabilities = {}, now, probedAt, staleMs) {
  if (staleMs > 0 && Number.isFinite(probedAt) && now - probedAt > staleMs) {
    return { verdict: UNKNOWN, missing: [], reason: "stale_probe" };
  }
  const missing = [];
  let unknown = false;
  for (const cap of required) {
    const s = capState(capabilities[cap]);
    if (s === MISSING) missing.push(cap);
    else if (s === UNKNOWN) unknown = true;
  }
  if (missing.length) return { verdict: "ineligible", missing, reason: "capability_missing" };
  if (unknown) return { verdict: UNKNOWN, missing: [], reason: "capability_unknown" };
  return { verdict: "eligible", missing: [], reason: "ok" };
}

// Capacity shortage per dimension (used + required > capacity). Only dimensions
// with a positive declared capacity are bounded; undeclared capacity is unbounded.
function capacityShortfall(requiredDims = {}, capacity = {}, used = {}) {
  const req = normalizeDims(requiredDims);
  const cap = normalizeDims(capacity);
  const use = normalizeDims(used);
  const short = [];
  for (const d of POOL_DIMS) {
    if (cap[d] > 0 && use[d] + req[d] > cap[d]) {
      short.push({ dim: d, need: use[d] + req[d], cap: cap[d] });
    }
  }
  return short;
}

/**
 * Decide where an environment should run.
 *
 * @param {object} args
 * @param {{capabilities:string[], dims?:object}} args.required
 * @param {Array<{hostId:string, capabilities?:object, probedAt?:number, capacity?:object, used?:object, load?:number}>} args.candidates
 * @param {string|null} [args.currentHostId]
 * @param {number} [args.now]
 * @param {number} [args.staleMs] 0/undefined = no staleness limit
 * @returns {{chosen:string|null, currentOk:boolean, migrationTarget:string|null, verdict:string, reasons:Array}}
 */
export function placeEnvironment({ required = {}, candidates = [], currentHostId = null, now = Date.now(), staleMs = 0 } = {}) {
  const reqCaps = (required.capabilities ?? []).map((c) => String(c));
  const reqDims = required.dims ?? {};

  const reasons = [];
  const eligible = [];

  for (const c of candidates) {
    const cv = capabilityVerdict(reqCaps, c.capabilities ?? {}, now, c.probedAt, staleMs);
    if (cv.verdict !== "eligible") {
      reasons.push({ hostId: c.hostId, verdict: cv.verdict, reason: cv.reason, missing: cv.missing });
      continue;
    }
    const short = capacityShortfall(reqDims, c.capacity ?? {}, c.used ?? {});
    if (short.length) {
      // Capable but no room — a capacity refusal distinct from capability mismatch.
      reasons.push({ hostId: c.hostId, verdict: "ineligible", reason: "capacity_short", short });
      continue;
    }
    reasons.push({ hostId: c.hostId, verdict: "eligible", reason: "ok" });
    eligible.push(c);
  }

  const currentReason = reasons.find((r) => r.hostId === currentHostId);
  const currentOk = Boolean(currentReason && currentReason.verdict === "eligible");

  if (eligible.length === 0) {
    const verdict = reasons.some((r) => r.verdict === "unknown") ? "unknown" : "ineligible";
    return { chosen: null, currentOk: false, migrationTarget: null, verdict, reasons };
  }

  // Prefer stickiness to the current host (no needless move), then lowest load,
  // then stable id. This is the "explainable preference" the spec asks for.
  const ranked = [...eligible].sort((a, b) => {
    if (a.hostId === currentHostId && b.hostId !== currentHostId) return -1;
    if (b.hostId === currentHostId && a.hostId !== currentHostId) return 1;
    const la = Number.isFinite(a.load) ? a.load : Infinity;
    const lb = Number.isFinite(b.load) ? b.load : Infinity;
    if (la !== lb) return la - lb;
    return String(a.hostId).localeCompare(String(b.hostId));
  });
  const chosen = ranked[0].hostId;

  const migrationTarget = currentHostId && !currentOk ? chosen : null;
  return {
    chosen,
    currentOk,
    migrationTarget,
    verdict: "eligible",
    reasons,
  };
}
