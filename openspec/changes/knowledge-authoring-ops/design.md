# Design

## Context

See `proposal.md` — Why. Current state that constrains the design:

- The bundle's Markdown is the source of truth and the SQLite `knowledge_pages` index is rebuilt from it (`knowledge-store.js`, `knowledge-wiki-okf`).
- Authoring writes are one concept at a time (`POST/PUT /api/knowledge/pages/:id`), and publishing copies one concept into the shared directory.
- Retrieval is one process-wide search (`documents-search.js` + `server/library-mcp.js`) and has no usage ledger.
- Backup already has a deterministic archive codec (`knowledge-bundle-io.js`, `knowledge-portability`), used by the manual export/import routes.
- The workspace UI is a Markdown textarea + preview; there is no multi-select bulk surface.

## Goals / Non-Goals

- **Goals**: safe bulk publish/status/tag/review with a per-item report; an honest metrics read model; a runnable backup + restore drill that verifies checksum and concept count, then uploads offsite when S3 is configured.
- **Non-Goals**: block editor, real-time collaboration; CronJob scheduling (deployment glue, left open); new retrieval ranking behavior; changing the archive format.

## Decisions

### D1 — Bulk operations are per-item, not a transaction

`POST /api/knowledge/bulk` accepts `{ ids, action, status?, superseded_by?, tags? }` with four actions: `publish`, `status`, `tags`, `review`. Each id is attempted independently; a failed id never rolls back or aborts the others. The response is HTTP 200 with `{ total, succeeded, failed, results:[{id, ok, error?}] }`.

Rationale: the bundle spans many files and the shared copy is another directory; there is no meaningful cross-file transaction. A partial success is real, and a per-item report is what lets the caller retry exactly the failed ids. Request-shape errors (unknown action, invalid status, non-string tags, missing human actor for `review`) are refused at the door with 400/401 before any write.

Alternatives: all-or-nothing prevalidation — rejected because one stale id would block a legitimate bulk publish; silently skipping failures — rejected because it hides partial success.

### D2 — Metrics derive from the bundle read model plus two append-only ledgers

`GET /api/knowledge/metrics` returns:

- pages: total / own / shared, by computed trust tier, by status;
- review: reviewed / unreviewed and latency (average/median hours from `generated.at` to the latest current verification);
- search: total searches, searches with at least one concept hit, citation rate;
- attestations: latest verdict per concept and total failed runs.

Search usage needs a ledger that did not exist. Migration 146 adds `knowledge_search_events` (renumbered from 145 on merge with main); only the real agent-facing search (`search_library` in `server/library-mcp.js`) writes it, so the evaluation harness and scripts do not pollute the number. Citation rate is defined as "searches that returned at least one concept hit / all recorded searches"; it is a retrieval-citation proxy, not a claim that the final answer cited the page. The ledger is capped at 10k rows.

### D3 — Backup script is one command with an inline restore drill

`scripts/knowledge-backup.mjs` exports the bundle with the existing deterministic codec, imports it into a fresh scratch directory, verifies the restored concept count against the source bundle, writes the archive + manifest, then re-reads the written archive and verifies its SHA-256. Any mismatch exits non-zero and writes no manifest.

The object-storage upload runs after the drill succeeds, and only when the S3 env (`KNOWLEDGE_S3_*`, falling back to the deployment's `CUSTODY_S3_*`/`MEETING_RECORDING_*`) is configured; unconfigured is an explicit local-only no-op and an upload failure exits non-zero. CronJob scheduling remains deployment glue — the command is idempotent and safe to schedule.

### D4 — Editor upgrade: save state and bulk UI shipped, link autocomplete deferred

Markdown remains the truth; no block editor. The multi-select bulk UI, the metrics dashboard, and a visible editor save state are shipped. Link autocomplete in the Markdown editor is not built (the existing link picker + datalist covers insertion), and it stays an open task because the proposal and spec both include it.

## Risks / Trade-offs

- **Bulk rebuild cost** — each status/tag/review item rebuilds the index. Acceptable for the current bundle size; batching the rebuild is a later optimization if bulk sets grow.
- **Citation proxy** — the metric only proves a search returned a concept, not that the answer cited it. The field is named and documented as such; no fabricated answer-level citation tracking.
- **Partial success** — callers must read `results`, not just the HTTP status. The report shape is the contract.
- **Backup scope** — the local archive is uploaded offsite when S3 is configured; a disk-local backup alone is not offsite protection.

## Migration Plan

1. Migration 146 adds the search ledger; it is additive and a no-op on re-run.
2. Bulk and metrics routes are additive; existing single-page routes are unchanged.
3. The backup script is opt-in; no startup wiring changes.
4. Rollback: drop the two routes and the ledger table; bundle files are untouched.
