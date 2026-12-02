# Spec Delta

## MODIFIED Requirements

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
