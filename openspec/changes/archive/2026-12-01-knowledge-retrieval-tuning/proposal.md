# Proposal

## Why

The first retrieval baseline (`docs/knowledge-baseline.md`) measures `recall@5=0.4231`, `citationHit=0.4615`, `structuralRecall=0`, and `expansionShare=0.2258` over 26 real questions. The corpus is bilingual, questions are mostly Chinese, and link expansion never supplied an expected answer in the top 5. These are concrete failures, not tuning preferences.

## What Changes

- Add Chinese/English question variants and report metrics per language.
- Investigate why structural expansion yields zero expected hits: MOC link quality, expansion ordering, or top-5 truncation.
- Only after the breakdown, consider priors or link-seeding changes; do not tune blindly.
- Optionally seed a `human-reviewed` starter set so trust priors are exercised.

## Capabilities

### New Capabilities
- `knowledge-retrieval-tuning`: language-aware measurement and targeted retrieval fixes.

## Impact

- **Code**: eval fixtures/harness dimensions; possibly link expansion ordering.
- **Data**: question set expansion; no schema change.
- **Out of scope**: changing the retrieval engine before the language/structural breakdown exists.
