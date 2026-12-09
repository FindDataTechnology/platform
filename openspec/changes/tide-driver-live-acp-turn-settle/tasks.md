# Tasks

## 0. Diagnosis CORRECTION (the original premise was wrong — 2026-12-09)
The original premise ("doubao live turn never settles") is **refuted by measurement**:
- raw `AcpHarnessAdapter.turn` + doubao → `OK42`, stopReason=end_turn, ~7s.
- `AcpTaskRunner.runTask` + doubao → `R42`, ~11s.
- `dispatchOffered` (default convergence + heartbeat, cwd=null) + doubao → `O42`, ~6s.
All three settle. The earlier "hang" was a MISREAD: a real implementation turn runs the
full task + up to `convergenceRounds` (default 3) re-prompts, and `tide-run-backlog`
printed NOTHING per task — so a normal slow multi-round run *looked* hung. The real
defects are below, not a non-settling adapter.

## 1. Bound every turn (so "slow" ≠ "infinite")
- [x] 1.1 `dispatchTask` in server/tide-dispatch.js: wrap each `runner.runTask` (the `body()` inside the convergence loop) in a per-turn timeout (e.g. `turnDeadlineMs`, default from a sane cap like 15min/round). On timeout → abort the turn, record it as a `timeout` failure for that round, do NOT leave the process awaiting forever. Reuse the existing `withSlot` cancellation posture or an AbortController the adapter honors.
- [x] 1.2 A timed-out turn across all convergence rounds → the task settles `blocked` with reason `turn_timeout` (not `done`, not a silent hang).
- [x] 1.3 Negative proof: a runner whose `runTask` never resolves → dispatchTask returns `blocked/turn_timeout` within the deadline (test with a fake runner + a 200ms deadline), never hangs.

## 2. Progress visibility (so a slow run is legible)
- [x] 2.1 `scripts/tide-run-backlog.mjs`: print per-task lifecycle — dispatch start, each convergence round, gate verdict, settle — with elapsed seconds, so a multi-minute real run shows it is ALIVE, not hung.
- [x] 2.2 On a stalled turn (no output within `turnDeadlineMs`), print a `still running (<task> r<N>, <secs>s)` heartbeat line, not silence.

## 3. Prove
- [x] 3.1 Run `tide-run-backlog` on ONE real small change end-to-end with a child task that is small enough to finish in a couple rounds; show the per-task progress lines and a terminal settle (done or named blocked). Evidence to notes.
- [x] 3.2 openspec validate --strict green; archive after 3.1.
- [x] 3.3 (already-true, recorded): doubao settles at adapter/runner/dispatchOffered — cite the three probe outputs in notes so this change does not re-open a non-bug.
