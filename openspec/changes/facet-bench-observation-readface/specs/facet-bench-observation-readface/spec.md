# Spec Delta — facet-bench-observation-readface

## Purpose

Add a visible, user-facing unified observation panel to the FACET observability dashboard, backed directly by the kernel bench_obs API through the thin client, and make legacy historical snapshot reconciliation explicit and reproducible. Existing `/api/tide/eval` default behavior and legacy writes remain unchanged.

## ADDED Requirements

### Requirement: Unified observation HTTP read face

FACET SHALL expose `GET /api/tide/observation?days=N` behind the existing Tide read-face auth/CORS seam. It MUST use the thin `BenchObsClient` (no DB access, no local formulas), request only complete Asia/Shanghai days ending yesterday, and fail closed (`available:false` + named gap) on upstream/contract errors. Response MUST include `schema`, `backend`, `range`, `catalog_digests`, `definitions`, `days`, `snapshot_count`, and `switch`.

#### Scenario: complete-day window
- **WHEN** `GET /api/tide/observation?days=7` is called on 2026-12-28 Asia/Shanghai
- **THEN** `range` is `{days:7, from:"2026-12-21", to:"2026-12-27"}` and today's partial bucket is never requested

#### Scenario: fail-closed upstream failure
- **WHEN** the unified API refuses connection or violates the snapshot contract
- **THEN** the route returns `ok:false`, `available:false`, empty `days`, and a non-empty `gaps` array; it does not synthesize zero values or call legacy formulas

#### Scenario: unknown auth is rejected
- **WHEN** `resolveUser(req)` returns null
- **THEN** the route answers HTTP 401

### Requirement: Visible unified observation panel

`facet/web/public/observability.html` SHALL render a `统一观测 · bench_obs` section that fetches `api/tide/observation?days=7`, shows source/digest, range, snapshot count, nine canonical Tide/retro metric latest cards, and a by-day table. Null or `no_denominator` values MUST render as `—` (never 0). Errors and gaps MUST render explicitly in `#obserr` / table placeholder. The panel MUST refresh on load and every 60 seconds.

#### Scenario: panel shows latest complete day values
- **WHEN** the API responds with available snapshots for `2026-12-27`
- **THEN** the panel paints nine metric cards from that day's `values` and a row for each returned bucket, and `#obserr` is empty

#### Scenario: unavailable state is honest
- **WHEN** the API returns `available:false` with gap `bench_obs_unavailable`
- **THEN** the source pill shows `unavailable`, no cards are painted, and the table placeholder + error show the gap detail

### Requirement: Local credential fallback without weakening hosted env

`lib/bench-obs-client.js` SHALL construct clients from explicit environment variables first and MAY fall back to `BENCH_OBS_CONFIG_FILE` or `~/.facet/bench-obs.json` for local development. Malformed or missing local config MUST be ignored; hosted deployments must continue to work via env alone.

#### Scenario: env overrides local file
- **WHEN** `BENCH_OBS_GATEWAY_SECRET` is set in env and a local config file has another secret
- **THEN** the constructed client sends the env secret

### Requirement: Reproducible legacy historical snapshot backfill

`scripts/tide-eval-backfill.mjs` SHALL recompute selected legacy historical day buckets using `lib/tide-eval-v2.js` (no duplicated formula), write only `--from..--to` buckets (unless `--dry-run`), mirror to local sqlite unless `--no-mirror`, and reject ranges older than the 31-day computation cap. Full-overlap dual-run after backfilling 2026-12-16..2026-12-17 SHALL be 108/108 matched with `passed=true`.

#### Scenario: backfill two stale buckets and pass full dual-run
- **WHEN** `node scripts/tide-eval-backfill.mjs --from 2026-12-16 --to 2026-12-17` runs against local Tide PG
- **THEN** exactly those two buckets are rewritten in `tide_eval_v2_snapshots`, and `bench-obs-dual-run.mjs --from 2026-12-16 --to 2026-12-27` reports 108 matched / 0 mismatched / passed true