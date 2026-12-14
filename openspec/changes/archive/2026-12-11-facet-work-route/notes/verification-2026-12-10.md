# Verification log — facet-work-route, 2026-12-10

tree   /Users/chengsishi/finddata/paas-tide-consume2-wt (branch `tide/consume2`, HEAD `f06b964`)
node   /opt/homebrew/opt/node@22/bin/node v22.23.5 (default `node` here is v20.20.2 without `node:sqlite`)
rule   no build, no commit; every number below is a real run, re-runnable with the command shown

| gate | command | result |
|---|---|---|
| store contract | `node --test --test-concurrency=1 test/facet-work-store.test.mjs` | 15 tests / 14 pass / 1 skip / 0 fail (skip = the "no sqlite on this runtime" case, node22 has sqlite) |
| store contract, node20 | `node --test test/facet-work-store.test.mjs` | 11 tests / 10 pass / 1 skip / 0 fail (sqlite subtests skip; the refusal test runs) |
| cadence | `node --test test/facet-work-cadence.test.mjs` | 9 / 9 pass |
| engine | `node --test --test-concurrency=1 test/facet-work-engine.test.mjs` | 19 / 19 pass |
| dispatch + evidence | `node --test test/facet-work-dispatch-evidence.test.mjs` | 13 / 13 pass |
| import purity | `node --test test/facet-work-import-purity.test.mjs` | 3 / 3 pass |
| compat translator | `node --test test/facet-work-compat.test.mjs` | 5 / 5 pass |
| route-set ledger tests | `node --test test/check-kernel-consumption.test.mjs` | 7 / 7 pass |
| kernel self-check | `node packages/facet-kernel/scripts/self-check.mjs` | exit 0, 32 × `[ok]`, `"self_check_ok": true` |
| host routes probe | `node scripts/check-substrate-kernel-routes.mjs` | exit 0, 5 routes `{ok,files,callable}` all true, `missing: []` |
| version drift gate | `node scripts/check-substrate-kernel.mjs` | exit 0 — `@finddatatechnology/facet-kernel@0.1.2 (published 0.1.2, source local, ...)` |
| attribution ledger | `node scripts/check-kernel-consumption.mjs` | exit 1 — only `✗ economic: own-implementation` (pre-existing); `✓ work: local-source (consumed via scripts/facet-work-compat.mjs)`; `✓ route set matches the package exports (5: harness, capability, memory, economic, work)` |
| real jobs compat | `node scripts/facet-work-compat.mjs --jobs /Users/chengsishi/finddata/paas/cron-store/jobs.json --out openspec/changes/facet-work-route/notes/compat-jobs-2026-12-10.json --catchup` | `ok:true,total:752,schedule:450,accepted:450,excluded:302,rejected:0`; `acceptedForms {cron:51,every:349,at:50}`; `notes {tzDefaulted:51,anchorFromCreatedAt:0,catchupDeclared:450}`; exit 0 |
| package contents | `npm pack --dry-run` | 26 files / 67.7 kB / unpacked 235.3 kB; includes `src/work.js` (58.6 kB), `src/work-store.js` (21.0 kB), `bin/facet-kernel.mjs`; `dependencies: {}` |
| driver lifecycle | `node bin/facet-kernel.mjs up --root /tmp/facet-driver-root --interval-ms 400` then SIGTERM | `{"event":"up",...,"backend":"sqlite"}` → 2 × `{"event":"tick",...,"triggers":0}` → `{"event":"stopped","signal":"SIGTERM"}`, exit 0, `work.sqlite{,-shm,-wal}` created |
| bare machine | see `notes/bare-machine-2026-12-10.txt` | local tarball install (one package) → declare → 1 tick → `committed/pass` on both acceptance items → `ledgerRows:1` → pause/resume |
| openspec | `cd /Users/chengsishi/finddata/openspec && openspec validate facet-work-route --strict` | `Change 'facet-work-route' is valid`, exit 0 |
| openspec (this worktree's partial spec base) | `cd <worktree> && openspec validate facet-work-route --strict` | valid, exit 0, plus 4 × `ℹ [INFO] ... target spec does not exist` — this worktree ships 447 of the 842 specs, so MODIFIED deltas cannot be checked here; the canonical store has them |
| lint | `biome check <19 touched paths>` | `Checked 19 files … No fixes applied`, no errors/warnings |

## Defects found and fixed during this run (not before)

1. **Store split by runtime.** `backend:"auto"` used to pick by node capability alone, so one process
   on Node 20 and another on Node 22 wrote `work/work.jsonl` and `work/work.sqlite` and each saw zero
   tasks (the bare-machine run reproduced it: `tasks.total:0` while the task existed). Now `auto`
   follows the book already in the root and refuses (`BACKEND_UNAVAILABLE`) instead of starting a
   second empty book. `work-store.js:510` `chooseBackend`, test at `test/facet-work-store.test.mjs:200`.
2. **jsonl book had no on-disk marker** until the first append — the "which book is this root" check
   needs the file to exist on open. `work-store.js` `createJsonl` now creates it.
3. **Dead code / lint:** an unused `lastRun` record (superseded by the inline one), an unused
   `settled` binding, an unused `next` in the tick loop, an unused clock in `releaseSpace`, and one
   unused `req` parameter in a test server — all removed; `biome check` is clean on the touched files.
4. **`CARD_FIELDS`** did not list `principal/actor/tenant/audience` although the ledger reads them —
   the documented "fields the kernel reads" now matches the code.

## Known, not introduced here

- `packages/facet-kernel/src/session-supervise.test.js`: 6 pass / 9 `cancelledByParent`
  ("Promise resolution is still pending…") under node22. Reproduced identically on pristine HEAD
  (`git archive HEAD` → /tmp/head-kernel → same 9 cancellations), so it is a pre-existing
  test-harness/Node interaction, not a regression from this change.
- `scripts/check-kernel-consumption.mjs` exit 1 on `economic: own-implementation` — the route is
  implemented in `lib/credential-resolve.js` with no kernel consumer; untouched by this change.
