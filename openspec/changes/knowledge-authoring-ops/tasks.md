# Tasks

## 1. Bulk operations (backend)

- [x] 1.1 Add `POST /api/knowledge/bulk` with actions `publish`, `status`, `tags`, and `review`, validating request shape before any write (unknown action / invalid status / non-array tags / non-human review actor).
- [x] 1.2 Implement per-item execution: every id is attempted independently, failures are reported with their reason, and no failure rolls back the items that succeeded.
- [x] 1.3 Verify a mixed batch (valid ids + a missing id) returns HTTP 200, applies the valid items, and names the missing one; verify tag replacement and review trust elevation.

## 2. Knowledge metrics (backend)

- [x] 2.1 Add migration 145 `knowledge_search_events` and record a search only from the real library search surface (bounded to 10k rows).
- [x] 2.2 Add `GET /api/knowledge/metrics` aggregating pages by trust/status, own vs shared, review latency, search usage/citation rate, and failed attestations.
- [x] 2.3 Verify the metrics endpoint against a seeded bundle: exact page counts, trust/status tallies, one review-latency sample, `0/2` search citation rate, and a failed attestation.

## 3. Backup and restore drill

- [x] 3.1 Add `scripts/knowledge-backup.mjs`: export the bundle, restore into a scratch directory, verify checksum + concept count, write archive + manifest.
- [x] 3.2 Verify with a small fixture (two concepts plus reserved `index.md`) that the archive checksum matches and the manifest concept count is correct; verify a missing bundle fails.
- [x] 3.3 Upload the drilled archive + manifest to object storage (RustFS/S3) when `KNOWLEDGE_S3_*` (falling back to `CUSTODY_S3_*`/`MEETING_RECORDING_*`) is configured, under `knowledge-backup/<yyyy-mm-dd>/`; unconfigured stays local-only (explicit no-op) and upload failure exits non-zero.
- [x] 3.4 Schedule the backup (CronJob/deployment glue) — `fd-infra-deploy` CronJob `knowledge-backup` (branch `feat/knowledge-backup-cron`) runs the drill daily over each cell's `/data/cells/<cell>/data/knowledge` bundle and uploads through `KNOWLEDGE_S3_*` mapped from the existing RustFS config/secret. Deployment is pending a platform image that ships `scripts/knowledge-backup.mjs` (the CronJob exits 0 with SKIP until that image tag is bumped).

## 4. Authoring UI

- [x] 4.1 Visible editor save state (dirty "未保存" vs saved "已保存"), derived from draft vs the loaded page; Markdown stays the truth, no block editor.
  - [ ] 4.1a Link autocomplete in the Markdown editor — deferred (optional in the time-boxed scope; the existing link picker + datalist already covers insertion).
- [x] 4.2 Multi-select bulk UI (publish / status / tags / review) with the per-item report surfaced and failed ids kept selected for retry.
- [x] 4.3 Knowledge metrics dashboard consuming `/api/knowledge/metrics` (pages by trust/status, own vs shared, review latency, search usage/citation rate, failed attestations).

## 5. Verification

- [x] 5.1 Run the affected single-file tests: `test/knowledge-authoring-ops.test.mjs`, `test/knowledge-backup.test.mjs`, plus existing `scripts/test-knowledge-{store,sharing,attest,mcp}.mjs`.
- [x] 5.1b UI bulk-report summary test (`scripts/test-knowledge-bulk.mjs`) 2/2 pass; `check-locales` all 5 locales OK; `design-lint --changed` no new violations.
- [ ] 5.2 Deploy and run live acceptance in a real cell (bulk actions, metrics page, backup against the deployed bundle).
- [ ] 5.3 Archive the change after UI and deployment work completes.
