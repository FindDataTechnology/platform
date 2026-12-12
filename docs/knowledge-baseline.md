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

## v2 — language split and structural diagnostics (2026-12-01)

Question set expanded to 52 (26 zh + 26 en variants) and the harness now reports
structural reachability plus a `slots=0` vs `slots=1` comparison.

| | slots=0 | slots=1 |
|---|---|---|
| overall recall@5 | 0.4423 | 0.3846 |
| overall citation hit | 0.4038 | 0.4038 |
| structuralRecall | 0 | 0 |

Per language (slots=0): zh recall@5 0.4231 / citation 0.4615; en recall@5 0.4615 /
citation 0.3462.

Structural diagnostics: only **5 / 52** questions have an expected id one hop
from a top-3 direct hit; **2** are reachable-but-unhit; **0** expected ids ever
appear as an expansion in the top 5, even with one reserved slot.

Decision: reserved expansion slots do not help (`slots=1` lowers recall with no
structural gain), so `KNOWLEDGE_EXPANSION_SLOTS` stays **0** and default search
behavior is unchanged (`slots=0` zh recall reproduces v1's 0.4231 exactly). The
harness and diagnostics ship; no ranking change is deployed.

Interpretation: the graph is not the bottleneck yet — only 5 questions have a
linked answer at all. Improving link coverage (MOC/member links that actually
connect question answers) must precede any expansion-ranking work.

## v3 — curated `related` edges (2026-12-01)

Added typed `related` edges (frontmatter), importer preservation, a curated seed
map among knowledge capabilities, and a read-only link audit.

- Seed: 242 concepts, **193 edges** (body + related), MOC-reachable 126/242,
  orphans 116, 195 candidate pairs (≥2 shared title tokens).
- Evaluation: unchanged — slots0 recall@5 0.4423, citation 0.4038,
  structuralRecall 0; `reachableByLink` still 5/52, `expanded` 0.

Decision: the curated set improves graph size but **not reachability of the
evaluated answers**, because the top-3 hits for those questions are not the
linked spec pages. The `related` capability and audit ship in the repo, but no
ranking/index change is deployed and the map is not pushed to production.
Link coverage remains a content-curation problem: the audit's 195 candidate
pairs are the next human input, not an automatic link generator.
