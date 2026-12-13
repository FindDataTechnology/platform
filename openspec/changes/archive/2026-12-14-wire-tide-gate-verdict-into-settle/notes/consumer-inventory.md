# Task 1.1 / 1.2 evidence — `done` consumers and ledger transition set

Verified in **this** worktree (`/Users/chengsishi/finddata/paas-tide-consume1-wt`,
branch `tide/consume1`, baseline `67c5e380d0fe279da772c6ec5f29dcc746eb3947`).
No commits made. (The earlier draft was produced in `/private/tmp/paas-gatecon`;
this file replaces it with line numbers from the tree that ships.)

## Reproducible greps

```sh
# 1) direct "status is done" comparisons in executable code
grep -rnE "status\s*===?\s*['\"]done['\"]|status\s*!==?\s*['\"]done['\"]" \
  --include='*.js' --include='*.mjs' --include='*.ts' --include='*.tsx' --include='*.jsx' \
  --exclude-dir=node_modules lib server web/src agent-runner task-engine.js test scripts e2e
# → 27 matches (this tree). Every tide-ledger one is listed below; voice chunks,
#   engine state and cross-repo children are separate vocabularies.

# 2) the ledger's own state machine
grep -nE "TASK_STATES|TASK_TRANSITIONS|TASK_ACTIVE_STATES|SETTLE_TARGET" lib/wave-ledger.js
```

## 1.1 — tide `task_ledger.status` consumers (the ones `done` semantics affect)

| file:line | what it reads | needs change? |
|---|---|---|
| `lib/wave-ledger.js:622` | `TASK_STATES` contains `"done"` | No — terminal state stays |
| `lib/wave-ledger.js:638` | `running: ["done","failed","ready","blocked"]` | No — `running→ready` is the new normal-return edge |
| `lib/wave-ledger.js:639` | `ready: ["offered","blocked","done"]` | No — both gate-settle edges present |
| `lib/wave-ledger.js:1316` | `SETTLE_TARGET.ok = "ready"` | No — settled by 2.1; `done` is not a settle target |
| `lib/wave-ledger.js:1341` | `settleTask` doc: "turn ended, not done" | Fixed in this wave (doc said "cannot mark done") |
| `lib/wave-ledger.js:1355` | `claim_not_active.closeReason` for already-`done`/`failed` | No — still correct |
| `lib/wave-ledger.js:1391` | `completeTask` — the only writer of `done` | Extended in 2.4: refuses a pass that does not name all four checks |
| `server/tide-dispatch.test.js:155` | comment "re-offer is impossible (done)" | Fixed in this wave — a settled task is `ready`, re-offerable |
| `scripts/tide-env-round.mjs:460` | env-round tail filter `status === "done"` | No — `done` now means verified, which is the right filter |
| `scripts/tide.mjs:428`, `scripts/tide-pair-repair.mjs:109,216,312` | cross-repo children `status === "done"` | No |
| `server/workbench/index.js:376` | `task.status !== "done"` when explaining `not_converged` | No |
| `scripts/verify-tide-convergence.mjs:80,103` | asserts an opening-only turn is NOT `done` | No — becomes stronger under 2.1 |
| `test/tide-pair-repair.test.mjs:44,59,74,159,182` | child `status === "done"` fixtures | No |
| `lib/task-ledger.test.js:216-220` | queued/leased cannot→done, ready can→done (negative edges) | No — pinned already |

Non-tide `"done"` families (unchanged, different state machines): voice chunks
(`server/voice-capture.js:297,427`, `server/speaker-attribution.js:265`,
`server/routes/voice.js:823,891`, `web/src/components/voice/CaptureSession.tsx:118`),
task-engine/board state and ACP task-runner state (see below).

## 1.1 — read face (engine `state`, not `task_ledger.status`)

| file:line | what it reads | needs change? |
|---|---|---|
| `web/src/lib/flow-board.ts:54` | `verdict.outcome === "pass"` → done column | No — already gate-only; it mirrors the new semantics |
| `web/src/lib/flow-board.ts:64` | engine `state === "done"` → review column | No |
| `web/src/pages/FlowBoardPage.tsx:550` | oversized "done but no pass" warning | No |
| `web/src/components/TaskCard.tsx:44,45,84,89` | card badge from engine `task.state` | No |
| `server/routes/flows.js:672` | `pendingSignOff` counts `state==="done"` without pass | No — invariant "
done ≠ accepted" |
| `server/routes/monitoring.js` | maps `t.status/t.state` through | No |

## 1.2 — transition-set verdict

- `TASK_STATES` (`:622`) already has `ready`, `done`, `blocked`; no new state needed.
- `running → ready` (`:638`) exists, so "turn ended → ready" (2.1) needs no new edge.
- `ready → done` and `ready → blocked` both exist (`:639`), so gate settle needs no new edge.
- `done` is terminal (`:641`), so gate completion is one-way.
- `taskTransition` (`:942`) still throws `TASK_ILLEGAL_TRANSITION` for an unknown
  state or an edge outside the set; negative cases pinned at
  `lib/task-ledger.test.js:216-220`.

**Gap found in the first draft, status now:** `runTideGate` emits `verdict:"block"`
on a real failure while `completeTask` speaks `fail`. `completeTask` normalizes
`block → fail` at its boundary (`lib/wave-ledger.js:1397-1399`), and the real
`block` path is pinned by `scripts/test-tide-gate-settle.mjs` (2.2 fail case) plus
the probe's real out-of-whitelist case (`scripts/test-probe-tide-gate.mjs`, 6.3).

**Gap found in this wave, closed:** `completeTask` accepted `{verdict:"pass",
checks:[]}` (empty `Array.every` is `true`) and `assertMergeAllowed` accepted
`{verdict:"pass"}` with no checks. Both now go through the four-check evidence
rule (`gateEvidenceComplete` in `server/tide-gate.js:205`, ids from
`server/tide-task-fields.js:44`), with a negative case each in
`scripts/test-tide-gate-settle.mjs` (2.4).

**Pre-existing red, outside this change's write scope:**
`scripts/test-tide-task-fields.mjs:135` still expects `block` for an
out-of-whitelist file on a change-bound task; `ce95a2e90` deliberately changed
that verdict to `unknown` (a change-bound card's derived whitelist is
non-exhaustive). The file needs a one-line update in a wave allowed to touch it.
