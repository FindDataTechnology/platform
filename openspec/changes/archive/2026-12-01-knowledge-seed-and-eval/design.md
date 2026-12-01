# Design

## Context

See `proposal.md` — Why. The importer, map generator, search, and lint already exist. Production has 11 concepts and 2 links. This change adds a reproducible seed and a measurement harness; it does not change the retrieval engine up front.

## Decisions

### D1 — Seed is a config file plus a script

`knowledge-seed.config.json` declares `{ sources: [...], specs: [...], mocs: [...] }`. `scripts/knowledge-seed.mjs` reads it, runs the existing curated import, generates `index.md`, then writes the MOC concepts. Reusing the importer keeps idempotency and provenance in one place.

### D2 — MOCs are authored link pages, not generated prose

Each MOC is a `type: MOC` concept listing domain members with standard links. They are written only if absent or unchanged, so the seed is idempotent. MOC content is curated (not auto-summarized) to avoid inventing claims.

### D3 — Evaluation runs against a bundle, not the network

`scripts/knowledge-eval.mjs` takes a bundle directory, loads the committed questions, and calls the same search path the UI uses (`searchConcepts`), with the DB index rebuilt for that bundle. It does not call the live API, so results are reproducible and CI-safe. A production run is the same script pointed at a copy of the production bundle (or run in-pod with the cell paths).

### D4 — Metrics are defined precisely

- `recall@5`: expected id ∈ top 5 hit ids.
- `citationHit`: expected id appears among hits marked `cited` (all returned concept hits count as cited; expansion hits are labelled).
- `trustMix`: counts by `trust` over returned hits.
- `expansionShare`: expansion hits / total hits.
- `structuralRecall`: questions answered only because an expansion hit supplied the expected id.

### D5 — Baseline first, thresholds later

The baseline report is written to `docs/knowledge-baseline.md` with corpus size, question count, metrics, and the exact command. The change's acceptance is "baseline exists and reproduces", not "recall ≥ X". Any threshold change becomes a follow-up derived from real numbers.

## Risks / Trade-offs

- **Seeding docs that are stale** → seed selection favors current ADRs/specs; stale pages are already caught by `stale_after`/review rules.
- **MOC maintenance** → MOCs are concepts and age like any page; the weekly digest reports them.
- **Harness drift** → questions are committed and validated against the bundle; an expected id that disappears fails loudly.
- **Production vs local bundle** → evaluation runs on a copy for determinism; the production run is documented separately and compares the same snapshot.

## Migration Plan

1. Add the config, seed script, questions, and harness.
2. Run the seed against a copy, verify counts/links/idempotency.
3. Run the harness, commit the baseline.
4. Run the seed against production (manual, documented) and rerun the harness on a production snapshot.

## Open Questions

- How many questions are enough to be meaningful? Start at 20; expand only if the baseline shows high variance.
