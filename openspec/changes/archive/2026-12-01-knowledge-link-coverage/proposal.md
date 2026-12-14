# Proposal

## Why

The v2 baseline shows the bottleneck is graph coverage, not ranking: only 5 of 52 questions have an expected answer one hop from a top-3 hit, and no expected id ever appears as an expansion. Body links come from the source documents and cannot be curated safely (a re-import would overwrite them). Without a durable, curated edge type, link coverage cannot be improved.

## What Changes

- **`related` frontmatter edges**: a concept may declare `related: [conceptId, ...]`. These are typed, id-based edges (not body links) and are counted in the link index and used by search expansion.
- **Import preservation**: the curated importer preserves an existing `related` field when regenerating a concept, so a re-import does not destroy curated edges.
- **Seed-related config**: the seed config gains a `related` map (`conceptId -> [ids]`) applied idempotently after import.
- **Initial curated set**: add related edges among the knowledge capabilities (`wiki ↔ authoring ↔ health ↔ onboarding ↔ portability ↔ sharing ↔ attested`) and to the baseline/seed docs, as a starting graph.
- **Link audit**: a script reports inbound/outbound counts, pages unreachable from any MOC, and candidate pairs by shared title tokens; the report is used to curate the next batch.
- **Measured delta**: rerun the v2 harness (v3 report) to show reachableByLink and structuralRecall before/after.

## Capabilities

### New Capabilities
- `knowledge-link-coverage`: related edges, import preservation, curated link seeding, and coverage auditing.

### Modified Capabilities
- `knowledge-wiki`: `related` is a first-class edge family used by indexing and retrieval.

## Impact

- **Code**: `knowledge-store.js` (parse related into index edges, expansion), `knowledge-map.js`/graph, `scripts/knowledge-import.mjs` (preserve related), `scripts/knowledge-seed.mjs` (related map), new `scripts/knowledge-link-audit.mjs`, eval fixtures/report.
- **Data**: frontmatter only; no schema change (links table already exists).
- **Out of scope**: automatic link generation, embeddings-based suggestions.
