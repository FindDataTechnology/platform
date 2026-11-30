# Tasks

## 1. OKF bundle foundation

- [x] 1.1 Implement an OKF parse/serialize module (frontmatter round-trip, unknown-key preservation, `index.md`/`log.md` reserved, relative and leading-`/` path resolution) and verify with unit tests including a v0.2 fixture round-trip.
- [x] 1.2 Implement the bundle store with atomic writes (temp file + rename), lazy directory creation, and a serialized per-bundle write queue; verify concurrent writes leave a valid parseable bundle and no partial file.
- [x] 1.3 Add SQLite migrations for `knowledge_pages`, `knowledge_links`, `knowledge_fts` (unicode61 + trigram), and a concept vector table; verify migration applies to an existing DB and is a no-op on re-run.
- [x] 1.4 Implement index build/rebuild from Markdown (pages, links/backlinks, FTS, optional vectors) and verify deleting all derived rows then restarting reconstructs the same page and backlink sets.
- [x] 1.5 Implement trust-tier derivation (`unverified`/`machine-confirmed`/`human-reviewed`, current = `verified.at >= generated.at`, actor schemes) and verify with unit tests for the rewrite-drops-tier case and the bare-mapping event form.
- [x] 1.6 Implement lifecycle/staleness evaluation (`draft`/`stable`/`deprecated`, `superseded_by`, `stale_after`) and verify unknown status is treated as not-stable and stale is flagged but returned.

## 2. Source projections

- [x] 2.1 Project `ready` documents as `Source` concepts on ingest/startup without copying extracted text; verify a document appears as a concept exactly once and re-ingest does not duplicate it.
- [x] 2.2 Reconcile projections on document deletion and startup orphans (deprecate or remove); verify a deleted document is no longer presented as a current source.
- [x] 2.3 Document the projection mapping in `docs/` and verify the documented id rule matches a real ingested document.

## 3. Structure-aware retrieval

- [x] 3.1 Add a knowledge adapter to `documents-search.js` (concept title/body lexical + optional vector legs) and verify concept hits carry id, title, type, status, trust tier, and snippet while document hits keep their existing shape.
- [x] 3.2 Add one-hop link/backlink expansion with a documented bound; verify linked concepts appear as expansions and the bound is enforced.
- [x] 3.3 Apply lifecycle and trust priors (deprecated resolves to `superseded_by`, stale down-ranked, trust as tie-breaker) and verify human-reviewed outranks unverified on a comparable match, and an explicit filter still returns deprecated.
- [x] 3.4 Verify CJK concept search routes through trigram (sub-phrase) and short queries still fall back correctly; include a regression test for a 2-character CJK query.
- [x] 3.5 Verify search works with no embedding provider and reports a non-vector rung.

## 4. Agent tool surface

- [x] 4.1 Extend the library MCP server with `read_page` and `link_pages`; verify read returns frontmatter, trust metadata, backlinks, and body, and link add/remove keeps backlinks consistent.
- [x] 4.2 Implement `write_page` stamping `generated.by` and `status: draft` for new pages; verify an agent-supplied `human:` verification is refused with a specific error.
- [x] 4.3 Implement `verify_page` requiring a human identity; verify an agent/process identity is refused and no event is written, and a human call appends `human:<id>`.
- [x] 4.4 Enforce the turn project boundary on all knowledge tools and knowledge search hits; verify an out-of-boundary concept answers as non-existent with no metadata leak.
- [x] 4.5 Update the MCP tool roster documentation and verify the documented names match `tools/list`.

## 5. Authoring workspace

- [x] 5.1 Build the `/knowledge` wiki workspace (space-grouped concept list, concept view/editor, create/rename/delete, deep links) while preserving upload, document list, status, and collections; verify each affordance still works in the browser.
- [x] 5.2 Implement house types and templates (`Tutorial`, `Howto`, `Reference`, `Explanation`, `Decision`, `Note`, `MOC`, `Source`) with frontmatter seeding; verify a new `Decision` is seeded with `type`, `status: draft`, and `generated`, and an imported unknown type renders as generic.
- [x] 5.3 Implement link insertion/autocomplete, unresolved-link rendering, and a backlinks panel; verify selecting a concept inserts a standard link and a missing target is distinguishable and offers creation.
- [x] 5.4 Implement the human review workflow and queue (computed tier display, review action appends `human:<id>`, no direct tier editing); verify an agent rewrite returns the concept to the queue.
- [x] 5.5 Implement lifecycle controls (`status` transitions, `superseded_by` selector) and freshness controls (set/clear `stale_after`, clearing removes the key); verify deprecated keeps the file readable and links resolve.
- [x] 5.6 Verify the workspace has no question/answer interface and that document and concept start-conversation handoffs still work.

## 6. Health and lint

- [x] 6.1 Implement `knowledge-lint.js` producing errors (missing `type`, unparseable frontmatter) and warnings (missing `description`, unresolved link, orphan, stale, unreviewed agent page, deprecated without `superseded_by`) from bundle + index; verify each rule with a fixture.
- [x] 6.2 Wire lint into the write path (errors surfaced or refused, warnings non-blocking) and verify a missing `type` write is refused or reported and a missing `description` saves with a warning.
- [x] 6.3 Add a lint CLI with exit codes (errors nonzero; warnings threshold) and verify a broken bundle exits nonzero naming the file while a warning-only bundle under threshold exits zero.
- [x] 6.4 Add the health view to the workspace with navigation to affected concepts and an explicit degraded state; verify selecting a reported concept opens it.

## 7. Docs import (dogfood)

- [x] 7.1 Implement the docs import CLI mapping `docs/`, `CONTEXT.md`, and ADR files to house types, idempotent by source path in `sources[]`; verify a second run changes nothing.
- [x] 7.2 Run the import against this repo's `openspec/specs`, `docs/adr`, and `CONTEXT.md`; verify the resulting bundle lints with zero errors and the health report is explainable.

## 8. Integration verification

- [x] 8.1 Run the full affected test set locally (knowledge store, search, tools, lint) and verify green.
- [x] 8.2 Deploy the image and verify in a live cell: create a concept, link it, have the agent write a draft, human-review it, confirm the badge, search for it, and confirm the answer cites the concept id.
- [x] 8.3 Verify rollback: dropping derived tables and removing the bundle usage leaves the existing document library fully functional.

## Workflow follow-up

- Archive the change after review and production verification.
- Open follow-up changes for the 永忆 promotion bridge, Attested Computation, multi-tenant packaging, and public bundle export.
