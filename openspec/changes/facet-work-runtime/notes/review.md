verdict: fail

# Review: facet-work-runtime (wave backlog-1798011359802-fbygmo)

- Branch: `drive/facet-work-runtime` @ `232071f54f` (baseline `a324d67c42`, one commit since)
- Verdict: **fail (block)**
- Reworked since round 1: cancel-while-`working`, cancel→run-now/resume, `allowed_harnesses`, `up` in-flight SIGTERM — all four verified fixed (see "Round-1 items").
- New defect of the same family, one layer out: **a task that is queued in a tick's own due batch is not re-checked when the tick reaches it**, so cancel/pause from another process is silently overridden.

## Commands run (real output)

```
$ node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs test/facet-work-engine.test.mjs
ℹ tests 44  ℹ pass 44  ℹ fail 0        # rc=0, duration 7888ms
$ node --test test/facet-work-session-executor.test.mjs
ℹ tests 14  ℹ pass 14  ℹ fail 0
$ node --test facet/cli/work-commands.test.mjs
ℹ tests 13  ℹ pass 13  ℹ fail 0
$ node --test test/facet-work-engine.test.mjs
ℹ tests 17  ℹ pass 17  ℹ fail 0
$ openspec validate facet-work-runtime --strict
Change 'facet-work-runtime' is valid          # rc=0
$ node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml
product-blueprints/facet-core.yaml: OK — 17 story(ies), version 35   # rc=0
```

All green. Green is not the finding: the criterion below fires nothing in that suite.

## must-fix

1. **Cancel/pause during a tick is overridden; the cancelled task commits and is re-armed**
   - Where: `packages/facet-kernel/src/work.js:1476-1480` snapshots `due` once, then `work.js:1481` loops over that snapshot. `executeDue` (`work.js:1139-1147`) gates pause on the **stale in-memory object**, and `work.js:1152-1166` patches `leased`/`working` on that same stale object. Only `settleWithEvidence` (`work.js:1020-1032`) re-reads the persisted row — so the evidence path is protected and the dispatch path is not.
   - Real CLI repro (temp `FACET_ROOT`, real fake-ACP stdio child, two recurring harness tasks `a`,`b` due at the same instant):
     ```
     $ FACET_ROOT=$R ... facet work tick --once --now <due> &   # waits until fake agent logs session/prompt for a
     $ FACET_ROOT=$R node facet/cli/facet.js work cancel b --json
     cancel -> state=abandoned nextAt=null
     $ wait
     tick: settled=[{"taskId":"a","state":"committed"},{"taskId":"b","state":"committed"}]
     $ ... work show b --json
     {"state":"pending","lastRunState":"committed","nextAt":"<next minute>"}
     $ ... work ledger --task b --json
     [{"outcome":"pass","output":"fake acp ok"}]
     ```
     With `pause b` instead of `cancel b`: tick settles `b:committed`, `paused` flips back to `false`.
     Kernel-only repro (same shape, no CLI): `control_after=abandoned/false → final_b=pending, lastRunState=committed, ledger_b=["pass"]`, and a later `tick(now+5min)` triggers `b` again (two pass rows).
     No-executor variant: `cancel b` while `a` runs → `b` is patched back to `pending` with `lastRunState=not_executed`, `nextAt` armed — the abandoned row is revived by `settleNotExecuted` (`work.js:1003-1014`) with no state check.
   - Violates: `specs/facet-work-runtime/spec.md`「取消进入 abandoned … THEN `show` 返回 `state="abandoned"`、`nextAt=null`；后续 tick 不再触发」and「暂停不触发」; `specs/facet-work-route/spec.md`「暂停期间 MUST NOT 触发」(openspec/specs/facet-work-route/spec.md:67). Also `facet-work-route`「同一窗口只触发一次」— the second tick re-fires a window already consumed.
   - Fix: re-read the persisted row inside `executeDue` immediately before the paused gate and again before `patch(...,"leased")`; if `state === "abandoned"` return `{skipped:true, state}`; if `paused` return without mutating. One `store.getTask(task.id)` at the top of `executeDue` plus the same guard inside `settleNotExecuted`.

2. **CI green does not judge the reviewed sha**
   - `gh api repos/FindDataTechnology/platform/commits/232071f54ff953ffc3237ade0b036fc0b30d5ca5/check-runs` → HTTP 422 `No commit found for SHA`.
   - `git ls-remote github` has no `drive/facet-work-runtime`; `git merge-base --is-ancestor 232071f54f github/main` → rc=1.
   - The gate's `ci: pass` evidence names `relation: "branch_point"`, `judged: a324d67c42` — the merge base, not this commit. Per `verification-chain-must-reach-the-judge` the judge (Actions on the exact sha) was never reached.
   - Unblock: push `232071f54f` to a repo whose Actions CI runs (public snapshot or pool branch), then attach that run.

## should-fix

3. **`tasks.md` records a test count that the command does not produce**
   - `openspec/changes/facet-work-runtime/tasks.md:18` says `25 tests / 25 pass（session-executor 8 条 + engine 17 条）`; the same command now yields **31 pass (14 + 17)**. The ticked 1.1 carries a stale verification line — the exact "don't trust the submitter's summary" case.

4. **Negative controls stop at the single-task case**
   - `facet/cli/work-commands.test.mjs:667` cancels the task whose turn is already in flight; `:833` covers in-flight SIGTERM. Neither covers "cancel/pause a *sibling* already in the tick's due snapshot" — the case in must-fix #1. Add one test: two due tasks, gate the first executor, `cancel`/`pause` the second mid-tick, assert the second is never executed and produces no ledger row.

## Round-1 items (re-verified, all hold)

- Cancel while the task's own turn is in flight → `abandoned`, no ledger row, `stop()` once. `test/facet-work-session-executor.test.mjs` "cancel while a session turn is in flight…" passes; kernel repro `final_state=abandoned ledger=0 stops=1`.
- Cancel → `run-now` / `resume` → `TERMINAL_STATE`, task stays `abandoned`.
- `allowed_harnesses`: card `["claude"]` + spec harness `fake` → `predicate_failed`, ledger `outcome=fail`, `output=""` (reproduced through the CLI, not just the unit).
- `up` SIGTERM during an in-flight tick → waits, logs `tick`, then `stopped`; test passes (803ms).
- Expired `working` → `predicate_failed` with `success:false` evidence, one-shot `nextAt=null`, unexpired row untouched.
- `facet-work` e2e (declare → run-now → ledger) → `committed`, `executor=harness`, `output="fake acp ok"`, rc=0.

## Spec cross-check

- `facet-work-runtime`「完整命令族 … 取消进入 abandoned / 暂停不触发」: **violated** (must-fix 1).
- `facet-work-runtime`「ACP 会话真执行 / 无 harness 降级 / cancelled 不判成功」: holds.
- `facet-work-runtime`「单时钟互斥 / up 可被 SIGTERM 停止」: BUSY holds; SIGTERM holds (incl. in-flight).
- `facet-work-runtime`「free of real accounts / 密钥不入账」: holds (`doesNotMatch /sk-|Bearer/`).
- `facet-work-route`「会话执行器证据结算 / 取消不判成功 / 无注入降级」: holds.
- `facet-work-route`「过期 working 恢复」: holds.
- `facet-work-route`「同一窗口只触发一次」: **violated** by the re-arm in must-fix 1.

## Seven hard constraints

1. `criterion-must-fire-on-real-data`: **FAIL** — the cancel/pause criterion fires nothing on the batch path (must-fix 1); other negative controls do fire.
2. `verification-chain-must-reach-the-judge`: **FAIL** — head sha has no CI object (must-fix 2).
3. `closed-loop-must-have-probe-and-reader`: N/A — local CLI, no closed-loop claim.
4. `crawl-through-platform-not-handled-jobs`: N/A.
5. `subproject-task`: PASS — this branch's own commit touches 2 files in one repo (`packages/facet-kernel/src/work.js`, `test/facet-work-session-executor.test.mjs`); the wider `fd-payments` diff comes from upstream `origin/main` merges, not this change.
6. `pattern-change-needs-blueprint-story`: PASS — `lane: deep`, `stories: [us-facet-work-runtime]`, `product-blueprints/facet-core.yaml:458-479` links `changes: [facet-work-runtime]`; blueprint strict rc=0.
7. `surveillance-subscribes-not-polls`: N/A — `up` is the scheduler itself, not an operator wait loop.

## Vocabulary

No `CONTEXT.md` `_Avoid_` hits in added product copy (diff grep for 用户/插件包/bundle/扩展包/接入/上线). `node scripts/check-tide-norm-drift.mjs` rc=1 names `tide-planner` role-set drift and `manifest.json .notes says 1 条硬约束, constraints/*.md has 7` — both pre-existing, untouched by this diff.

## Out of scope

`.facet-acp-sessions.json` is a modified-but-tracked harness artifact (pre-existing dirt, listed by the gate as outside scope, not blocking).
