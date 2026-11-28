# Proposal

## Why

The web-lane dispatcher enforces "one open turn in the shared dsh child at a time": a prompt
arrives while the runtime is busy → it is **queued**, never dispatched alongside the open turn.
That invariant was built on dsh `0.2.0-rc.2`'s structural limit — contract ⑨: a session's turn
cannot close while another session's request is parked. The code already ships a `concurrent`
policy, but it is **gated** so it cannot be turned on until the dsh matrix passes contract **⑨b**
(close-under-concurrency): `resolvePolicy` downgrades `TURN_DISPATCH=concurrent` to `queue` unless
`DSH_MATRIX_CLOSE_INTERLEAVE=1`.

**On `0.2.2-rc.5`, ⑨b PASSES** (`follow-dsh-0-2-2` candidate-measurement; verified locally in the
20-contract run). The blocker is gone, but `follow-dsh-0-2-2` deliberately did **not** flip the
policy — that needs its own evidence chain and rollback (it said so explicitly). So today the
queue invariant is stricter than the runtime requires: two sessions' prompts serialize even though
the process can close two turns concurrently.

## What Changes

- **Make the `concurrent` policy a legal, evidenced deployment choice.** Set
  `TURN_DISPATCH=concurrent` + `DSH_MATRIX_CLOSE_INTERLEAVE=1` (the flag is now truthful: the
  pinned `0.2.2-rc.5` matrix passes ⑨b). The dispatcher still routes every web prompt through the
  one arbiter; it simply no longer queues behind an unrelated session's open turn.
- **Fix the spec/implementation drift**: `turn-dispatch` currently asserts "never dispatched
  concurrently" unconditionally, but the code has a policy-scoped concurrent mode. The spec changes
  to state the invariant is **policy-scoped** (`queue` → one open turn; `concurrent` on a
  ⑨b-passing matrix → multiple may be open).
- **Evidence + rollback**: a real-cell probe (two sessions prompt simultaneously in one child;
  both run and close; a config restart during concurrent turns defers, never kills them) before the
  flip is kept; rollback = `TURN_DISPATCH=queue`.

**Non-goals (explicit):** not changing worker-pool concurrency (separate processes, already
parallel); not changing the "busy" definition (restarts still defer on `runtimeBusy` = any open
turn, so a concurrent cell never kills live turns on a restart); not touching the WS event
vocabulary.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `turn-dispatch`: the "one open turn / never dispatched concurrently" invariant becomes
  **policy-scoped** — `queue` (default) keeps it; `concurrent` (only where the matrix passes
  contract ⑨b, signalled by `DSH_MATRIX_CLOSE_INTERLEAVE=1`) allows multiple open web turns through
  the same arbiter.

## Impact

- **Deploy:** `TURN_DISPATCH=concurrent` + `DSH_MATRIX_CLOSE_INTERLEAVE=1` in the platform ConfigMap
  (`fd-infra-deploy/all-services/prod/platform.yaml`), rollback to `queue`.
- **Code:** none — `server/turn-dispatch.js` already implements the three policies and the gate.
- **Risk:** ⑨b is synthetic (2 sessions, dummy LLM); real concurrent turns in one child add memory
  and LLM-stream load, and the "any open turn" guards become stricter (multi-tab blocks some
  switches). Covered by the probe + rollback.
