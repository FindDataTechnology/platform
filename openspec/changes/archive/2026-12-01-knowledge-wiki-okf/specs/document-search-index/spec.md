# Spec Delta

## ADDED Requirements

### Requirement: Search admits knowledge concepts

A library search SHALL return knowledge concept hits alongside document chunk hits. Each concept hit SHALL carry its concept id, title, `type`, `status`, computed trust tier, and a body snippet, and SHALL identify itself as a concept hit so callers can fetch the full page.

#### Scenario: Concept appears in search results

- **WHEN** a query matches a concept's title or body
- **THEN** the result set includes a concept hit with id, title, type, status, and trust metadata

#### Scenario: Document hits are unchanged

- **WHEN** a query matches only ingested document chunks
- **THEN** document hits keep their existing shape and ranking

### Requirement: Structural expansion over links

The system SHALL expand a concept hit by one link hop, including its linked concepts and backlinks, bounded by a documented limit, so a retrieved page carries its immediate context.

#### Scenario: Linked context is included

- **WHEN** a matched concept links to another concept
- **THEN** the linked concept is available as expanded context and is marked as an expansion rather than a direct match

#### Scenario: Expansion is bounded

- **WHEN** a matched concept has more links than the documented limit
- **THEN** expansion stops at the limit and does not degrade the direct matches

### Requirement: Trust and lifecycle priors

Search ranking SHALL apply lifecycle and trust priors: `deprecated` concepts MUST NOT be presented as current, `stale_after` passed concepts SHALL be down-ranked, and among otherwise comparable hits a higher trust tier SHALL rank above a lower one. The priors MUST NOT remove a hit that the caller explicitly filtered for.

#### Scenario: Human-reviewed outranks unverified

- **WHEN** two concepts match a query comparably and one is `human-reviewed` while the other is `unverified`
- **THEN** the human-reviewed concept ranks higher

#### Scenario: Deprecated resolves to replacement

- **WHEN** the only match is deprecated and carries `superseded_by`
- **THEN** the result identifies the replacement concept for the caller

#### Scenario: Stale is down-ranked not dropped

- **WHEN** a concept's `stale_after` has passed and it otherwise matches
- **THEN** it is returned with a stale flag and a lower rank

### Requirement: Search degrades without an embedding provider

Structure-aware search SHALL remain functional when no embedding provider is configured, using lexical and structural signals only, and SHALL report the effective retrieval rung rather than a configured one.

#### Scenario: No provider configured

- **WHEN** the platform runs without an embedding provider
- **THEN** search returns lexical plus structural results and reports a non-vector rung
