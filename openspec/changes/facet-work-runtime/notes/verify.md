verdict: fail

# Verify: facet-work-runtime (wave backlog-1798024114683-i633l1)

- Branch: `drive/facet-work-runtime` @ `8af586ecb7`, card baseline `8af586ecb7`
- Verdict: **fail (block)** — the machine checks are green, but the reviewer face filed a block on two real contract violations (see `notes/review.md`), and the reviewed sha has no CI object.
- Same session, both faces: `tide review-state` filed the `wave_reviews` row for the reviewer face; `tide-regate --role verifier` re-ran the gate and filed the verifier-grade `task.gate` / verify row.

## Acceptance commands and real output

### #1 unit suite

```
$ node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs test/facet-work-engine.test.mjs
ℹ tests 47
ℹ pass 47
ℹ fail 0
ℹ duration_ms 8689.861416
# rc=0
```

### #3 openspec strict

```
$ openspec validate facet-work-runtime --strict
Change 'facet-work-runtime' is valid
# rc=0
```

### #4 blueprint strict

```
$ node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-core.yaml
product-blueprints/facet-core.yaml: OK — 17 story(ies), version 35
✔ strict 通过
# rc=0
```

### #5 fake-ACP dogfood (exact shell from tasks.yaml)

```
$ bash -c 't=$(mktemp -d); spec=$(node -e "...fake-acp-agent.mjs --mode=normal"); ... declare -> run-now -> ledger ...'
--- run-now ---
{"ok":true,"root":"/var/folders/.../tmp.3nKe9o43Ja","space":"local","backend":"sqlite","taskId":"verify-dogfood","state":"committed","verdict":"pass","executor":"harness","skipped":false,...}
--- ledger ---
{"ok":true,...,"task":"verify-dogfood","count":1,"ledger":[{"outcome":"pass","executor":"harness","output":"fake acp ok",...}]}
# rc=0
```

### #7 work CLI suite

```
$ node --test facet/cli/work-commands.test.mjs
ℹ tests 13
ℹ pass 13
ℹ fail 0
ℹ duration_ms 8686.966167
# rc=0
```

### #8 executor + CLI suite

```
$ node --test test/facet-work-session-executor.test.mjs facet/cli/work-commands.test.mjs
ℹ tests 30
ℹ pass 30
ℹ fail 0
ℹ duration_ms 7586.819209
# rc=0
```

### tasks.yaml acceptance scripts

```
$ node openspec/changes/facet-work-runtime/acceptance/cancel-during-tick.mjs
{"control":"cancel",...,"b":{"state":"abandoned","nextAt":null},"ledgerB":0}
{"control":"pause",...,"b":{"paused":true,"nextAt":"2026-12-23T00:01:00.000Z"},"ledgerB":0}
cancel-during-tick acceptance: ok        # rc=0

$ node openspec/changes/facet-work-runtime/acceptance/stale-working-recovery.mjs
{"settledA":{"state":"pending","skipped":true,"reason":"round already ended (state=pending)"},...}
stale-working-recovery acceptance: ok    # rc=0

$ node openspec/changes/facet-work-runtime/acceptance/deferred-lease-release.mjs
{"leaseAfterFirst":null,"recovered":0,"ledgerBefore":[],"complete":{"state":"committed"},"ledgerAfter":["pass"],...}
deferred-lease-release acceptance: ok    # rc=0
```

## Greener than green: the two defects the suite does not reach

1. **Deferred rows never expire, so a dead host freezes the task forever.**
   `work.js:1324` persists `leaseExpiresAt: null` on the deferred handoff; `work.js:1351` only scans rows with a non-null expiry. Repro: kernel deferred task ticked at +31s / +10min / +24h → `recovered:[]` every time, row stays `working`; `runNow` → `{state:"working",busy:true}`. Real cell path with a throwing `runner`: row stays `running` for +24h, `runNow` busy. Contradicts `facet-work-route`「任务 MUST NOT 永久停在 working」and story `ac-fwr-2`.

2. **Cancelled tasks are revived by the host edit face.**
   `work.js:1440-1451` `update()` re-arms `nextAt` on any row, including `abandoned`. Real path: `POST /api/cron/:id` → `cron.updateJob` → `cell.updateRecord` → `engine.update`. Repro with a real `FacetWorkCell`: cancel → `{state:"abandoned",nextAt:null}`; prompt-only edit → `{state:"abandoned",nextAt:"00:02Z"}`; next tick fires it. Contradicts `facet-work-runtime`「取消进入 abandoned … 后续 tick 不再触发」.

## CI truth

```
$ gh api repos/FindDataTechnology/platform/commits/8af586ecb7759000d785c59d4ba8a44622b8e240/check-runs
{"message":"No commit found for SHA: 8af586ecb7759000d785c59d4ba8a44622b8e240", ... "status":"422"}

$ git ls-remote github refs/heads/drive/facet-work-runtime
# (no output)

$ git merge-base --is-ancestor HEAD github/main
# rc=1
```

No Actions run judged this sha. The gate's `ci: pass` points at run 51277068947 (head `ad3e5f33`); that snapshot commit's own message is `snapshot: paas gitee/main ed5c5f2e80`, and a file-by-file comparison at `ad3e5f33` shows `packages/facet-kernel/src/work.js` 42b7951e (local) vs 8ad912b8 (remote), `src/index.js` and `product-blueprints/facet-core.yaml` differ, and `facet/cli/work-commands.mjs` plus both new test files return 404. The snapshot is the branch point's content, not this change. Local green + the gate's branch-point pass are not CI for this tree.

## Gate (verifier role)

See the `verify-<ts>.md` file written by `node scripts/tide-regate.mjs bl-facet-work-runtime--review-verify --role verifier --db /Users/chengsishi/.facet/tide.db`; the command's stdout is reported in the session. The expected shape is `acceptance: fail` for `review-verdict-pass` / `verify-verdict-pass` (both files say `verdict: fail`), which is the honest block, not a flake.

## Unblock conditions

1. Persist a real expiry on deferred handoffs and recover them (with a no-`complete()` test and a cell-level runner-rejection test).
2. Make `update()` terminal-safe; add cancel → edit → tick negative control through the cell/HTTP face.
3. Declare `createSessionHarnessExecutor` in `index.d.ts`; pin the package-root import.
4. Push this tree to a repo whose Actions judge the exact sha, attach the run, then refresh `tasks.md` and rerun this gate.
