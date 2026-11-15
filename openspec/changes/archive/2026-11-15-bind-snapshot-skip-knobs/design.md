# Design: bind-snapshot-skip-knobs

## D1 — Fix the callers, do not merge the switches

The tempting fix is "one name for all skips". Rejected: the three guards answer different
questions, and an operator reproducing an old tag genuinely wants to skip freshness while
still refusing an incomplete release base. Merging them makes the coarse switch the only
one, which is how a guard becomes decorative again — the exact failure this change is about.

What is added instead is a **binding check**: the set of names callers use must be a subset
of the set of names the exporter reads. That catches typos and stale renames.

**It cannot catch this particular defect, and saying it could would repeat the mistake in a
new place.** `SNAPSHOT_SKIP_LINE_CHECK` and `SNAPSHOT_SKIP_LINEAGE_CHECK` are *both* read by
the exporter, so a caller that set the wrong-but-valid one satisfies "sets ⊆ reads". Intent
is not in the text. Two things cover that half instead, and both are behavioural:

- the exporter prints `lineage   ⊘ 跳过：<switch>` whenever the guard is skipped, so a
  caller that thinks it skipped the guard but did not produces a *different* log — or, as
  happened, a hard exit 2 at 55 s;
- `test-snapshot-build-info.mjs` asserts that line appears in the run it drives, so the
  caller/guard pairing is pinned by behaviour rather than by name equality.

The self-test carries an explicit assertion for the blind spot, so the next reader cannot
mistake this gate for more than it is.

## D2 — The skip must print, and print *why*

`freshness ⊘ no origin/main in this checkout — skipped (offline clone?)` already exists.
The lineage guard gets the same treatment:

```
lineage   ⊘ 跳过：SNAPSHOT_SKIP_LINEAGE_CHECK=1 —— 不比对「线上在跑什么」
            （本步骤只产 dist-opensource/ 下的临时树，不推送；真出片走 check-deploy-lineage）
```

Two facts go into the line on purpose: which switch did it, and what the caller is
therefore *not* checking. A bare `skipped` line reads like a pass to anyone scanning logs
for reds; this repo has been bitten by that shape more than once
(`health` being a cached comparison, `--only` silently narrowing the population, a manual
job washing a scheduled failure green).

## D3 — The binding guard reads sources, not env

There is no shared constant across YAML and JS, so the guard is a source-level one:

- **read set**: `process.env.(SNAPSHOT_[A-Z_]+)` inside `scripts/make-public-snapshot.mjs`
- **set sites**: `^\s*(SNAPSHOT_[A-Z_]+):` in `.github/workflows/*.yml`, plus
  `(SNAPSHOT_[A-Z_]+)\s*:\s*["']` in `scripts/*.mjs` (the `spawnSync(… env: {…})` shape)

Assertion: `set ⊆ read`. Failure names both sides:

```
ci.yml 设了 SNAPSHOT_SKIP_LINE_CHECK：脚本根本不读这个名字
  脚本读的是：SNAPSHOT_SKIP_LINE_CHECK, SNAPSHOT_SKIP_FRESHNESS_CHECK, SNAPSHOT_SKIP_LINEAGE_CHECK
  处置：设脚本读的那个名字；或给脚本加这个开关（一个「没人认的开关」仍然是开关的样子）
```

Non-vacuity: the guard also fails when it finds fewer than one read name or fewer than two
set sites — "I scanned nothing" must not read as "everything agrees". Both directions are
in `--self-test` fixtures, so the red path is provable offline.

## D4 — Why not just delete the CI step

Deleting it would remove the forbidden-pattern scan (the only thing standing between an
internal name and a public commit) to avoid a lineage guard that legitimately does not
apply there. The step's *purpose* is the publish-surface scan; lineage is collateral. So the
step stays and the switch finally binds.

## Residual risk

CI now never exercises the lineage guard. That is correct — it cannot (no cluster), and
"判不出" is by design a refusal — but it means a regression in
`check-snapshot-base-lineage.mjs` would surface only at a real cut. `check-deploy-lineage.mjs`
plus the operator runbook keep that path; this change does not weaken it.
