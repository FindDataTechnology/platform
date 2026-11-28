# Tasks

## 1. Enable on the deployed cell (env, reversible)

- [ ] 1.1 Set `TURN_DISPATCH=concurrent` + `DSH_MATRIX_CLOSE_INTERLEAVE=1` on the `platform` deployment (env / ConfigMap). Confirm the startup log shows policy `concurrent` (no downgrade warning `requires ... ⑨b`).

## 2. Probe concurrent turns on a real cell

- [ ] 2.1 Two sessions prompt at the same time (two ego tabs / two WS prompts): both SHALL run concurrently (no `queued` event) and both SHALL close with their own answers — no turn lost, no cross-session bleed.
- [ ] 2.2 Restart-during-concurrency: while both turns stream, trigger a config restart (e.g., a credential-value change). Both turns SHALL finish; the restart SHALL run after they close (deferred via `runtimeBusy`), never mid-turn.

## 3. Persist or revert

- [ ] 3.1 Green: write `TURN_DISPATCH=concurrent` + `DSH_MATRIX_CLOSE_INTERLEAVE=1` into `fd-infra-deploy/all-services/prod/platform.yaml`, push (ArgoCD keeps it; without it selfHeal reverts the env).
- [ ] 3.2 Any turn loss / cross-bleed / mid-turn kill: `TURN_DISPATCH=queue` and record the negative — the queue policy stays the default.

## 4. Verification

- [ ] 4.1 `openspec validate concurrent-web-dispatch --strict` passes.
- [ ] 4.2 After roll: a second simultaneous prompt no longer emits `queued`; the dispatcher log names the concurrent policy.

## Workflow follow-up

- Archive after the flip is green and persisted. Rollback is a one-line env change (`TURN_DISPATCH=queue`).
- If green, note that the follow-up dsh work (⑨b being upstream-solved) also lifts the pod adapter's "single in-flight per pod" discipline — that is a separate change.
