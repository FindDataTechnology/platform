# Design

## Context

See proposal — Why. `server/turn-dispatch.js` already implements `queue`/`concurrent`/`legacy`;
`resolvePolicy` refuses `concurrent` unless `DSH_MATRIX_CLOSE_INTERLEAVE=1`. Contract ⑨b passes
on `0.2.2-rc.5` (candidate-measurement + local 20-contract run). Per-turn state is already
per-session (`turnStateBySession`); `ctx.isStreaming` is a derived "any session streaming" getter.

## Goals / Non-Goals

**Goals:** allow >1 concurrent web turn in one cell's shared child, gated on the ⑨b-passing matrix,
with a clean rollback. **Non-goals:** worker-pool concurrency (separate processes, already
parallel); changing the "busy"/restart-defer semantics; WS vocabulary.

## Decisions

### D1 — Flip two env vars; no code change

`TURN_DISPATCH=concurrent` + `DSH_MATRIX_CLOSE_INTERLEAVE=1`. The flag is a truthful capability
statement now (the pinned matrix passes ⑨b). `follow-dsh-0-2-2` deferred this flip because it
wanted its own evidence; this change is that evidence + flip. Rollback: `TURN_DISPATCH=queue`
(one env edit, no image change).

### D2 — Keep `runtimeBusy`-based restart deferral as the safety net

A config restart (credential value change, non-live skill/workspace change) defers while
`runtimeBusy()` — which is "any session's turn open". Under concurrent that means a restart waits
for ALL open turns to close before respawning, so concurrent turns are never killed mid-flight by
a restart. This is the precise reason the flip is safe: the existing deferral was built to be
correct under "any open turn", not "exactly one".

### D3 — Probe before persisting; canary via env, not a global default bump

Enable on the deployed pod by env, drive two simultaneous prompts + a restart-during-concurrency
probe, and only then keep it in the manifest. Because there are no real users, the canary can be
the live deployment, but the revert is a one-line env change.

## Risks / Trade-offs

- **[Real-load concurrency stress]** ⑨b is synthetic. → Probe with two real sessions; watch memory
  and that both turns' streams interleave without corruption; rollback on any loss.
- **[Stricter "any open turn" guards]** With two tabs, a model/preset switch on one is blocked
  while the other streams. Acceptable UX trade; not a correctness issue.
- **[Restart starvation]** A long-running concurrent turn keeps `runtimeBusy` true, deferring a
  pending restart until it closes (existing `maxDeferredMs` cap bounds it). Already the behavior
  under queue; unchanged.

## Migration Plan

1. Set `TURN_DISPATCH=concurrent` + `DSH_MATRIX_CLOSE_INTERLEAVE=1` on the deployment (env).
2. Probe: two sessions prompt simultaneously → both run and close; logs show no `queued`.
3. Restart-during-concurrency: trigger a credential restart while both stream → both finish, then
   the restart runs.
4. Keep in the manifest on green; revert to `queue` on any turn loss.
