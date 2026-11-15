# Design: shard-the-e2e-lane

## Context

- Measured run 43637301859: gates 1906 s, of which `E2E (fast project, offline)` = 1731 s
  (91%). Everything else in gates is ~175 s. Unit is already 8 file-list shards
  (145–275 s each).
- The lane is `workers: 1` + `fullyParallel: false` because the server hosts ONE shared
  agent session. Parallelism must therefore come from **more servers**, i.e. more runners
  — Playwright's `--shard=i/N` on `fullyParallel: false` partitions the FILE list (the
  same invariant as unit's file-list shard: a file's cases stay in order, in one process).
- Per-shard prep measured from the gates job step timings: checkout 4 + setup-node 8 +
  npm ci 24 + web install 7 + facet install 3 + web build 14 (inside `test:e2e`) +
  chromium 66 + dsh bootstrap/link/probe ~30 ≈ **~130 s**, so 4 shards ≈ 4 × (130 +
  433) ≈ 9.4 min wall vs 31.8 min serial.

## Decisions

### D1 — JSON reports per shard, NOT blob + merge-reports

Playwright's sanctioned merge path is the blob reporter + `merge-reports`. Rejected for
this repo, deliberately:

- Blob reports bundle attachments/traces; `trace: on-first-retry` means a flaky round
  ships real traces. The account's artifact storage is ALREADY over the free cap
  (~575 MB / 500 MB — measured 2026-11-14, it made all eight unit shards fail at
  upload). JSON reports are the budget gate's native input today and weigh ~200–500 KB.
- `merge-reports` recomputes a single `stats`; the budget gate's semantics (`observed`,
  per-file reds, ledger) live in the suite tree, which merging reconstructs. Aggregating
  N JSON reports in our own gate keeps ONE parser and lets us print **per-shard
  attribution** ("shard 2: plugins-supply red"), which a merged report cannot.

Cost: a custom aggregator, which is exactly what the two-arm tests pin.

### D2 — The union check reads `--list`, not the reports

The expectation MUST NOT come from the shards themselves (a truncated lane would then
define its own truncated expectation — the same shape as "放行清单为空＝看起来干净跑完").
`npx playwright test --project=fast --list --reporter=json` enumerates from the config
without booting any server; the budget job runs it from the same commit. Both directions
are compared at basename level (the gate already normalizes `spec.file` to basenames —
the first version compared repo-relative paths and marked every file unknown).

Files whose tests are ALL excluded by `grepInvert` (`@smoke`/`@live`) appear in neither
side, so the comparison stays symmetric without a hand-maintained exception list.

### D3 — Shard jobs succeed; the budget job judges

Same shape as today: the e2e step keeps `continue-on-error: true` (reds are judged, not
propagated), so a shard job is green whenever the harness ran, and `e2e-budget`
(`needs: e2e`) is the single job whose red/green is the lane's verdict. If the dsh probe
says the runtime is unusable, the shard fails loudly there (the existing
"E2E could not run" step moves into the shard) — the budget job then also fails by rule 1
(no reports arrived), which keeps "could not run" from ever reading as pass from the
aggregator side either.

### D4 — shard count = 4

1731 s / 4 ≈ 433 s + ~130 s prep ≈ 9.4 min per shard. 8 shards would give 5.8 min wall
for 46 min of runner-minutes; 4 gives 9.4 min for 37.6. The mirror is metered
(~2000 min/month, ~58 min/round today), so total minutes matter almost as much as wall
clock; 4 is the knee. The matrix is a one-line change if evidence moves.

### D5 — What stays in `gates`

Lint, the four drift contracts, typecheck, locale parity, and the web build (attribution:
a named "Build web (e2e seam)" failure beats a shard dying inside its own boot chain).
Each shard rebuilds web inside `npm run test:e2e` — 14 s × 4 redundancy accepted for
independence (no dist artifact transfer, which would add real artifact volume).

## Risks / trade-offs

- **Suite-order residue**: sharding changes cross-file order. Five specs were fixed at
  their source when the suite was made order-independent (recorded in the budget gate
  header); if a file reddens on a shard but passes serially, read the file first —
  the budget count does not change.
- **Runner-minute increase ~10%** for 3.4× wall clock (D4).
- The gate now depends on artifacts arriving; rule 1 turns a storage-quota failure into a
  named failure rather than a warning (unlike `unit-coverage`, whose split check needs no
  artifacts — there the split is checkable without them; here the verdict is not).
- **Operational prerequisite, measured 2026-11-15: this account's artifact storage must be
  under the plan cap, and the quota number GitHub enforces LAGS the real usage by 6–12
  hours.** The first two acceptance runs of this change each had all four shards PASS and
  then fail the aggregate with `Found 0 artifact(s)`: the shard logs read
  `With the provided path, there will be 1 file uploaded` followed by
  `Failed to CreateArtifact: Artifact storage quota has been hit … Usage is recalculated
  every 6-12 hours`. The account held ~2.5 GB against the 500 MB free cap — 1.7 GB of it
  was `fd-wire` uploading the same five connector builds 86 times over a four-day window
  (2026-10-08..11), plus 528 MB of the same pattern in `fd-wire-images`. Keeping the
  newest build per artifact name freed 2.23 GB (private usage now ~68 MB), but the
  enforced number only moves on GitHub's recalculation, so a green run cannot be produced
  on demand inside that window. This is a property of the account, not of the split: the
  budget gate is deliberately loud about it (`no readable e2e report … UNKNOWN without
  it`) rather than judging the shards that arrived.


## Measured before/after (acceptance numbers, 2026-11-15)

From the per-job durations of the two real CI runs — the baseline
(run 43637301859) and the first sharded round (run 43653648318):

| | before | after |
|---|---|---|
| `gates` job | 1906 s (e2e ≈ 1731 s of it) | 77 s |
| e2e wall | serial inside gates | 4 shards, slowest 617 s |
| round wall clock | 31 m 51 s | 11 m 15 s (≈ 2.8×) |
| round runner-minutes | 58.4 | 61.4 (≈ +5%, D4 predicted ~+10%) |

The runner-minute cost is lower than the D4 estimate because unit lanes and
`dsh contracts` were unchanged and the e2e prep redundancy (npm ci ×4) is
smaller than the conservative 130 s/shard figure. Shard durations are uneven
(242 s vs 617 s — `--shard` splits the file list by count, and per-file cost
varies), so the slowest shard, not the mean, sets the e2e wall. Rebalancing
would mean weighting by historical duration; not worth the machinery while the
worst shard is under ten minutes.

Note: that "after" run's aggregate job was red for an environmental reason —
the account-level artifact quota enforces a number it only recomputes every
6–12 hours, so none of the four shard reports arrived — and its 50 s
`e2e-budget` step was a named failure, not a verdict. The wall-clock and
runner-minute figures above come from job durations, so they are unaffected.

### The green round (run 43700648942, `9fce4bc69`)

Reports came back through the quota-proof fallback (all four recovered from
the shard job logs — 273528 / 255826 / 274646 / 259038 bytes) and the gate read
all four:

| | before | green round |
|---|---|---|
| `lint → contracts → typecheck → locales → build` | 1906 s (e2e ≈ 1731 s of it) | 55 s |
| e2e wall | serial inside gates | 4 shards: 256 / 582 / 782 / 550 s |
| round wall clock | 31 m 51 s | 14 m 06 s (≈ 2.3×) |
| round runner-minutes | 58.4 | 64.8 (≈ +11%) |

Every dimension is worse than the first sharded round (11 m 15 s → 14 m 06 s,
61.4 → 64.8 min), and that is the honest reading: the earlier rounds were
leaving the delegation e2e spec after a 400 within seconds, so their shard
durations were a byproduct of failing fast. `--shard` still splits by file
count (256 s vs 782 s), so the slowest shard, not the mean, sets the e2e wall;
weighting by historical duration is not worth the machinery while the worst
shard stays under 13 minutes.

### What this does NOT buy: minutes — and where they are not metered at all

Sharding moved time between dimensions; it did not shrink the metered bill.
At 61.4 runner-minutes per round with the trigger set as-is (every main push +
every PR), the **private mirror's** ~2000 min/month budget is ~32 rounds ≈
1.5 landings/day — the same ceiling as before the split (58.4). But 2026-11-15
read-only verification shows the **public snapshot repo runs the same CI green
on every snapshot push (run 43453914005, 25m29s, e2e lane included) where both
runner minutes and artifact storage are free and unlimited** — so the quota
ceiling and the artifact-storage gate both bind only the private mirror. That
revises D4: the 4-shard knee was derived under "minutes are metered"; on the
public line wall clock is the only cost, and more shards (8 ≈ 5 min wall for
+2.6 min/round) become the right shape there. The metered private mirror
keeps its role for on-demand gates on un-published work. If landing volume on
the mirror grows, the levers are, in order of value:

1. **Path filters / doc-only skip** — a `.md`-only landing paying 61 minutes is
   the cheapest waste to remove (`paths-ignore` on the workflow or a cheap
   early job that the rest `needs`).
2. **Faster unit shards** — unit is 1556 s of the round's 2008 s of e2e+unit
   compute; it is already 8-way split, so the lever is flaky-test removal, not
   more shards.
3. **More e2e shards** — 8 shards ≈ +2.6 runner-minutes per round for −5 min
   wall clock; only worth it when the wall clock (not the bill) is the pain.

Not pursued after measuring (2026-11-15): per-shard prep is only 82 s (npm ci
26 s, dsh bootstrap 6 s warm, Playwright 23 s), so caching prep saves ≤ 2
runner-minutes per round — below the noise; duration-weighted file lists would
rebalance the 242 s/617 s shard skew but move zero minutes and add a
regenerate-on-lane-change tax (the union check would catch a stale map, which
is exactly the tax).
