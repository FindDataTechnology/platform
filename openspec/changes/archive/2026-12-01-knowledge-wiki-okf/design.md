# Design

## Context

See `proposal.md` — Why. Current state that constrains the design:

- The library stores documents and extracted text in SQLite (`documents`, `doc_index`) and indexes chunks into FTS5 (unicode61 + trigram) with an optional vector rung fused by RRF (`documents-search.js`, `library-semantic-rung`). It has no authoring, links, or trust model.
- The agent sees the library through one in-process MCP server with four read tools (`server/library-mcp.js`), bounded by the turn's project attribution.
- `fd-memory` already emits OKF v0.2-compatible Markdown pages (`src/okf.ts`), so the format is not new to the workspace.
- The platform ships as a single process with `PLATFORM_DATA_DIR`; the desktop build must not require a sidecar, and every optional dependency degrades gracefully.

## Goals / Non-Goals

- **Goals**: one OKF bundle as the durable knowledge truth; a derived index sufficient for structure-aware retrieval; authoring and human review in the existing `/knowledge` route; agent tooling that writes drafts and cannot self-certify; health/lint that fails CI.
- **Non-goals**: Attested Computation execution (a later change; the format fields are tolerated but not implemented); multi-tenant product packaging; replacing the SQLite document store; a block editor; real-time collaborative editing.

## Decisions

### D1 — OKF v0.3 Markdown is the source of truth; SQLite is rebuildable

Store concepts as `PLATFORM_DATA_DIR/knowledge/<space>/<concept>.md`. Derive `knowledge_pages`, `knowledge_links`, `knowledge_fts`, and vector rows; deleting those tables and restarting rebuilds them from files.

Alternatives: (a) store pages as SQLite rows like documents — simpler writes, but loses portability/export and diverges from `fd-memory`; (b) reuse `documents` — conflates binary sources with authored knowledge. Rejected.

Consequence: all writes go through one module that parses/serializes OKF, writes atomically (temp file + rename), and then updates the derived index. Preserve unknown frontmatter keys on round-trip.

### D2 — Concept identity, links, and reserved files

Concept id is the bundle-relative path minus `.md`. Links are standard Markdown links; a relative path resolves from the linking file, an absolute path from the bundle root. `index.md` and `log.md` are reserved (progressive-disclosure map and change history) and are not concepts. Backlinks are derived from parsed links, not stored in frontmatter.

Alternative: `[[wikilinks]]` — friendlier to type but not readable by standard tools and not part of OKF. Rejected; the editor may offer `[[`-style autocomplete that inserts a standard link.

### D3 — Trust tier is computed from current verification events

Store `generated {by, at}` and `verified [{by, at}]`. Compute the tier at read time: no current event → `unverified`; current non-human events only → `machine-confirmed`; a current `human:` event → `human-reviewed`. "Current" means `verified.at >= generated.at`. Never store the tier.

Actor convention: `human:<id>`, `team:<id>`, `process:<id>`, `<producer>/<version>`. Only `human:` yields `human-reviewed`.

Consequence: an agent rewrite bumps `generated.at`, which automatically invalidates earlier human reviews. The review queue is "concepts whose latest content lacks a current human verification".

### D4 — Single-writer consistency

Route all bundle writes through one serialized queue per bundle (in-process promise chain, like the existing ingest discipline). Each write is atomic; the index update follows the file write and is idempotent. On startup, reconcile: rebuild missing index rows, re-project documents, and deprecate/remove `Source` projections whose document is gone.

Compatibility: v0.3 changed path resolution and current-verification semantics. Parse both relative and leading-`/` paths; treat only current verification events as counting. Existing fd-memory v0.2 fixtures must round-trip unchanged.

### D5 — Retrieval extends the existing pipeline, not a second one

`documents-search.js` gains a knowledge adapter that:
1. runs the existing lexical (FTS5/trigram) and optional vector legs over concept title+body;
2. fuses concept and chunk results with the existing RRF;
3. expands top concepts by one link hop (bounded, e.g. 5);
4. applies priors: exclude `deprecated` from "current" results and point at `superseded_by`; down-rank stale; boost `human-reviewed` > `machine-confirmed` > `unverified` as a tie-breaker, not an override;
5. returns concept hits with id, title, type, status, trust tier, snippet, and an expansion marker.

Degradation: no embedding provider → lexical + structure only; the reported rung reflects the executed path (existing `via` discipline).

### D6 — Agent tools live in the same MCP server and boundary

Extend `server/library-mcp.js` rather than a second server: the mount, whitelist gate, and project boundary already exist. New tools: `read_page`, `write_page`, `verify_page`, `link_pages`. `write_page` always stamps `generated.by` from the calling actor and `status: draft` for new pages; it refuses a `verified` entry with a `human:` actor. `verify_page` requires a human identity (the turn's authenticated user); agents cannot call it successfully.

### D7 — Source projections, not copies

On document `ready`, write a `Source` concept whose frontmatter references the document id; never copy extracted text. Re-ingest updates metadata; deletion deprecates or removes the projection; startup reconciles orphans.

### D8 — Lint and health are deterministic pure functions

`knowledge-lint.js` computes diagnostics from the bundle + index with no LLM: errors (missing `type`, unparseable frontmatter) and warnings (missing `description`, unresolved link, orphan, stale, unreviewed agent page, deprecated without `superseded_by`). The same module backs the save path, the health view, and a CLI with exit codes (errors nonzero; warnings threshold).

### D9 — Authoring UI stays Markdown-first

The editor is a textarea/CodeMirror-style Markdown editor with live preview using the existing `react-markdown` renderer, plus structured frontmatter controls. No block editor and no new heavy dependency in this change. Link autocomplete targets concept ids; unresolved links render distinctly.

### D10 — Docs import for dogfooding

A CLI maps existing `docs/`, `CONTEXT.md`, and ADR files into concepts by house type (`Decision` for ADRs, `Explanation` for CONTEXT, `Howto`/`Reference` for guides), copying content into the bundle without modifying the source files. Import is idempotent by source path in `sources[]`.

## Risks / Trade-offs

- **Markdown + index drift** → single-writer queue, index rebuild on mismatch, startup reconciliation, and a lint/health view that surfaces orphans and unresolved links.
- **Trust tier confusion** → the UI always shows the *computed* tier and the latest event; agents cannot write `human:` events; tests cover the "rewrite drops tier" case.
- **Retrieval regression for document users** → document hits keep their existing shape and ranking; concept hits are additive and identify themselves.
- **Desktop path/permissions** → writes stay under `PLATFORM_DATA_DIR`; directory creation is lazy; a read-only bundle degrades to read-only mode with an explicit error on write rather than a crash.
- **Chinese search** → reuse the existing trigram/unicode61 routing; concept FTS uses the same table strategy so CJK sub-phrase search keeps working.
- **Scope creep into Attested Computation** → fields are tolerated and preserved on round-trip, but no executor/attester runs in this change.

## Migration Plan

1. Add `knowledge_pages`, `knowledge_links`, `knowledge_fts`, and vector table migrations; create the bundle directory lazily.
2. On first start with the feature, project existing `ready` documents as `Source` concepts (idempotent).
3. `/knowledge` keeps document upload/list/collections; the wiki workspace is additive.
4. Rollback: remove the bundle directory usage and drop derived tables; the original SQLite documents remain untouched. Markdown files can be kept or deleted independently.

## Open Questions

- Whether to adopt CodeMirror 6 vs the existing textarea+preview for the first cut (affects only UI polish, not specs or tasks).
- The house-type set may need one more type (e.g. `Runbook`) after dogfooding; the type field is open, so this does not block.
- Whether concept vectors should reuse the document vector table or get their own table (perf-only; tasks can start with a separate table and merge later).
