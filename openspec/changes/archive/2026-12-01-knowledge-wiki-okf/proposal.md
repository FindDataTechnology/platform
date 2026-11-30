# Proposal

## Why

The platform's knowledge surface is an ingest-only RAG library: documents are uploaded, extracted, chunked, and searched, but nothing can be authored, linked, organized, or reviewed. Agents write memory into 永忆 and humans write docs into the repo, and neither surface shares a page model — so knowledge cannot be curated, trusted, or carried out of the product.

Google Cloud's Open Knowledge Format (OKF v0.3, June 2026) standardizes exactly the missing layer: Markdown concepts with YAML frontmatter that make provenance, trust, freshness, lifecycle, and compute attestation first-class. It is a format, not a product — retrieval, UI, permissions, and multi-tenancy remain ours to build, which is where the differentiation lives. The platform's own `fd-memory` already emits OKF v0.2-compatible pages, so adopting v0.3 aligns an existing format instead of inventing a competing one.

## What Changes

- **Adopt OKF v0.3 as the knowledge page format**: a knowledge bundle is a directory of Markdown files with YAML frontmatter (`type` required; `title`, `description`, `tags`, `sources`, `generated`, `verified`, `status`, `superseded_by`, `stale_after` optional). Concept id is the file path; links are standard Markdown links; `index.md` and `log.md` are reserved for progressive-disclosure maps and change history.
- **Add a knowledge bundle store and derived index**: Markdown is the source of truth under `PLATFORM_DATA_DIR/knowledge/`; SQLite holds a rebuildable index (pages, links/backlinks, FTS5, optional vectors). Ingested library documents are projected as `Source` concepts rather than duplicated.
- **Add an authoring surface**: create/edit pages with methodology-bound house types (Diátaxis `Tutorial`/`Howto`/`Reference`/`Explanation`, ADR `Decision`, Zettelkasten `Note`/`MOC`, `Source`), templates, backlinks, red links, and lifecycle transitions.
- **Add human-review trust**: `generated` records the writer; `verified` records confirmations as `human:<id>` / `process:<id>` actors; trust tier (`unverified` / `machine-confirmed` / `human-reviewed`) is derived at read time from *current* verification events (`verified.at >= generated.at`). An agent rewrite after human review automatically drops the page's tier until a human re-confirms.
- **Make retrieval structure-aware**: extend the existing FTS5 + trigram + optional-vector + RRF pipeline with link expansion (1 hop), `type`/`status`/`stale_after` priors, and trust-tier ranking; answers cite concept ids and page titles. Deprecated concepts resolve to `superseded_by`.
- **Extend the agent tool surface**: `search_library` gains knowledge hits with trust metadata; new `read_page`, `write_page` (agent drafts default `status: draft` + `generated.by`), `verify_page`, and `link_pages` tools let agents maintain the wiki under the same review discipline.
- **Add knowledge health**: lint on save and in CI (missing `type`, broken links, orphan pages, stale pages, unverified agent pages) plus a knowledge health view; exit codes follow the existing lint discipline.
- **Add a docs import CLI** for dogfooding: map workspace `docs/`, `CONTEXT.md`, and ADR files into concepts by `type` without rewriting source.
- **BREAKING**: the `/knowledge` page changes from a document list to a wiki workspace; existing document rows keep working through `Source` projections. No existing `/api/documents/*` route is removed.

## Capabilities

### New Capabilities
- `knowledge-wiki`: OKF v0.3 concept model, bundle store, derived index, links/backlinks, trust-tier derivation, lifecycle and staleness, and the agent/human write path.
- `knowledge-authoring`: the authoring UI, methodology house types and templates, review workflow, lifecycle controls, and the knowledge health view.
- `knowledge-health`: lint rules and the CI/save gate for structural and trust decay, with exit-code semantics.

### Modified Capabilities
- `document-search-index`: retrieval adds structural expansion and trust/lifecycle priors on top of the existing lexical/vector/RRF pipeline.
- `document-library-tools`: the library MCP server grows knowledge read/write/verify/link tools and trust-aware result metadata.
- `document-management`: ingested documents are projected as `Source` concepts while remaining the canonical extracted-text store.
- `document-management-ui`: the `/knowledge` surface becomes the wiki workspace (pages, backlinks, trust badges, health) while keeping upload/collection affordances.

## Impact

- **New code**: `knowledge-store.js` (OKF parse/serialize + bundle IO), `knowledge-index.js` (pages, links, FTS5, vectors), `knowledge-lint.js`, `server/knowledge-mcp.js` (or extension of `server/library-mcp.js`), `knowledge-import` CLI, React `KnowledgePage` components (editor, page view, backlinks, health).
- **Modified code**: `documents.js` (Source projection), `documents-search.js` (structural + trust ranking), `db.js` (new tables + migrations), `server/library-mcp.js`, `web/src/pages/DocumentsPage.tsx`, `web/src/App.tsx`.
- **Storage**: new bundle directory under `PLATFORM_DATA_DIR/knowledge/`; new SQLite tables (`knowledge_pages`, `knowledge_links`, `knowledge_fts`, `page_vectors`); rebuildable from Markdown.
- **Dependencies**: none required for the core (YAML parser already present as `js-yaml`); optional editor dependency only if the Markdown editor is upgraded.
- **Compatibility**: desktop single-process, no sidecar; graceful degradation when no embedding provider is configured (keyword + structure only).
- **Out of scope (follow-up changes)**: 永忆 → knowledge promotion bridge (fd-memory repo), multi-tenant product packaging, and public bundle export/publish.
