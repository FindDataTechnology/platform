# Design

## Context

Production cell `1da519d4c1c0bf89`, 29 days, 14560 turns: 5484 failed (37.6%). The
classifier already writes `member_turn_events.error_kind`, and the cockpit
already had one outlet for `budget` (`budgetPressure`). The other 55% — timeout
and upstream — reached the owner as the bare string `timeout` / `other`.

Measured distribution over the same table:

| error_kind | turns | share |
|---|---|---|
| `budget` | 2475 | 45% |
| `timeout` | 1753 | 32% |
| `model_upstream` | 1019 | 19% |
| other kinds | 237 | 4% |

A second measurement motivated the fallback-gap field: `deepseek-v4.1-flash` is at
75.8% of its monthly budget while `glm-5.3-flash` sits at 2.65%, and only 2 of 206
posts declare `fallback_model`. Most budget failures had a healthy alternative the
system was never told about.

## Decisions

1. **Diagnosis is a pure function, not a service.** It takes a turn plus a context
   bundle (member declaration, budget rows) and returns verdict/evidence/action.
   No DB read, no write, no cache. This keeps it testable against replayed
   production rows and makes "no new state" literally true.

2. **Uncovered kinds stay uncovered.** Returning `{covered:false}` with the raw
   `errorKind` beats forcing an unknown failure into the nearest bucket. The
   grouping layer still counts it (`other`), so nothing disappears from the tally.

3. **One text-level fallback, narrowly scoped.** 17 rows in the sample carried
   `error_kind=other` with the message `Connection error.` — same remedy as a 503.
   A small regex folds those into `model_upstream`. It deliberately excludes
   `ETIMEDOUT` (that belongs to timeout) and matching is on the error text only;
   the persisted `error_kind` is untouched (that column is written elsewhere).

4. **Groups must sum to the total.** The read face returns four named counts whose
   sum equals the failed-turn count. A test asserts it; a future kind that falls
   through shows up as `other` rather than vanishing.

5. **Evidence is honest about absence.** A missing budget row or an unreadable
   member declaration yields `{unavailable: ...}`, never `0` / `false`.

## Risks

- Text-based folding can mis-bucket a future message that mentions "connection"
  for an unrelated reason. Mitigated by the narrow pattern set and by keeping the
  raw `error_kind` in the response.
- Verdict strings are authored, not derived; they could drift from what the
  execution layer actually does. Accepted: they name an action the owner takes in
  an existing UI, so drift surfaces as a wrong hint, not a wrong write.

## Open Questions

- Should the grouping window follow the owner's timezone rather than a fixed 24h?
  Deferred: the existing `budgetPressure` window is fixed, and consistency beats
  correctness here until someone asks.