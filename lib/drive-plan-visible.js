// ── Drive plan visibility (add-drive-plan-visible-deferred, task 1.1) ───────
//
// Two read-face defects, two pure fns (no IO, no clock — capacity and `now`
// are explicit inputs so main() owns the environment and planRound stays pure):
//
//   keptCount        — the capacity arithmetic `computeDeferred` slices with:
//                      floor(min(limit, free)), floored at 0. main() keeps its
//                      own rescue-aware expression (rescues plan OUTSIDE the
//                      ceiling; operator band-0 occupies ordinary slots inside
//                      it before rework/others), so the two must stay numerically aligned; the
//                      floor is what makes them agree (slice() truncates too).
//                      Do not add a third derivation of the capacity here.
//   computeDeferred  — candidates `filtered` sorted for dispatch minus the ones
//                      `planned` keeps. Before this, `filtered.slice(...)`
//                      silently dropped them and the read face rendered "有活
//                      干、没槽" as "无事可做" (measured 2026-12-13: free=0,
//                      planned=0 while 35 ledger-visible changes had work).
//   ciOnlySkipReason — the ONE formatter for the "waiting on CI" reason. Without
//                      it, ci-only cards were filtered out of c.cards in
//                      main() and planRound could only fall back to
//                      "no non-merge work pending (steward/CI owns the rest)",
//                      which cannot be told apart from "only a merge is left".
//
// Contract note: the prefix `ci-only pending (` is frozen HERE. A later aging
// change (`add-ci-only-aging`) may only append a stale marker on top of this
// reason and must not reword the prefix, so CI_ONLY_PREFIX stays the single
// source. No in-tree consumer imports it yet: the exported constant IS the
// contract, not a call site.

export const DEFERRED_REASONS = Object.freeze({
  NO_FREE_SLOT: "no free slot",
  ROUND_LIMIT: "round limit",
});

export const CI_ONLY_PREFIX = "ci-only pending (";

function finiteOrZero(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * How many candidates fill this round's capacity: min(limit, free), floored at 0.
 * Non-finite free/limit are treated as 0 — fail-closed: an unreadable capacity
 * defers everything (the read face would rather over-report waiting work than
 * pretend candidates do not exist).
 *
 * This is the TOTAL ceiling, rescues included. `main()` (scripts/tide-drive.mjs)
 * subtracts `rescues.length` only from the *ordinary* tail because plan-gap
 * rescues are planned outside the ceiling; `deferredOfRound` re-expresses the
 * same budget as rescues-first order + this total ceiling. Do NOT subtract
 * rescues here: the rescue subtraction already happened on the caller side, and
 * subtracting twice would make `deferred` and `planned` account for different
 * candidate counts (N planned + deferred ≠ N filtered).
 */
export function keptCount({ free, limit } = {}) {
  // A COUNT, not a capacity: slice() truncates toward zero
  // (ToIntegerOrInfinity), so a fractional ceiling (free=2.5) keeps 2 rows —
  // reporting 2.5 would leave the number the read face prints disagreeing with
  // the rows the planner actually keeps. floor here keeps `kept` and the slice
  // identical by construction.
  return Math.max(0, Math.floor(Math.min(finiteOrZero(limit), finiteOrZero(free))));
}

/**
 * Map the capacity tail of `filtered` to the `deferred` rows.
 *
 * `filtered` is already in dispatch order (MODE_RANK → priority → pending →
 * changeId); we keep its order and never re-sort, so `deferred` reads the same
 * way `planned` would have.
 *
 * reason is binary and precedence-fixed: when there are more candidates than
 * free slots the limit is capacity (`no free slot`), even if `--limit` is also
 * tighter; `round limit` only describes a round truncated while slots were
 * still available.
 */
export function computeDeferred({ filtered, free, limit } = {}) {
  const list = Array.isArray(filtered) ? filtered : [];
  const slotBudget = finiteOrZero(free);
  const kept = keptCount({ free: slotBudget, limit });
  const reason = list.length > slotBudget ? DEFERRED_REASONS.NO_FREE_SLOT : DEFERRED_REASONS.ROUND_LIMIT;
  // Ledger-derived candidates can be null or missing a field; normalize here so
  // the JSON read face always carries all three string keys (JSON.stringify
  // would silently drop an undefined field).
  return list.slice(kept).map((c) => ({
    changeId: c?.changeId ?? "", mode: c?.mode ?? "", reason,
  }));
}

/**
 * Format the ci-only skip reason, or null when there is no ci-only card (the
 * caller then falls back to the merge placeholder reason).
 *
 *   {count: 2, oldestGateAt: now-8.3h} → "ci-only pending (2 card(s), oldest 8.3h)"
 *   {count: 3}                         → "ci-only pending (3 card(s))"
 *
 * The degraded form is the CURRENT shape of this repo: `latestGateOf`
 * (scripts/tide-drive.mjs) returns only `{verdict, missing}`, no `at`, so
 * `oldestGateAt` is undefined until add-ci-only-aging reads task_events.at.
 * It is a first-class form, not a bug path: no `oldest`, no `undefined`/`NaN`.
 * Hours are only printed when both timestamps are real and ordered; clock skew
 * (future gate) degrades instead of printing a negative age.
 */
export function ciOnlySkipReason(ciOnly, now) {
  const rawCount = Number(ciOnly?.count);
  const count = Number.isFinite(rawCount) ? Math.trunc(rawCount) : 0;
  if (count <= 0) return null;
  const oldest = Number(ciOnly?.oldestGateAt);
  const at = Number(now);
  if (Number.isFinite(oldest) && oldest > 0 && Number.isFinite(at) && at >= oldest) {
    const hours = (at - oldest) / 3_600_000;
    return `${CI_ONLY_PREFIX}${count} card(s), oldest ${hours.toFixed(1)}h)`;
  }
  return `${CI_ONLY_PREFIX}${count} card(s))`;
}
