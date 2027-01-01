# knowledge-eval Specification

## Purpose
Measures whether the knowledge base actually answers real questions, with deterministic metrics and a reproducible baseline instead of anecdotal impressions.

## Requirements

### Requirement: Real question set

The evaluation SHALL use a committed question set of at least 20 questions, each carrying a question string and the expected concept id(s). Questions SHALL be derived from the seeded corpus, and every expected id SHALL exist in the bundle.

#### Scenario: Fixture is valid

- **WHEN** the evaluation starts
- **THEN** every expected concept id exists and an invalid id fails the run with a named error

### Requirement: Deterministic metrics

The harness SHALL report at least: `recall@5` (expected id present in the top 5 hits), citation hit rate (the expected id appears in the cited hits), trust-tier distribution of hits, and the share of hits produced by structural expansion versus direct lexical match. Running twice over the same bundle and questions SHALL produce the same metrics.

#### Scenario: Metrics are stable

- **WHEN** the harness runs twice without bundle changes
- **THEN** both reports are identical

#### Scenario: Expansion contribution is visible

- **WHEN** a hit is reached only through a link hop
- **THEN** it is counted as structural, not direct

### Requirement: Baseline report

The first run SHALL produce a committed baseline report with the corpus size, question count, metrics, and the command used. Thresholds SHALL NOT be invented before the baseline exists.

#### Scenario: Baseline is reproducible

- **WHEN** the documented command is rerun on the same bundle snapshot
- **THEN** it reproduces the baseline metrics
