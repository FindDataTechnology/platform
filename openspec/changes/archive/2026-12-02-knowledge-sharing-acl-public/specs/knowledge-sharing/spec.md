# knowledge-sharing Specification

## MODIFIED Requirements

### Requirement: Shared bundle is opt-in and read-only for readers

The system SHALL read team concepts from a configured shared bundle directory. When the directory is not configured, shared behavior SHALL be disabled and reads SHALL be unchanged. A concept in the shared bundle SHALL be readable only when its `visibility` is `team` AND its resolved audience admits the caller's groups (see `knowledge-sharing-acl`). The open audience `team` admits every authenticated caller.

#### Scenario: Sharing disabled is unchanged

- **WHEN** no shared directory is configured
- **THEN** list/search/read return exactly the owner's concepts and publish reports `sharing_disabled`

#### Scenario: Team concept is visible

- **WHEN** the shared bundle contains a concept with `visibility: team` whose audience admits the caller
- **THEN** the caller's list/search includes it with `scope: team`

#### Scenario: Non-member treats the concept as absent

- **WHEN** the shared bundle contains a concept with `visibility: team` whose audience excludes the caller
- **THEN** the caller's list/search omit it and reading it returns not found

### Requirement: Publish copies with provenance

Publishing SHALL copy the owner's concept into the shared bundle with `visibility: team` and the resolved `audience`, preserving `generated` and `verified`, and adding a source entry pointing at the owner's concept. Publishing SHALL require the caller to belong to the resolved audience or the platform admin group. The owner's file MUST NOT be moved or modified. Publishing an already-published id SHALL update the shared copy only when the source content changed.

#### Scenario: Publish creates a team copy

- **WHEN** an authorized owner publishes a concept
- **THEN** the shared bundle gains a `team` concept with its audience and the owner's file is unchanged

#### Scenario: Unauthorized publish is refused

- **WHEN** a caller outside the concept's audience and not a platform admin publishes
- **THEN** the publish is refused with `publish_not_authorized` and nothing is written

#### Scenario: Republish is idempotent

- **WHEN** the same unchanged concept is published twice
- **THEN** the shared file is byte-identical and the second call reports unchanged
