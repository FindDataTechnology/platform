# Proposal

## Why

Production holds 11 concepts and 2 links, with 8 of 11 unverified. The machinery works, but there is not enough real content or structure to prove the knowledge base is useful, and retrieval quality has never been measured on real questions. Before adding sharing ACLs, daas computation, or editor polish, the product needs a seed corpus, a link structure, and a measured baseline.

## What Changes

- **Production seed set**: a documented, reproducible selection of this repo's `docs/`, `docs/adr/`, selected `openspec/specs`, and `CONTEXT.md` imported into the production knowledge bundle. The selection is explicit, capped, and recorded so a rerun is idempotent.
- **Structure seeding**: generate `index.md` maps and add a small set of curated cross-links (MOC pages by domain: platform, data sources, legal, operations) so the graph is meaningful rather than decorative. Target at least 100 resolved links at current scale.
- **Evaluation harness**: a runnable script over a real question set (20-30 questions, each with expected concept ids) that reports `recall@5`, citation hit rate, trust-tier distribution of hits, and how many hits came from structural expansion vs direct lexical match. Output is JSON + a human summary.
- **Measured baseline**: the first report is committed as evidence; thresholds are set only after seeing the real numbers (no invented targets in the spec; acceptance uses "baseline exists and is reproducible").
- **No new retrieval engine**: the harness evaluates the existing structure-aware search; it changes priors only if the baseline shows a concrete failure.

## Capabilities

### New Capabilities
- `knowledge-seed`: the documented production seed set, idempotent seeding, MOC/link structure targets, and provenance.
- `knowledge-eval`: the real question set, deterministic metrics, and reproducible baseline reporting.

### Modified Capabilities
- `knowledge-onboarding`: production seeding uses the curated import path and records the selected spec list as a reusable configuration.

## Impact

- **Code**: `scripts/knowledge-seed.mjs` (selection + MOC/link seeding), `scripts/knowledge-eval.mjs` (harness), `test/knowledge-eval.fixtures.json` (questions), maybe `knowledge-store.js` only if evaluation reveals a bug.
- **Data**: production bundle gains ~50-80 concepts and curated MOC pages; no schema change.
- **Dependencies**: none new.
- **Out of scope**: daas computation, ACL/public publishing, editor upgrades (separate changes already scaffolded).
