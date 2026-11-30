# knowledge-authoring Specification

## Purpose
The human authoring surface for the knowledge bundle: creating, organizing, linking, reviewing, and retiring concepts with methodology-bound page types and trust-aware review controls.

## Requirements

### Requirement: Knowledge workspace page

The `/knowledge` route SHALL provide a wiki workspace that lists concepts by their directory space and metadata, opens a concept for reading and editing, and creates, renames, and deletes concepts. It SHALL retain the existing document upload, document list, and collection affordances.

#### Scenario: Create and open a concept

- **WHEN** the user creates a concept with a type and title
- **THEN** a Markdown file appears in the bundle and the workspace opens it for editing
- **AND** the concept is immediately readable without a server restart

#### Scenario: Upload affordance is preserved

- **WHEN** the user opens the knowledge workspace
- **THEN** document upload and collection controls are still available and behave as before

### Requirement: House types and templates

The authoring surface SHALL offer a closed set of house types — `Tutorial`, `Howto`, `Reference`, `Explanation`, `Decision`, `Note`, `MOC`, and `Source` — each with a starter template. Creating a concept SHALL seed its frontmatter with `type`, `status: draft`, and `generated`. Users SHALL NOT be forced to pick a type for concepts created through imports or the agent path.

#### Scenario: Type seeds structure, not prose

- **WHEN** the user creates a `Decision` concept
- **THEN** the editor is seeded with the decision template and the frontmatter carries `type: Decision` and `status: draft`
- **AND** the user can freely edit or remove the template body

#### Scenario: Unknown type is tolerated

- **WHEN** an imported concept carries a `type` outside the house set
- **THEN** it is displayed and editable as a generic concept rather than rejected

### Requirement: Link authoring and backlinks

The editor SHALL support inserting links to other concepts and SHALL show a backlinks panel for the open concept. A link target that does not yet exist SHALL be distinguishable from a resolved link and SHALL offer to create the missing concept.

#### Scenario: Link autocomplete resolves a concept

- **WHEN** the user starts a link and selects an existing concept
- **THEN** a Markdown link to that concept's path is inserted

#### Scenario: Red link offers creation

- **WHEN** the user writes a link to a path with no concept
- **THEN** the link renders as unresolved and the UI offers to create that concept

### Requirement: Human review workflow

The workspace SHALL let a human reviewer confirm a concept, appending a `verified` event whose actor is `human:<authenticated-id>`. Agent-authored concepts SHALL surface in a review queue until a human confirms the current content. The UI SHALL display the computed trust tier and MUST NOT let a user set a trust tier directly.

#### Scenario: Confirm a concept

- **WHEN** a signed-in human activates the review action on a concept
- **THEN** a `verified` event with `human:<their id>` and the current time is appended
- **AND** the displayed tier becomes `human-reviewed` when the event is current

#### Scenario: Agent rewrite returns concept to review

- **WHEN** an agent writes a new body after a human review
- **THEN** the concept reappears in the review queue and its badge no longer reads `human-reviewed`

### Requirement: Lifecycle controls

The workspace SHALL expose status transitions (`draft`, `stable`, `deprecated`) and, for deprecated concepts, a `superseded_by` selector pointing at another concept. Retiring a concept SHALL keep the file so existing links continue to resolve.

#### Scenario: Deprecate with replacement

- **WHEN** the user deprecates a concept and picks a replacement
- **THEN** the frontmatter records `status: deprecated` and `superseded_by` with a path to the replacement
- **AND** the old file remains readable

#### Scenario: Retire without replacement

- **WHEN** the user deprecates a concept without choosing a replacement
- **THEN** the concept is saved as deprecated and the health view reports the missing replacement as a warning

### Requirement: Freshness controls

The workspace SHALL let an author set or clear `stale_after` on a concept and SHALL show when a concept is stale. Clearing the value MUST remove the key rather than write an empty value.

#### Scenario: Set and clear freshness

- **WHEN** the user sets a future `stale_after` and later clears it
- **THEN** the concept is fresh until that instant and the cleared state has no `stale_after` key
