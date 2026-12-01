# Knowledge Retrieval Baseline (2026-12-01)

This is the first measured baseline for the knowledge wiki. It records what the
current structure-aware search does on real seeded content; it is **not** a
target and no thresholds have been set from it.

## Corpus

- Seeded from this repository: `docs/`, `docs/adr/`, `CONTEXT.md`, and 12 selected
  `openspec/specs` capabilities.
- 241 concepts, 174 resolved links, 6 MOC map pages.
- Seed command:

```bash
node scripts/knowledge-seed.mjs --repo . --bundle <bundleDir>
```

## Evaluation

- 26 questions with expected concept ids (`scripts/knowledge-eval.fixtures.json`).
- Command:

```bash
node scripts/knowledge-eval.mjs --bundle <bundleDir> --json report.json
```

## Results

| Metric | Value |
|---|---|
| `recall@5` | 0.4231 (11 / 26) |
| `citationHit` (top 10) | 0.4615 (12 / 26) |
| `structuralRecall` | 0.0 |
| `expansionShare` | 0.2258 |
| Trust mix of hits | unverified 93, human-reviewed 0, machine-confirmed 0 |

The run is deterministic: two executions over the same bundle produce identical
JSON.

## Interpretation

- The baseline is low. The corpus is bilingual and many questions are phrased in
  Chinese while the seeded documents are largely English/Chinese mixed; lexical
  matching dominates.
- Structural expansion contributes ~23% of hits but supplied none of the expected
  ids in the top 5 (`structuralRecall = 0`); the MOC/link graph is not yet helping
  answer questions.
- Every hit is `unverified`: seeded pages were imported by a process actor and
  have not been human-reviewed.

## Follow-ups (not part of this baseline)

- Add Chinese/English question variants and compare recall by language.
- Evaluate whether kind/space/status priors should change only after a language
  breakdown exists.
- Seed review workflow: mark a starter set `human-reviewed` so trust priors are
  exercised.

## Production run (same day)

- Production cell bundle after seeding: **253 concepts, 177 resolved links**
  (includes 11 pre-existing test pages; the seeded set is 242).
- Evaluation on a pulled snapshot: identical metrics to the local baseline —
  `recall@5=0.4231`, `citationHit=0.4615`, `structuralRecall=0`,
  `expansionShare=0.2258`.
- Every hit remains `unverified`; the seeded pages have not been human-reviewed.
- The production bundle was seeded by extracting the staged bundle into the cell
  knowledge directory and rebuilding the index; AppleDouble `._*` files from
  macOS tar were removed before indexing.
