# knowledge-sharing-acl Specification

## Purpose
Scopes shared knowledge to named audiences: a concept declares an audience group, a caller's groups decide whether the shared copy is readable, and only audience members (or platform admins) may publish into that audience.

## ADDED Requirements

### Requirement: Audience resolution

Every shared concept SHALL resolve to exactly one audience. A concept MAY declare `audience: <group>` in its frontmatter; when the field is absent or not a non-empty string, the concept SHALL inherit the configured default audience (`KNOWLEDGE_DEFAULT_AUDIENCE`), falling back to the open audience `team`. The same resolution SHALL be used for reads and for publish authorization.

#### Scenario: Declared audience wins

- **WHEN** a shared concept declares `audience: legal`
- **THEN** its resolved audience is `legal`

#### Scenario: Missing audience inherits the default

- **WHEN** a shared concept has no `audience` field and the default audience is unset
- **THEN** its resolved audience is `team`

### Requirement: Group-scoped shared reads

A caller SHALL see a shared concept only when its resolved audience is `team` (open to every authenticated caller), or the caller's groups include the audience, or the caller's groups include the platform admin group (`platform`). A caller from outside the audience MUST receive the same answer as for a concept that does not exist: it is absent from list/search and read returns not found. Own concepts SHALL NOT be affected by audience.

#### Scenario: Non-member sees not found

- **WHEN** a shared concept declares audience `legal` and the caller holds only `sales`
- **THEN** the concept is absent from list/search and reading its id returns not found

#### Scenario: Member reads the scoped concept

- **WHEN** a caller holds group `legal` and a shared concept declares audience `legal`
- **THEN** the concept appears in list/search and is readable

#### Scenario: Open audience stays visible

- **WHEN** a shared concept resolves to audience `team`
- **THEN** every authenticated caller can read it, preserving v1 behavior

#### Scenario: Platform admin reads across audiences

- **WHEN** a caller holds `platform`
- **THEN** they can read a shared concept of any audience

### Requirement: Publish authorization follows the audience

Publishing a concept into the shared bundle SHALL require the caller to be in the concept's resolved audience or in the platform admin group. An unauthorized caller MUST be refused with a specific error and MUST NOT write the shared copy. A trusted internal caller that supplies no groups SHALL retain v1 behavior.

#### Scenario: Outsider cannot publish

- **WHEN** an owner whose concept declares audience `legal` tries to publish while holding only `sales`
- **THEN** the publish is refused with `publish_not_authorized` and no shared file is written

#### Scenario: Member publishes into its audience

- **WHEN** an owner holding `legal` publishes a concept whose audience is `legal`
- **THEN** the shared copy is written carrying `visibility: team` and `audience: legal`

#### Scenario: Admin publishes across audiences

- **WHEN** an owner holding `platform` publishes a concept whose audience is `legal`
- **THEN** the publish succeeds
