# Proposal: bind-snapshot-skip-knobs

## Why

`scripts/make-public-snapshot.mjs` carries **three** skip switches, and they were born at
three different times:

| switch | reads at | born |
|---|---|---|
| `SNAPSHOT_SKIP_LINE_CHECK` | line 81 (release-lines completeness) | 2026-11-10 |
| `SNAPSHOT_SKIP_FRESHNESS_CHECK` | line 109 (behind-main freshness) | 2026-11-12 |
| `SNAPSHOT_SKIP_LINEAGE_CHECK` | line 172 (deployed-baseline lineage) | 2026-11-14 |

The third one was added together with the lineage gate, and **neither caller was updated**:

- `.github/workflows/ci.yml:307` still sets `SNAPSHOT_SKIP_LINE_CHECK` — the *first* switch.
- `scripts/test-snapshot-build-info.mjs:45` still sets `SNAPSHOT_SKIP_LINE_CHECK` too.

So both believed they were skipping the lineage guard and were not. On 2026-11-15
`bf6c33883` made `--deployed-from-pod` the default source, which turned that belief into a
guaranteed failure: a CI runner has no kubeconfig, the gate cannot read
`/app/BUILD-INFO.json`, and "判不出" is a refusal by design (`exit 2`). Measured: every CI
run on 2026-11-15 (runs 43681090511 / 43686746382 / 43690738957 / 43700648942) has

- the `lint → contracts → typecheck → locales → build` job dead at **55 s** on
  `✗ 谱系判不出，切片被拒（判不出不是通过）` — so lint, typecheck, locales and the web
  build never ran in any of them, and
- `unit (shard 7/8)` red on `test-snapshot-build-info.mjs` with the same output,

while the operator's real cut path keeps working (it has a cluster). Two names one letter
apart (`LINE` / `LINEAGE`) is the whole defect: **a switch nobody honours still looks like
a switch**.

## What Changes

1. **`ci.yml`** sets the switch the exporter actually reads (`SNAPSHOT_SKIP_LINEAGE_CHECK`),
   and keeps the other one for what it really covers, with a comment naming each.
2. **`scripts/test-snapshot-build-info.mjs`** sets both, and its header comment stops
   claiming "gitleaks and the release-line guard both skipped" — the lineage guard is a
   third thing and it is skipped for a different reason (no cluster in CI).
3. **`make-public-snapshot.mjs`** prints a `lineage   ⊘ …` line when the guard is skipped,
   naming the switch or flag that skipped it — a skip must not be indistinguishable from a
   pass (the file already does this for `freshness`).
4. **`scripts/test-snapshot-skip-knobs.mjs`** (new): every `SNAPSHOT_SKIP_*` name a caller
   **sets** (workflow `env:` blocks and `spawnSync(… env: {…})` in scripts) must be a name
   the exporter **reads**. It prints the read-set and the set-sites so the mapping is
   readable in the log, and it fails when it can see no population at all (a guard that
   scanned nothing is not a pass). Its blind spot is asserted in the self-test: setting the
   wrong-but-valid switch — this defect — passes the static check, which is why the skip
   line and the behavioural assertion below carry that half.

## Impact

- Affected capability: `release-line-hygiene` (one ADDED requirement)
- Affected files: `ci.yml`, `scripts/make-public-snapshot.mjs`,
  `scripts/test-snapshot-build-info.mjs`, + new `scripts/test-snapshot-skip-knobs.mjs`
- Runtime impact: none. CI impact: the `gates` job stops dying at 55 s, so lint /
  contracts / typecheck / locales / build run for the first time in this branch's history.
- Not in scope: the `unit (shard 6/8)` red (`scripts/test-openspec-archive-hygiene.mjs:48`
  reads `openspec/changes`, which the snapshot excludes) — that is
  `fix-mirror-ci-test-parity`'s requirement `Snapshot exclusions and test read paths must
  agree`, still in flight; and `unit (shard 5/8)`, which names three other sessions'
  fully-ticked-but-unarchived changes.
