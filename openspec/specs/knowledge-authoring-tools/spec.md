# knowledge-authoring-tools Specification

## Purpose
TBD - created by archiving change knowledge-authoring-ops. Update Purpose after archive.

## Requirements

### Requirement: Bulk operations API

The system SHALL expose `POST /api/knowledge/bulk` accepting a set of concept ids and one action from `publish`, `status`, `tags`, and `review`. `status` SHALL accept only `draft`, `stable`, or `deprecated`; `tags` SHALL accept an array of strings; `review` SHALL require a `human:<id>` actor. Request-shape errors SHALL be refused before any item is written.

#### Scenario: Mixed batch applies valid items

- **WHEN** the caller submits three ids where one does not exist
- **THEN** the two valid ids are updated, the missing id is reported as failed, and the batch does not abort

#### Scenario: Unknown action is refused

- **WHEN** the caller submits an action outside the four supported values
- **THEN** the request is refused with a 400 and no concept is changed

### Requirement: Per-item bulk report

The bulk response SHALL contain `total`, `succeeded`, `failed`, and a `results` entry per requested id carrying `id`, `ok`, and an `error` for failures. A partial success SHALL use HTTP 200, and the report SHALL be the source of truth for what changed.

#### Scenario: Partial failure is visible per item

- **WHEN** a batch contains a missing concept and a valid concept
- **THEN** the response reports one success and one failure with the failing id and reason

#### Scenario: Publish reports idempotent state

- **WHEN** an already-published concept is published again
- **THEN** its result reports `unchanged: true` rather than a second successful write

### Requirement: Batch review requires a human actor

The `review` action SHALL append a `verified` event for every reviewed concept using the authenticated human actor, and SHALL refuse the request before any write when no human actor is present.

#### Scenario: Review raises trust tier

- **WHEN** a human reviews two agent-authored concepts in one batch
- **THEN** both concepts gain a current `human:` verification and report `human-reviewed`

### Requirement: Markdown editor

The authoring surface SHALL provide a Markdown editor with link autocomplete and a visible save state, and Markdown SHALL remain the stored truth. It SHALL NOT introduce a block editor.

#### Scenario: Editor save state is visible

- **WHEN** the author edits a concept and the save succeeds
- **THEN** the editor shows the saved state and the Markdown file reflects the edit

#### Scenario: Link autocomplete inserts a standard link

- **WHEN** the author selects an existing concept from link autocomplete
- **THEN** a standard Markdown link to that concept's path is inserted
