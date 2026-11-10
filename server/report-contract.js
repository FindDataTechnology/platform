// Report contract (enforce-report-contract D2).
//
// The fleet's own template says it in words: 34 of 35 posts carry
// 「收尾必 report_status」. Production ran 516 turns in 24h and filed 129
// reports (0.25/turn) — three quarters of the rounds that DID run delivered
// nothing, and settlement never noticed: `ok` meant "the loop ended", not "the
// post did its job".
//
// The contract must be read ONCE (at persona load / first sight of the preset),
// not regexed out of prose on every turn: prose changes, the verdict would
// drift, and matching a 4KB persona string per turn is pure cost. This module
// is the pure part — the caller memoizes per preset id.
export const REPORT_CONTRACT_RE = /必\s*report_status|收尾必|必须.{0,8}report_status/;

// Does this persona text require a report every round?
// true  → the post owes a report_status call on every successful round
// false → it does not (e.g. a content post that only runs when delegated)
export function declaresReportContract(personaText) {
  if (!personaText || typeof personaText !== "string") return false;
  return REPORT_CONTRACT_RE.test(personaText);
}

// The three-state judgement (design D3), kept as one testable predicate:
//   • only a SUCCESSFUL round can break a delivery contract (a failed or
//     interrupted round never got the chance);
//   • only a post that DECLARED the contract can break it;
//   • `reported` must be false — a completed report_status counts, a rejected
//     one does not (the downstream never received it).
export function isMissingReport({ status = null, reportContract = null, reported = false } = {}) {
  if (status !== "ok") return false;
  if (reportContract !== "required") return false;
  return reported !== true;
}

// Resolving the contract for a preset (design D2): read the persona ONCE per
// preset, then answer from memory. A persona's text changes only when its pack
// is upgraded, and the cache is keyed by preset id — the same key the runtime
// re-parks under after a pack change, so a stale entry cannot outlive the
// composition it describes by much. Unresolvable persona → null (no contract),
// which is the honest default: an unknown post is never accused of skipping a
// duty it may not have declared.
const contractCache = new Map();

export async function reportContractFor(presetId, resolver) {
  if (!presetId) return null;
  if (contractCache.has(presetId)) return contractCache.get(presetId);
  let verdict = null;
  try {
    const persona = await resolver(presetId);
    const text = persona?.agent?.persona ?? persona?.row?.persona ?? null;
    verdict = declaresReportContract(text) ? "required" : null;
  } catch {
    verdict = null; // degrade open: an unreadable persona is not a violation
  }
  contractCache.set(presetId, verdict);
  return verdict;
}

export function clearReportContractCache() {
  contractCache.clear();
}
