# Tasks

## 1. Diagnosis core (fleet-failure-diagnosis 1.x / 2.x)

- [x] 1.1 `lib/failure-diagnosis.js`: `diagnoseFailure` for budget / timeout / model_upstream, each with verdict + evidence + one action; uncovered kinds return `{covered:false}` with the raw kind
- [x] 1.2 Timeout splits into soft-stop (budget time cap) vs real timeout — different actions
- [x] 1.3 Evidence honesty: missing budget row / member declaration → `{unavailable}`, never 0
- [x] 1.4 Tests: 11 cases incl. unknown kind, non-failed turn, soft-stop vs timeout, unavailable evidence

## 2. Grouping and fallback gap (3.x)

- [x] 2.1 `groupFailures`: four named counts whose sum equals the failed total; null when nothing failed
- [x] 2.2 `effectiveKind`: text-level fold for unclassified `Connection error.` rows (17 in the production sample); ETIMEDOUT deliberately excluded
- [x] 2.3 `fallbackGap`: budget-failed members without a declared fallback
- [x] 2.4 Test: four groups sum to total over a mixed sample

## 3. Read faces

- [x] 3.1 Cockpit health carries `failureGroups` (+ `fallbackGap`), derived from the existing turn read face — no new query shape
- [x] 3.2 `/turns` attaches `diagnosis` per turn, with budget evidence from `ctx.modelBudget.report()`
- [x] 3.2b The **per-post** `/members/:mid/turns` route carries the same diagnosis — the inspector drawer reads that one, and a first landing that only touched the fleet route left the UI showing the raw `errorKind` (caught in the production walkthrough). A source-level test now pins both routes.
- [x] 3.3 Unreadable budget report degrades to `budgets: null` (diagnosis then reports 「未取得」)

## 4. UI

- [x] 4.1 Health area: failure-group chips + fallback-gap line, absent when no failures
- [x] 4.2 Inspector turn row: readable cause + action replaces the raw errorKind
- [x] 4.3 Five locales

## 5. Acceptance — real production data

- [x] 5.1 Replayed 128 real failed turns from cell `1da519d4c1c0bf89`: groups sum == total; 121/128 carry a diagnosis (94.5%, up from 79.7% before the upstream fold)
- [x] 5.2 Negative case: a passing turn yields no diagnosis
- [x] 5.3 Rolled to production (`sha-88aa574`); verified in the live cockpit via real account

## Follow-ups (not this change)

- Adding `fallback_model` to the 201 posts that lack one is a **configuration**
  change to production fleets, deliberately out of scope here.
