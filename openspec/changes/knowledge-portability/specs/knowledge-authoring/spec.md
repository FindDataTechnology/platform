# Spec Delta

## ADDED Requirements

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
