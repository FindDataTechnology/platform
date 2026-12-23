verdict: fail

# Review: facet-work-runtime (wave backlog-1798024114683-i633l1)

- Branch: `drive/facet-work-runtime` @ `8af586ecb7`, baseline `8af586ecb7` (the card's declared baseline is HEAD, so the review judged the final files, not a 0-line base diff).
- Verdict: **fail (block)**. All 8 acceptance commands are green; two green-proof gaps are real defects in the contract they claim to satisfy.
- The previous round's four must-fix items (cancel while `working`, cancel revival via run-now/resume, `allowed_harnesses`, `up` SIGTERM) are fixed — re-verified below.

## What this change does

Adds the FACET local task execution surface. `facet work declare|list|show|ledger|pause|resume|run-now|cancel|tick|up` is a thin host over the kernel work route; the harness executor now opens a real ACP session through `createSession` + `AcpHarnessAdapter`; `tick(now)` recovers expired `working` rows; the blueprint grows `us-facet-work-runtime` with two acceptance scenarios.

The expected load is one person on one machine (`as_a: 单机用户`, `facet work up` as the single resident driver), with one shared local book per root/space.

## Commands run (real output)

```
$ node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs test/facet-work-engine.test.mjs
ℹ tests 47  ℹ pass 47  ℹ fail 0   # rc=0, 8689.9ms

$ node --test facet/cli/work-commands.test.mjs
ℹ tests 13  ℹ pass 13  ℹ fail 0   # rc=0, 8687.0ms

$ node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs
ℹ tests 30  ℹ pass 30  ℹ fail 0   # rc=0, 7586.8ms

$ openspec validate facet-work-runtime --strict
Change 'facet-work-runtime' is valid          # rc=0

$ node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml
product-blueprints/facet-core.yaml: OK — 17 story(ies), version 35   # rc=0

$ node openspec/changes/facet-work-runtime/acceptance/cancel-during-tick.mjs
{"control":"cancel","settled":[{"taskId":"a","state":"committed"}],"b":{"state":"abandoned","paused":false,"nextAt":null},"ledgerB":0}
{"control":"pause","settled":[{"taskId":"a","state":"committed"}],"b":{"state":"pending","paused":true,"nextAt":"2026-12-23T00:01:00.000Z"},"ledgerB":0}
cancel-during-tick acceptance: ok        # rc=0

$ node openspec/changes/facet-work-runtime/acceptance/stale-working-recovery.mjs
{"settledA":{"state":"pending","skipped":true,"reason":"round already ended (state=pending)"},...}
stale-working-recovery acceptance: ok    # rc=0

$ node openspec/changes/facet-work-runtime/acceptance/deferred-lease-release.mjs
{"leaseAfterFirst":null,"recovered":0,"ledgerBefore":[],"complete":{"state":"committed"},"ledgerAfter":["pass"],...}
deferred-lease-release acceptance: ok    # rc=0
```

The card's #5 e2e (exact shell from `tasks.yaml`) also exits 0:

```
$ bash -c '... FACET_WORK_ACP_SPEC=$(...fake-acp-agent.mjs --mode=normal) ... declare -> run-now -> ledger ...'
--- run-now ---
{"ok":true,"backend":"sqlite","taskId":"verify-dogfood","state":"committed","executor":"harness","skipped":false,...}
--- ledger ---
{"count":1,"ledger":[{"outcome":"pass","executor":"harness","output":"fake acp ok", ...}]}
# rc=0
```

Green is not the verdict. The two findings below are cases the suite does not exercise.

## Must fix

1. **A deferred turn that never returns leaves the task `working` forever, and no later tick can recover it.**
   - Where: `packages/facet-kernel/src/work.js:1324` persists `leaseExpiresAt: null` for every deferred handoff; `packages/facet-kernel/src/work.js:1351` then only scans rows where `leaseExpiresAt !== undefined && leaseExpiresAt !== null`. A row with `deferred` set and no lease is excluded by construction. This is the deliberate trade-off written at `work.js:1314-1318` ("recovery relies on the host's complete()") — but the host has no such guarantee. In `server/facet-work-cell.js:443-451`, an executor whose `runner` rejects is logged (`runner failed …`) and still returns `{deferred:true}`; nothing calls `complete()`.
   - Repro A, kernel only (host never calls `complete()`): declare a recurring harness task, tick once with a deferred executor, then tick at +31s / +10min / +24h:
     ```
     first:        settled=[{"state":"working","deferred":true}], row={state:"working",nextAt:"00:02Z",leaseExpiresAt:null}
     tick+31000ms: recovered=[], triggers=[], row={state:"working",leaseExpiresAt:null}, ledger=0
     tick+600000ms: same
     tick+86400000ms: same
     runNow after stuck: {"taskId":"d","state":"working","busy":true,"holder":null}
     ```
   - Repro B, real cell path (a transient `runner` throw): first tick dispatches, logs `[facet-work] runner failed for job_stick: runner boom`, persists `{state:"working", leaseExpiresAt:null}`; ticks at +2m / +10m / +24h all return `{triggers:[], recovered:0}` and the row stays `running` (`cell.get()` status `running`, `lastRunState:null`); `runNow` still answers `{state:"working",busy:true}`.
   - Violates `specs/facet-work-route/spec.md`「过期 working 租约必须在后续 tick 恢复」: "任务 MUST NOT 永久停在 `working`"; and `specs/facet-work-runtime/spec.md`「常驻 driver 与单时钟互斥」+ story `ac-fwr-2` ("过期 working 行被结算为失败证据…不永久粘在 working"). The passing stale-recovery test seeds its own `leaseExpiresAt` (`test/facet-work-session-executor.test.mjs:227-230`), so it never exercises the deferred shape the product actually writes.
   - Fix: persist a real expiry on the deferred handoff (for example the tick's task lease expiry or `startedAt + deadline.seconds_max*1000`, whichever is later) instead of `null`; keep the late-`complete()` guard (`settleWithEvidence` already refuses a row owned by another round). The cell's `runner` rejection should call `complete({success:false})` instead of leaving the row to a timer nobody set.
   - If we skip it: any crash, OOM, or thrown host runner on a recurring task freezes that task permanently; `pause`/`resume` cannot clear it because `resume` re-arms only `nextAt`, not the state, and `run-now` reports busy forever.

2. **A cancelled task is revived by the host's normal edit face: `update()` re-arms `nextAt` on `abandoned` rows.**
   - Where: `packages/facet-kernel/src/work.js:1440-1451` (`update`) re-computes `task.nextAt` for any row and never checks `task.state`; its own docstring says "A terminal task is not revived" (`work.js:1438`).
   - Real host path, not a toy: `POST /api/cron/:id` (`server/routes/cron.js:87-95`) → `updateJob` (`cron.js:887`) always builds a full `schedulePatch` (`cron.js:1119-1134`) → `facetCell.updateRecord` (`server/facet-work-cell.js:586-622`) → `this.engine.update(...)`. A prompt-only edit therefore rewrites the cadence too.
   - Repro (real `FacetWorkCell`, `trigger:'schedule', cron:'* * * * *'`): after `engine.cancel('job_c')` the row is `{state:"abandoned", nextAt:null}`; after `cell.updateRecord('job_c', {prompt:'edited prompt'})` it is `{state:"abandoned", nextAt:"00:02Z"}`; the next `tickOnce` fires it (`triggers:[{taskId:"job_c",at:"00:02Z"}]`, row `working`, next window `00:03Z`). Kernel-only variant settles `state:"pending", lastRunState:"committed"` with one ledger `pass` row.
   - Violates `specs/facet-work-runtime/spec.md`「取消进入 abandoned」: "`show` 返回 `state="abandoned"`、`nextAt=null`；后续 tick 不再触发". `run-now`/`resume` guards are fixed this round, but the edit face reaches the same revival through `update()`.
   - Fix: in `update()`, when `task.state` is terminal (`abandoned`, `not_executed`, `committed` with `nextAt:null`), replace the card/acceptance but do not write `nextAt`; or return a structured `TERMINAL_STATE` so the host surfaces "edit refused" instead of silently re-arming. Add the negative control at the cell/HTTP layer: cancel → PATCH prompt → tick must not fire.
   - If we skip it: a user who cancels a task and later renames or edits it (including a fleet reconcile with `updateJob` drift, `server/fleet-reconcile.js:268`) silently restarts the cadence; the UI says "cancelled" while the kernel keeps firing.

## Should fix

3. **The published type surface does not declare the new executor, and the test that pins the export only checks the module, not the package root.**
   - `packages/facet-kernel/src/index.d.ts` (the `"types"` entry in `packages/facet-kernel/package.json`) has `createHarnessExecutor` at `:384` but no `createSessionHarnessExecutor`; `index.js:22` and the route minima (`index.js:59`) do export it. A TypeScript consumer sees the runtime function but cannot call it without `any`.
   - `test/facet-work-session-executor.test.mjs:16-18,670` imports from `src/work.js` and `src/index.js`; nothing pins `index.d.ts`, so 47/47 green says nothing about the declared package face.
   - Fix: add the `createSessionHarnessExecutor` declaration next to `createHarnessExecutor`; no runtime code changes.

4. **`tasks.md` still carries a stale test count and does not record this round's rework.**
   - `openspec/changes/facet-work-runtime/tasks.md:18` says "25 tests / 25 pass（session-executor 8 条 + engine 17 条）"; the command now yields 47 (30 + 17). Same class of drift the previous review logged.
   - Fix: write the real count and the rework line for 1.1 after the next green run. Not a product defect, but it is the file later readers trust instead of re-running.

## Round-2 items (re-verified, all hold)

- Cancel while the task's own turn is in flight → `abandoned`, no ledger row; `cancel` → `run-now`/`resume` → `TERMINAL_STATE` (`test/facet-work-session-executor.test.mjs` "cancel while a session turn is in flight…", "cancelled task is not revived…"; CLI e2e green).
- Sibling cancel/pause inside one tick's due snapshot → no commit, no re-arm, no ledger (`cancel-during-tick.mjs` green; `work.js:1206-1226` re-reads the persisted row).
- `allowed_harnesses` binding on the CLI path → out-of-list harness settles `predicate_failed` with `HARNESS_NOT_ALLOWED`, in-list commits (`work-commands.test.mjs:594-664`).
- `up` SIGTERM during an in-flight tick → waits, logs `tick`, then `stopped` (real child process test, 788ms).
- Expanded stale recovery → recurring re-arms a future window with fail evidence; one-shot lands `predicate_failed`; unexpired and legacy no-lease rows are untouched.
- Late `complete()` after `worker_lost` → skipped, one ledger + one evidence row (`stale-working-recovery.mjs`).
- Single tick lease → BUSY for the second driver; same window not re-run.
- Real ACP subprocess e2e → `committed`, `executor=harness`, `output="fake acp ok"`; no `sk-/Bearer` in ledger.

## Spec cross-check (Requirement → verdict)

- `facet-work-runtime`「完整命令族 / 跨进程同账本 / pause-resume / run-now 不改 cadence」: holds (CLI suite + lifecycle test; `run-now` keeps the cadence window).
- `facet-work-runtime`「取消进入 abandoned，后续 tick 不再触发」: **violated** by must-fix 2 (the edit face re-arms `nextAt`).
- `facet-work-runtime`「ACP harness 经会话运行时真实执行 / 无 harness 降级 / cancelled 不判成功」: holds (session suite + e2e + CLI no-agent case).
- `facet-work-runtime`「常驻 driver 单时钟互斥 / up 可 SIGTERM 停止」: BUSY and SIGTERM hold; **deferred permanent-working** (must-fix 1) breaks the story's "不永久粘在 working".
- `facet-work-runtime`「配置不依赖真实账号 / allowed_harnesses」: holds (offline spec, no secret in ledger, allow-list negative control).
- `facet-work-route`「会话执行器按 evidence 结算 / cancelled 不判成功 / 无注入降级」: holds.
- `facet-work-route`「过期 working 租约必须在后续 tick 恢复」: **violated** by must-fix 1 for the deferred shape the host actually persists.

## Seven hard constraints

1. `criterion-must-fire-on-real-data`: **FAIL** — the "expired working is recovered" and "cancel is terminal" criteria both fire nothing on the shapes the product writes (deferred rows without expiry; cancelled rows after an edit). Every other negative control (cancelled `stopReason`, openSession throw, out-of-list harness, BUSY, late evidence) does fire.
2. `verification-chain-must-reach-the-judge`: **FAIL** — `8af586ecb7` has no CI object on the public repo: `gh api repos/FindDataTechnology/platform/commits/8af586ecb7/check-runs` → HTTP 422 `No commit found for SHA`; `git ls-remote github refs/heads/drive/facet-work-runtime` is empty; `git merge-base --is-ancestor HEAD github/main` → rc=1. The gate's `ci: pass` is built from snapshot run 51277068947 (head `ad3e5f33`), whose commit message is `snapshot: paas gitee/main ed5c5f2e80` — i.e. the snapshot's content is the branch point, not this branch. Same-tree check: `git rev-parse HEAD:<file>` vs `gh api .../contents/<file>?ref=ad3e5f33 --jq .sha` → `packages/facet-kernel/src/work.js` 42b7951e vs 8ad912b8 (diff), `src/index.js` differs, `product-blueprints/facet-core.yaml` differs, and `facet/cli/work-commands.mjs` / both test files return 404 at that ref. The gate's `judged` field claiming `8af586ecb` is a message-parse artifact; the judged tree does not contain this change.
3. `closed-loop-must-have-probe-and-reader`: N/A — a local CLI/executor, no "closed loop" claim is made; `facet work up` is the scheduler itself, not an operator wait loop.
4. `crawl-through-platform-not-hand-rolled-jobs`: N/A — no external data crawl.
5. `subproject-task`: PASS — all changed paths are in one repo (`facet/`, `packages/facet-kernel/`, `test/`, `openspec/`, `product-blueprints/`); `git diff --name-only ed5c5f2e..HEAD` has no file outside the declared change scope.
6. `pattern-change-needs-blueprint-story`: PASS — `lane: deep`, `stories: [us-facet-work-runtime]`, blueprint story at `product-blueprints/facet-core.yaml:458` links `changes: [facet-work-runtime]`; blueprint strict rc=0; real code and a real regression (cancel-during-tick acceptance went red before the fix) satisfy the deep-lane bar.
7. `surveillance-subscribes-not-polls`: N/A — no `sleep`-based wait in the change.

## Vocabulary

No `CONTEXT.md` `_Avoid_` term in newly added product copy (checked the added lines of `facet/**`, `packages/facet-kernel/**`, the change files, and the blueprint story). `node scripts/check-tide-norm-drift.mjs` rc=1 for two pre-existing drifts (`tide-planner` role-set; `manifest.json` says 1 hard constraint while `constraints/` has 7) — untouched by this diff, recorded here only so the next reader does not attribute them to this change.

## Out of scope

- `.facet-acp-sessions.json` is modified in the worktree; it is a pre-existing harness artifact (the head commit itself records it as `pre_existing_dirt`), not part of this change.
- `packages/facet-kernel/src/index.d.ts` is not touched by the diff; finding 3 is a missing declaration for a newly exported runtime symbol, not an out-of-scope edit.

## Unblock conditions

1. Persist a real expiry (or equivalent host-death detector) on deferred handoffs so an expired `working` row is recovered; add a test that ticks past that expiry with no `complete()` and asserts the row leaves `working` with fail evidence, and a cell-level test where `runner` rejects.
2. Make `update()` terminal-safe (or refuse with `TERMINAL_STATE`); add the cancel → edit → tick negative control through the cell/HTTP face.
3. Add `createSessionHarnessExecutor` to `index.d.ts` and pin it from the package-root import.
4. Push this tree to a repo whose Actions judge the exact sha and attach the run; then refresh `tasks.md` counts and rerun `tide review-state` / `tide-regate`.
