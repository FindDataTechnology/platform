# Tasks

## 1. Bulk operations (backend)

- [x] 1.1 Add `POST /api/knowledge/bulk` with actions `publish`, `status`, `tags`, and `review`, validating request shape before any write (unknown action / invalid status / non-array tags / non-human review actor).
- [x] 1.2 Implement per-item execution: every id is attempted independently, failures are reported with their reason, and no failure rolls back the items that succeeded.
- [x] 1.3 Verify a mixed batch (valid ids + a missing id) returns HTTP 200, applies the valid items, and names the missing one; verify tag replacement and review trust elevation.

## 2. Knowledge metrics (backend)

- [x] 2.1 Add migration 146 `knowledge_search_events` (renumbered from 145 on merge: main took 145 for `bot_channels.owner_email`) and record a search only from the real library search surface (bounded to 10k rows).
- [x] 2.2 Add `GET /api/knowledge/metrics` aggregating pages by trust/status, own vs shared, review latency, search usage/citation rate, and failed attestations.
- [x] 2.3 Verify the metrics endpoint against a seeded bundle: exact page counts, trust/status tallies, one review-latency sample, `0/2` search citation rate, and a failed attestation.

## 3. Backup and restore drill

- [x] 3.1 Add `scripts/knowledge-backup.mjs`: export the bundle, restore into a scratch directory, verify checksum + concept count, write archive + manifest.
- [x] 3.2 Verify with a small fixture (two concepts plus reserved `index.md`) that the archive checksum matches and the manifest concept count is correct; verify a missing bundle fails.
- [x] 3.3 Upload the drilled archive + manifest to object storage (RustFS/S3) when `KNOWLEDGE_S3_*` (falling back to `CUSTODY_S3_*`/`MEETING_RECORDING_*`) is configured, under `knowledge-backup/<yyyy-mm-dd>/`; unconfigured stays local-only (explicit no-op) and upload failure exits non-zero.
- [ ] 3.4 Schedule the backup (CronJob/deployment glue) — the CronJob exists only on `fd-infra-deploy` branch `feat/knowledge-backup-cron`, which is NOT merged to `origin/main` (verified 2026-12-02: no `knowledge-backup` CronJob on deploy main), so no backup runs on a schedule yet. The platform image now ships `scripts/knowledge-backup.mjs` (`sha-c350fd7`), so merging that branch is the remaining step.

## 4. Authoring UI

- [x] 4.1 Visible editor save state (dirty "未保存" vs saved "已保存"), derived from draft vs the loaded page; Markdown stays the truth, no block editor.
  - [ ] 4.1a Link autocomplete in the Markdown editor — NOT done. The proposal lists it as part of the editor upgrade ("a Markdown editor with link autocomplete and save-state") and the `knowledge-authoring-tools` spec has a link-autocomplete scenario, so it is not treated as optional and stays unchecked.
- [x] 4.2 Multi-select bulk UI (publish / status / tags / review) with the per-item report surfaced and failed ids kept selected for retry.
- [x] 4.3 Knowledge metrics dashboard consuming `/api/knowledge/metrics` (pages by trust/status, own vs shared, review latency, search usage/citation rate, failed attestations).

## 5. Verification

- [x] 5.1 Run the affected single-file tests: `test/knowledge-authoring-ops.test.mjs`, `test/knowledge-backup.test.mjs`, plus existing `scripts/test-knowledge-{store,sharing,attest,mcp}.mjs`.
- [x] 5.1b UI bulk-report summary test (`scripts/test-knowledge-bulk.mjs`) 2/2 pass; `check-locales` all 5 locales OK; `design-lint --changed` no new violations.
- [x] 5.2 Deploy and run live acceptance in a real cell (bulk actions, metrics page, backup against the deployed bundle). Evidence 2026-12-02: pod `platform-7cfc4c7496-tmfxd` runs image `sha-c350fd7` (BUILD-INFO base `40029a189`); as admin `aloadtree@gmail.com` the bulk UI reported per-item results for status (3/3), tags (2/2), review (2/2), publish (2/2, creating 2 shared copies); the metrics panel showed real numbers (258 pages / 256 own / 2 shared, trust `human-reviewed 7 · unverified 251`, status, review latency median 0h / avg 8.9h over 5 samples, failed attestations 0, search honestly "暂无数据"); live cell migration reached v146 with `knowledge_search_events`; the backup drill ran in-pod over the 256-concept bundle with checksum match and uploaded archive+manifest offsite to `knowledge-backup/2026-12-02/`.
- [ ] 5.3 Archive the change after UI and deployment work completes.
