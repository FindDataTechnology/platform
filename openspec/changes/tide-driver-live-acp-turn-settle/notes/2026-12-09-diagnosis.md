# 2026-12-09 diagnosis + fix evidence

## Premise CORRECTED
"doubao live turn never settles" was a MISREAD. Measured:
- raw AcpHarnessAdapter.turn + doubao → `OK42` end_turn ~7s
- AcpTaskRunner.runTask + doubao → `R42` end_turn ~11s
- dispatchOffered (default convergence+heartbeat, cwd=null) + doubao → `O42` ~6s
All settle. The "hang" was a slow multi-round real-impl run printed NOTHING (looked hung).

## Real defects fixed
1. dispatchTask had no per-turn ceiling → a truly-hung adapter awaited forever. Added `turnDeadlineMs` (TIDE_TURN_DEADLINE_MS, default 20min): timeout → settle reason `incomplete` + `turnOutcome:"turn_timeout"` (TERMINAL ok set is closed; turn_timeout rides as evidence). Timer NOT unref'd (an unref'd timer never fires while racing a never-settling promise → would re-hang).
2. tide-run-backlog printed nothing per-task → added `dispatching` + 20s `still running (Ns) — pending: <changes>` heartbeat.

## E2E proof (tide-turn-convergence, 2026-12-09)
```
dispatching 1 change(s) at ...12:46:14
still running (20s) — pending: tide-turn-convergence
... (every 20s to 160s) ...
results:
✗ tide-turn-convergence: ready
1/1 not done
```
Visible progress throughout; terminated at 160s (status=ready = not delivered, convergence judged not-done — correct, not a hang). turn-deadline (180s cap) did not fire = the turn itself bounded normally.
