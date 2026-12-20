# knowledge-authoring Specification

## Purpose
The human authoring surface for the knowledge bundle: creating, organizing, linking, reviewing, and retiring concepts with methodology-bound page types and trust-aware review controls.

## Requirements

### Requirement: Knowledge workspace page

The `/knowledge` route SHALL provide a wiki workspace that lists concepts by their directory space and metadata, opens a concept for reading and editing, and creates, renames, and deletes concepts. It SHALL support selecting multiple concepts and applying publish, tag, status, or review actions through the bulk API, showing the per-item report. It SHALL retain the existing document upload, document list, and collection affordances.

#### Scenario: Create and open a concept

- **WHEN** the user creates a concept with a type and title
- **THEN** a Markdown file appears in the bundle and the workspace opens it for editing
- **AND** the concept is immediately readable without a server restart

#### Scenario: Bulk action reports each item

- **WHEN** the user selects several concepts and applies a status change
- **THEN** the workspace shows which items succeeded and which failed, and the concept list reflects the successful changes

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

### Requirement: Rename action in the workspace

The authoring workspace SHALL expose a rename action for a concept id. The action SHALL require confirmation, SHALL refuse a colliding target with a visible error, and after success SHALL show the renamed concept and its updated backlinks.

#### Scenario: Rename from the editor

- **WHEN** the user confirms a rename to an unused id
- **THEN** the workspace opens the renamed concept and its backlinks reflect the new id

#### Scenario: Rename collision is visible

- **WHEN** the user requests a rename to an existing id
- **THEN** the workspace shows the error and the concept stays at its old id

### Requirement: Link graph and map view

The workspace SHALL offer a graph or map view of concepts and their links, derived from the existing link index. It SHALL let the user open a concept from the view. When the graph cannot render, the workspace SHALL fall back to the concept list with an explicit explanation rather than an empty canvas.

#### Scenario: Open a concept from the graph

- **WHEN** the user selects a node in the graph
- **THEN** the corresponding concept opens in the editor

#### Scenario: Graph failure degrades to list

- **WHEN** the graph view cannot initialize
- **THEN** the list remains usable and the failure is explained

### Requirement: Map page navigation

The generated `index.md` and author MOC pages SHALL be reachable from the workspace as navigation, not only as editable files. Opening a map SHALL show its links as navigable entries.

#### Scenario: Navigate through a map

- **WHEN** the user opens the generated map or a MOC concept
- **THEN** its concept links are presented as entries that open the target concepts

### Requirement: Run and verify a computation from the workspace

For a concept of type `Attested Computation`, the workspace SHALL show its runtime, computation id, and parameter inputs, and SHALL offer a run action that returns the result together with the attested verdict and last computed time. A failed or unavailable run SHALL be displayed as such, never as a successful value.

#### Scenario: Run shows an attested result

- **WHEN** the user runs a valid computation with the required parameters
- **THEN** the workspace shows the result, `attested` verdict, and computed time

#### Scenario: Unavailable runtime is explained

- **WHEN** the concept names an unconfigured runtime
- **THEN** the workspace shows `runtime_unavailable` and does not present a value as attested

### Requirement: Latest verdict is visible on the page

The workspace SHALL display the latest known verdict for a computation concept on open, before the user runs it again.

#### Scenario: Prior verdict shown on open

- **WHEN** the user opens a computation concept that has a previous run
- **THEN** its latest verdict and computed time are visible without re-running

### Requirement: Export action

The workspace SHALL offer an export action that downloads the bundle archive. A failed export SHALL show an error rather than downloading a partial file.

#### Scenario: Export downloads

- **WHEN** the user activates export
- **THEN** a `.tar.gz` bundle download starts

### Requirement: Import action

The workspace SHALL accept a bundle archive for import, SHALL show the import report (imported/skipped/refused), and SHALL refresh the concept list after a successful import. A refused import SHALL be displayed as a refusal with its reason.

#### Scenario: Import refreshes the list

- **WHEN** a valid archive is imported
- **THEN** the report is shown and the new concepts appear without a page reload

#### Scenario: Refusal is visible

- **WHEN** an import is refused
- **THEN** the workspace shows the reason and the list is unchanged

### Requirement: Publish action in the workspace

The workspace SHALL offer a publish action for an owner concept when sharing is enabled. It SHALL report created/updated/unchanged and refresh the concept to show `visibility: team`; when sharing is disabled it SHALL explain that instead of failing silently.

#### Scenario: Publish succeeds

- **WHEN** the user publishes a concept with sharing enabled
- **THEN** the workspace reports success and the concept shows as team-visible

#### Scenario: Sharing disabled is explained

- **WHEN** the user publishes while no shared directory is configured
- **THEN** the workspace shows `sharing_disabled`

### Requirement: Admin unpublish action

The workspace SHALL show an unpublish action for a team concept only when the caller is a platform admin, and SHALL show the refusal reason when a non-admin attempts it.

#### Scenario: Admin sees unpublish

- **WHEN** a platform admin opens a team concept
- **THEN** an unpublish action is available
