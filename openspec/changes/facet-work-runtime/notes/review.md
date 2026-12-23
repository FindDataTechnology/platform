verdict: fail

# Review: facet-work-runtime (wave backlog-1797999188711-vsp709)

- Branch: `drive/facet-work-runtime` @ `d626a952c1`, baseline `fecb71ec1`
- Verdict: **fail (block)**
- Tests: `node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs test/facet-work-engine.test.mjs` → 36/36 pass; `openspec validate facet-work-runtime --strict` rc=0; blueprint strict rc=0; fake-ACP e2e rc=0.
- CI: branch head `d626a952c1` is absent from GitHub (`gh api .../commits/d626a952c1/check-runs` → 422); the gate's `ci=pass` judged branch point `fecb71ec1` via main-snapshot run 51241844262 (head `7877baa`). Local green + branch-point green is not CI for these commits.
- Full reasons: fd-memory `tide/backlog-1797999188711-vsp709/review/facet-work-runtime` (`tide-reviewer/notes/dcecf4b9.md`) and the `wave_reviews` row filed by `tide review-state`.

## must-fix

1. Cancel while `working` still flips to `committed` (`packages/facet-kernel/src/work.js:1020-1106` `settleWithEvidence` never re-checks `task.state === "abandoned"`). Repro: cancel-race → `state_after_cancel=abandoned`, then run-now returns `final_state=committed`, ledger `outcome=pass`.
2. Canceled tasks revive via `run-now` / `resume` (`work.js:1373-1389` only blocks `not_executed`; `work.js:1350-1361` ignores state). Repro A: cancel → run-now → `{state:"committed"}` then `pending` at next window. Repro B: cancel → resume → next tick commits.
3. `allowed_harnesses` is not enforced by `facet work` (`facet/cli/work-session.mjs:309-314` reads only `card.input.harness`/`--harness`; no read of `card.allowed_harnesses` anywhere in `facet/cli`). Repro: card `allowed_harnesses:["claude"]` + spec harness `fake` → `run-now` commits with `output="fake acp ok"`.
4. `facet work up` drops the `stopped` event on SIGTERM while a tick is in flight (`facet/cli/work-commands.mjs:328-369`; `stop()` neither waits for `running=false` nor emits). Repro: hang agent + `up --interval-ms 100` → only `{"event":"up"}`, no `stopped`.

## should-fix

5. Missing negative-control tests: `facet/cli/work-commands.test.mjs:312-322` covers only cancel→show/tick; no in-flight cancel, no cancel→run-now/resume, no `allowed_harnesses` case. The 36/36 green therefore does not prove these three contract points.
6. The `up` SIGTERM test runs on an empty book; the in-flight branch (the one that actually breaks) is untested.

## Spec cross-check

- `facet-work-runtime`「完整命令族…取消进入 abandoned、后续 tick 不再触发」: violated by #1/#2.
- `facet-work-runtime`「ACP harness 经会话运行时真实执行 / 无 harness 诚实降级 / cancelled 不判成功」: session.turn+stop and `no_executor` hold; cancelled stopReason holds in `test/facet-work-session-executor.test.mjs`; but cancel-race still commits (#1).
- `facet-work-runtime`「常驻 driver 与单时钟互斥 / up 可被 SIGTERM 停止」: BUSY holds; SIGTERM only clean without in-flight (#4).
- `facet-work-route`「过期 working 恢复」: holds (recurring→pending/predicate_failed, one-shot predicate_failed, legacy no-lease untouched).
- `facet-work-route`「会话执行器证据结算 / cancelled 不判成功 / 无注入诚实降级」: holds.
- `facet-work-route`「写死 harness 只在其内选」: violated by #3.

## Seven hard constraints

1. criterion-must-fire-on-real-data: FAIL (the `allowed_harnesses` criterion fires nothing on the real path, #3); other negative controls did fire.
2. verification-chain-must-reach-the-judge: FAIL — branch head has no CI object; `ci=pass` judges the branch point only.
3. closed-loop-must-have-probe-and-reader: local tool, no external closed-loop claim; N/A.
4. crawl-through-platform: N/A.
5. subproject-task: PASS, all changes in this repo; `.facet-acp-sessions.json` is an untracked harness artifact.
6. pattern-change-needs-blueprint-story: PASS (`lane: deep`, `stories: [us-facet-work-runtime]`, blueprint `product-blueprints/facet-core.yaml:458` links back).
7. surveillance-subscribes-not-polls: N/A (no operator wait loop).

## Vocabulary

No CONTEXT.md `_Avoid_` hits in product copy; `check-tide-norm-drift.mjs` rc=1 is pre-existing (tide-planner role set / manifest notes count), not from this diff.

## Out of scope changes

None in functional code; only untracked `.facet-acp-sessions.json`.

## Head moved after this review

- Reviewed implementation head: `d626a952c1`. The branch later advanced to `b3e173820c` (`docs(facet-work-runtime): drop workspace-absolute path in design.md`), diff `d626a952c1..b3e173820c` = 1 line in `design.md` only. The verdict applies unchanged: no defect above is touched by a docs-only line.
