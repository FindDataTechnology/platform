# knowledge-link-coverage Specification

## Purpose
Makes curated link coverage a durable, measurable first-class capability: typed `related` edges that survive re-import, a curated seed map, and an audit that shows whether the graph can actually reach answers.

## Requirements

### Requirement: Related edges are first-class

A concept SHALL support `related: [conceptId, ...]` in frontmatter. Related targets SHALL be resolved as concept ids, SHALL appear in the link index and graph, and SHALL be used by one-hop retrieval expansion. An `related` entry pointing at a missing concept SHALL be reported by lint as an unresolved related edge.

#### Scenario: Related edge appears in the graph

- **WHEN** a concept declares `related: ["specs/knowledge-wiki"]`
- **THEN** the link index and graph contain that edge

#### Scenario: Missing related target is visible

- **WHEN** a related id does not exist
- **THEN** lint reports it and the edge is unresolved

### Requirement: Import preserves curated related edges

Regenerating a concept from its repository source SHALL preserve an existing `related` field, so a re-import does not delete curated edges.

#### Scenario: Re-import keeps related

- **WHEN** an imported concept has curated `related` ids and the source is re-imported
- **THEN** the regenerated concept keeps the same `related` list

### Requirement: Curated link seed is idempotent

The seed configuration SHALL support a `related` map applied after import. Running the seed twice SHALL leave every concept byte-identical, and a related target must exist.

#### Scenario: Second seed changes nothing

- **WHEN** the seed runs twice with unchanged config
- **THEN** no file changes

#### Scenario: Unknown related target fails the seed

- **WHEN** the related map names a missing concept
- **THEN** the seed fails with a named error and writes nothing for that entry

### Requirement: Link coverage audit

A script SHALL report, per concept: inbound and outbound edge counts, whether it is reachable from any MOC, and candidate related pairs by shared title tokens. The audit SHALL be usable to curate the next batch and SHALL NOT modify the bundle.

#### Scenario: Audit is read-only

- **WHEN** the audit runs
- **THEN** it prints counts and candidates and leaves the bundle unchanged

### Requirement: Measured coverage delta

The evaluation report SHALL record `reachableByLink` and `structuralRecall` before and after the curated related set, so link work is judged by reachability, not by the number of links added.

#### Scenario: Delta is reported

- **WHEN** the curated related set is applied
- **THEN** the report shows the before/after reachability and structural metrics
