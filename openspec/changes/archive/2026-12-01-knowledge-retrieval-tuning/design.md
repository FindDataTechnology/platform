# Design

## Context

See `proposal.md` — Why. Baseline v1: 26 questions, `recall@5=0.4231`, `structuralRecall=0`, `expansionShare=0.2258`. In `searchConcepts`, expansion hits are appended after direct hits and sorted with a fixed `-0.5` penalty; they carry no query-relevance score, so with five direct hits an expansion can never enter the top 5.

## Decisions

### D1 — Fixtures gain a language and optional structural hint

Each question gets `lang: "zh" | "en"`. The harness groups metrics by language. Existing questions are `zh`; English variants are added for the same expected ids so the bilingual gap is measurable.

### D2 — Diagnostic before tuning

For every question, after obtaining top-3 direct hits, compute their one-hop neighbours from the concept links and check whether an expected id is among them. Record `reachableByLink`, `expanded` (expected appeared as expansion), and `expansionRank`. This separates graph coverage from ranking.

### D3 — Expansion relevance score

Expansion hits get `overlap` = number of query terms found in title/description/body (CJK queries use substring), normalized to 0..1. Ranking score becomes `priorScore + 0.2*overlap - 0.2` instead of a flat `-0.5`, and expansions with zero overlap are marked but sorted below overlapping direct hits.

### D4 — Reserved expansion slots (measured, opt-in)

`KNOWLEDGE_EXPANSION_SLOTS` (default `0`) reserves up to N top-5 slots for the highest-overlap expansions. The default is `0` so behavior does not change until the diagnostic shows a benefit; the v2 report compares slots=0 vs slots=1. If slots=1 improves structuralRecall without lowering overall recall, it becomes the default in a follow-up; otherwise it stays opt-in.

### D5 — Report v2 alongside v1

`docs/knowledge-baseline.md` keeps v1 and appends v2 (per language, structural diagnostics, slots comparison), so the delta is explicit and reproducible.

## Risks / Trade-offs

- **Overfitting 26 questions** → language split and structural diagnostics are reported; no thresholds are tuned beyond the explicit slots flag.
- **Expansion relevance heuristic** → simple term overlap, no embeddings; it can favor pages that repeat words. The diagnostic exposes whether that helps.
- **Bilingual fixtures** → English variants may be translations, not independent questions; reported separately, not merged.
- **Performance** → one-hop neighbour computation per question in the harness, not in the hot path.

## Open Questions

- Whether expansion slots should default to 1 remains a data decision from the v2 report.
