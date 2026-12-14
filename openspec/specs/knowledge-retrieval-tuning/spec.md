# knowledge-retrieval-tuning Specification

## Purpose
Turns the first retrieval baseline into a language-aware, structure-aware diagnosis, and fixes only the measured failure — link expansion never helping — with a repeatable before/after comparison.

## Requirements

### Requirement: Language-aware questions and metrics

Every evaluation question SHALL declare a language (`zh` or `en`). The harness SHALL report `recall@5`, citation hit, and expansion share per language as well as overall, so a bilingual corpus is not judged by a single blended number.

#### Scenario: Per-language report

- **WHEN** the harness runs
- **THEN** the report contains overall and per-language metrics with question counts

### Requirement: Structural reachability diagnostics

For each question the harness SHALL report whether any expected id is a one-hop link neighbour of the top direct hits, whether it appeared as an expansion, and its expansion rank. This distinguishes "the graph could have helped but ranking hid it" from "the graph does not contain the answer".

#### Scenario: Reachable but unhit

- **WHEN** an expected id is linked from a top-3 direct hit but not in the returned top 5
- **THEN** the report marks it reachable-but-unhit with the expansion rank

### Requirement: Expansion hits carry query relevance

When expansion slots are enabled, an expansion hit SHALL be scored with its own query-term overlap, not only a fixed penalty. An expansion with no query-term overlap in title/description/body SHALL NOT displace a direct hit with overlap. The number of expansion slots reserved in the top results SHALL be configurable and documented.

#### Scenario: Irrelevant expansion does not displace

- **WHEN** an expansion has zero query-term overlap and a direct hit has overlap
- **THEN** the direct hit ranks above the expansion

#### Scenario: Relevant expansion can surface

- **WHEN** an expansion has query-term overlap and the configured slots allow it
- **THEN** it can appear in the top results, and its diagnostic is recorded

### Requirement: Before/after baseline

The change SHALL record a v2 baseline with per-language metrics and structural diagnostics, and compare it with v1. Any ranking change SHALL be reported as a measured delta; a change that lowers overall recall without a compensating structural gain SHALL be reverted or made opt-in.

#### Scenario: Delta is measured

- **WHEN** the ranking change ships
- **THEN** the report shows v1 and v2 metrics side by side for each language
