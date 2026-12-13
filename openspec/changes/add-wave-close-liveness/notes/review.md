# Review evidence — bl-add-wave-close-liveness--review

- verdict: block
- byRole: reviewer
- change: add-wave-close-liveness
- wave: backlog-1797113351808-9u9ag6
- baseline / HEAD: 5e069a26c3b52e790142fefb2cd5e0444dc119e5 (no new commit, not merged into main)

## Must fix

1. `lib/wave-ledger.js:547` — pgrep pattern misses the batch-runner form.
   - What: `tide-run-backlog\.mjs --changes ${changeId}( |$)` requires a space or EOL after the id. `tide dispatch --changes a,b` (`scripts/tide.mjs:171`) hands the runner a comma-separated list (`scripts/tide-run-backlog.mjs:1632`), which is how multi-change waves are dispatched.
   - Case: live process `node -e 'setTimeout(()=>{},6000)' tide-run-backlog.mjs --changes batch-a,batch-b`; a wave holds an active task with `changeId=batch-a`. `runnerAliveFor("batch-a")` returns false and `closeWave(waveId, {force:true})` closes the wave with `task.wave_forced_closed`, although the runner is alive. Control with `--changes batch-a` returns `WAVE_CLOSE_RUNNER_ALIVE`. Violates spec Scenario "有存活 runner 时拒绝 force-close" (spec.md:7-11).
   - Reproduce:
     ```
     node -e 'setTimeout(()=>{},6000)' tide-run-backlog.mjs --changes batch-a,batch-b &
     node /tmp/review-liveness-8071/probe.mjs batch-a
     # observed: alive? false / CLOSED closed true task.created,task.transition,task.wave_forced_closed
     ```
   - Fix: allow the comma separator in the boundary group: `( |,|$)` at line 547.

2. `lib/wave-ledger.test.js:332-337` — the pgrep-integration criterion is tautological and has no negative control.
   - What: the test only asserts `typeof runnerAliveFor("nonexistent-change-id-xyz-12345") === "boolean"`. Any implementation, including one with the pgrep call deleted, passes. It never stages a live process and never injects a failing pgrep; the fail-open branch is untested.
   - Case: replace `execFileSync("pgrep", ...)` with `return false` — `node --test lib/wave-ledger.test.js` still reports 25 pass, 0 fail, yet every real liveness check is dead.
   - Fix: spawn a process whose argv is `tide-run-backlog.mjs --changes <id>` and assert `true`; put a `pgrep` stub that exits 127 on `PATH` and assert `false`; keep a no-match process as the negative control.

## Should fix

3. `lib/wave-ledger.test.js:367-373` — spec Scenario "无存活 runner 时正常 force-close" (spec.md:13-16) is untested. The "无非终态卡" case has `active.length === 0`, so the liveness branch is skipped; no test asserts that an *active* task with no live runner closes and writes `task.wave_forced_closed`. Disabling the precheck entirely leaves the suite green.
4. `scripts/tide.mjs:1513,1547-1566` — CLI behavior changed but `openspec/changes/add-wave-close-liveness/tasks.md:5` (1.3) is still unticked; the help line at `scripts/tide.mjs:1509` does not list `--allow-running-runner`, and no CLI-level test exists. Not a spec violation (spec says refuse), but the task table no longer matches the diff.

## Evidence gathered

- `node --test lib/wave-ledger.test.js` → `ℹ tests 25 / ℹ pass 25 / ℹ fail 0`, exit 0.
- `openspec validate add-wave-close-liveness --strict` → `Change 'add-wave-close-liveness' is valid`, exit 0.
- Real pgrep positive control: `--changes pos-change-xyz` live → `THREW WAVE_CLOSE_RUNNER_ALIVE ["pos-change-xyz"]`, wave stays `open`.
- Real pgrep negative control: no matching process → `CLOSED closed true`, `task.wave_forced_closed` written.
- Fail-open control: fake `pgrep` exiting 127 on PATH → `CLOSED closed true`.
- Working tree files changed: `lib/wave-ledger.js`, `lib/wave-ledger.test.js`, `scripts/tide.mjs`, `.facet-acp-sessions.json:1` (ACP session bookkeeping, not change code). `HEAD` equals the given baseline; no merge into main.
- CI: verifier notes report `image-build-check: in_progress` / no CI green line; no CI evidence was available to this review.

verdict: block
