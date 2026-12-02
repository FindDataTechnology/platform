# knowledge-sharing Specification

## Purpose
Lets a team share durable, attributed knowledge without merging per-cell stores: a shared bundle that every cell reads, plus explicit publish and admin-only unpublish gestures.

## Requirements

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

### Requirement: Visibility defaults to private

A concept without `visibility` SHALL be treated as `private`. A private concept MUST NOT be published into or read from the shared bundle.

#### Scenario: Private page is not shared

- **WHEN** a concept has no `visibility` or `visibility: private`
- **THEN** it never appears in the shared bundle or another cell's results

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

### Requirement: Unpublish requires platform admin

Removing a concept from the shared bundle SHALL require a caller in the platform admin group. An owner who is not an admin SHALL be refused.

#### Scenario: Admin removes team knowledge

- **WHEN** a platform admin unpublishes a shared concept
- **THEN** the shared file is removed and own bundles are untouched

#### Scenario: Non-admin is refused

- **WHEN** a non-admin owner requests unpublish
- **THEN** the operation is refused and the shared file remains

### Requirement: Results carry scope

List/search/read results SHALL annotate a concept's origin as `scope: own` or `scope: team`, so a team copy is distinguishable from the owner's page.

#### Scenario: Team hit is labelled

- **WHEN** search returns a shared concept
- **THEN** its hit carries `scope: team`

### Requirement: Shared writes cannot escape the shared root

Publish and unpublish SHALL resolve paths inside the configured shared directory, refuse `..`/absolute/symlink escapes, and write atomically.

#### Scenario: Traversal is refused

- **WHEN** a publish target resolves outside the shared root
- **THEN** it is refused with a specific error and nothing is written
