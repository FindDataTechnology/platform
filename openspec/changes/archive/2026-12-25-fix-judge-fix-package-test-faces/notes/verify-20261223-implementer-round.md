# Implementer round — fix-judge-fix-package-test-faces

- at: 2026-12-23 (Asia/Shanghai) · byRole: implementer · task `bl-fix-judge-fix-package-test-faces`
- branch: `drive/fix-judge-fix-package-test-faces`
- tree HEAD: `f5728b69502e27ae9de1ff0a91c648655f14885b`
- delivery commit for this change: `ae29f98db0` — feature blobs for
  `scripts/lib/judge-fix.mjs`, `scripts/lib/judge-fix.test.mjs`,
  `fd-payments/test/judge-fix-faces.test.mjs`, `scripts/tide-run-backlog.mjs`
  are SAME as HEAD (`git show <sha>:<file> | git hash-object --stdin` vs `git hash-object <file>`).
- verdict: implementation complete and locally green; gate remains **unknown on `ci` only**.

## Acceptance (reproducible, rc=0)

```
$ sh openspec/changes/fix-judge-fix-package-test-faces/notes/evidence-20261223/run-acceptance.sh | tail -2
TASK CHECKS: 17 pass / 0 fail
EXTRA CHECKS: 4 pass / 0 fail
```

The probe feeds the real 17,464-line `--log-failed` of run 49508400227 and asserts exactly
the 4 real `· FAIL` files (`fd-payments/test/credential-boundary.test.mjs`,
`scripts/test-market-revenue-share.mjs`, `scripts/test-market-unlined.mjs`,
`scripts/test-pack-badge.mjs`), plus warning-only `file:///` exclusion, `· OVER-BUDGET`
exclusion, `· TIMEOUT` inclusion, `.tsx/.jsx` full-extension retention, and a real
`notes/delivery-skipped.md` write.

Cross-check on every real log kept under the change (21 logs containing `· FAIL|TIMEOUT`):
`failingFilesFromLog` output == the `· FAIL|TIMEOUT` summary set, 0 mismatch / 0 extra
(3 local plain `node --test` logs additionally emit `✖ <file>` lines for their own failing
file, which is the intended emitter, not a false positive).

## Affected unit suites (this machine, single files)

| suite | command | result |
| --- | --- | --- |
| judge-fix pure planner/extractor | `node --test scripts/lib/judge-fix.test.mjs` | 24 pass / 0 fail |
| package-scoped faces (`fd-payments/test/`) | `node --test fd-payments/test/judge-fix-faces.test.mjs` | 10 pass / 0 fail |
| collector gates (real processes) | `node --test scripts/test-collector-gates.mjs` | 61 pass / 0 fail |
| unit-shard coverage (new file is in lane) | `node --test scripts/test-unit-shard-coverage.mjs` | 8 pass / 0 fail |
| tide CI/commit/merge suites | `node --test scripts/test-tide-ci-reader-judge-tree.mjs scripts/test-tide-ci-reader-tiering.mjs scripts/test-tide-commit-during-merge.mjs` | 44 pass / 0 fail |

## Gates

```
$ openspec validate fix-judge-fix-package-test-faces --strict
Change 'fix-judge-fix-package-test-faces' is valid            # rc=0

$ node scripts/check-no-workspace-absolute.mjs
check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 32 documented exemption(s)   # rc=0

$ node_modules/.bin/biome check scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs fd-payments/test/judge-fix-faces.test.mjs scripts/tide-run-backlog.mjs
Checked 4 files in 317ms. No fixes applied.                   # rc=0
```

`tasks.md`: 5/5 checked (`- [x]` × 5, `- [ ]` × 0). No task line needed a change: every
named behavior was re-run in this round and matched the line's stated output.

## Blocking facts (verification chain, not the code)

1. **Lane branch on the remote is not this change's line.**
   `git ls-remote gitee refs/heads/drive/fix-judge-fix-package-test-faces` → `9a82c2662f1ae815c23ad236a48a1907baa0140d`,
   which is the 2026-12-16 `satellite-repo-dispatch` delivery (also mirrored under
   `refs/heads/tide-quarantine/satellite-repo-dispatch-9a82c2662f-20261221`).
   This delivery (`ae29f98db0`) and HEAD (`f5728b695`) are not ancestors of it, so the
   by-design non-force push cannot advance it; `git merge-base HEAD origin/drive/...` = `8910950192`.
2. **No CI run exists for the current tree.** Public repo:
   `gh run list --repo FindDataTechnology/platform --commit f5728b69502e27ae9de1ff0a91c648655f14885b` → `[]`;
   same for pushed base `363e53fbdb`. Latest public runs are for `ee5d5b7f` (main snapshot).
   The gate's own event says: `ci: unknown — no CI run for commit f5728b695 yet (nor for its pushed base 363e53fbd)`.
3. **The delivery-side ledger events for this card are absent.** PG `task_events`:
   `task.delivery_skipped` global count = 0; for this task, all `kind LIKE 'task.delivery%'` = 0 rows,
   even though the delivery commit message lists 49 skipped paths. The 2.1 code is present in
   this branch but not on `origin/main` (`git show origin/main:scripts/tide-run-backlog.mjs | grep -c delivery_skipped` = 0),
   so the running pump (launched from the shared `origin/main` worktree) does not load it yet.
   This is a wiring-timing fact to confirm after merge/restart, not a local red test.
4. **The change is not on main.** `git merge-base --is-ancestor f5728b695 origin/main` rc=1;
   same for `ae29f98db0`. `openspec/changes/fix-judge-fix-package-test-faces/` is absent from `origin/main`.

## Release condition

- Steward/dispatch fixes the lane ref (or lands the delivery onto main via the authorized path),
  then the public repo projects a run for that commit and CI is green;
- re-run `node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces --role verifier --db ~/.facet/tide.db`;
- then `tide admit --change fix-judge-fix-package-test-faces` (currently: missing
  `bl-fix-judge-fix-package-test-faces:gate`, `bl-fix-judge-fix-package-test-faces--verify:verify`).

## Why no source edit this round

The change's source and tests are already in the tree and in the pushed delivery commit
(`ae29f98db0`), with feature blobs identical to HEAD. Every named acceptance probe and
affected suite is green on real inputs. The remaining failure is the judge's visibility
(lane ref + CI projection), not a code defect; inventing an unrelated edit would widen
the diff without turning any red green.
