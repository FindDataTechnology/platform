# memory-knowledge-promotion Specification

## Purpose
Turns a page from the owner's memory into a draft, provenance-carrying knowledge concept through one explicit human action, without merging the two stores.

## Requirements

### Requirement: Promote a memory page into a draft concept

Given a memory page the caller can read (project + path), the system SHALL read its title and body through the memory seam and create a knowledge concept as `status: draft`. The concept SHALL carry `generated.by = agent:yongyi-promotion/1` and no `verified` event, so it enters the human-review queue.

#### Scenario: Promote a note

- **WHEN** the user promotes a readable memory note
- **THEN** a draft concept is created with the note's title and body

#### Scenario: Promoted page awaits review

- **WHEN** the promoted concept is read
- **THEN** its trust tier is not `human-reviewed` and it appears in the review queue

### Requirement: Provenance records the memory source

The promoted concept SHALL include `sources: [{ id, resource: "memory:<project>/<path>", title }]` and a body line naming that source. The id SHALL be stable for the same source so idempotency can match it.

#### Scenario: Source is visible

- **WHEN** the promoted concept is read
- **THEN** its sources contain the `memory:` resource and the body names the source

### Requirement: Type maps by memory layer and type

A memory `note` SHALL map to `Note`; a `fact` or `experience` SHALL map to `Reference`. The mapped type SHALL be recorded in frontmatter and shown in the workspace.

#### Scenario: Fact maps to reference

- **WHEN** a memory fact is promoted
- **THEN** the concept type is `Reference`

#### Scenario: Note maps to note

- **WHEN** a memory note is promoted
- **THEN** the concept type is `Note`

### Requirement: Promotion is idempotent

Promoting the same memory source twice SHALL return the existing concept rather than create a duplicate. If the memory body changed, the concept SHALL be updated in place and `generated.at` refreshed; if unchanged, the concept file SHALL remain byte-identical.

#### Scenario: Second promotion returns the same concept

- **WHEN** the user promotes the same memory page twice without changes
- **THEN** the second call returns the existing concept id and no second file exists

#### Scenario: Changed memory updates in place

- **WHEN** the memory body changed before a second promotion
- **THEN** the same concept is updated and `generated.at` is newer

### Requirement: Unreadable or unavailable memory degrades explicitly

When the memory page cannot be read, or the memory service is unavailable, the operation SHALL fail with a specific error and SHALL NOT create a concept. It MUST NOT substitute page prose or an empty concept.

#### Scenario: Missing page

- **WHEN** the requested memory path is not found in the caller's project
- **THEN** the operation fails with a not-found error and no concept is written

#### Scenario: Service unavailable

- **WHEN** the memory service cannot be reached
- **THEN** the operation reports memory-unavailable and writes nothing

### Requirement: Caller cannot promote across scopes

The operation SHALL use the caller's person identity and MUST NOT read or promote a memory project the caller cannot access. An out-of-scope request SHALL answer as not found rather than forbidden, revealing no existence.

#### Scenario: Out-of-scope project

- **WHEN** the caller requests a project outside their memory scope
- **THEN** the operation answers not found and writes nothing
