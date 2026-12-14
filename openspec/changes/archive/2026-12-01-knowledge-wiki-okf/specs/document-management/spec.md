# Spec Delta

## ADDED Requirements

### Requirement: Source projection stays reconciled with the document

The system SHALL keep each ingested document's `Source` concept in sync with the document lifecycle: re-ingest updates the projection's metadata and source link, document deletion deprecates or removes the projection, and startup reconciles projections whose document no longer exists. Projection SHALL be idempotent — running it twice leaves the same bundle state.

#### Scenario: re-ingest updates projection

- **WHEN** a document is re-ingested with a new name or extracted text
- **THEN** its `Source` concept reflects the new metadata without creating a duplicate concept

#### Scenario: deleted document leaves no live projection

- **WHEN** a document is deleted
- **THEN** its projection is deprecated or removed so it is not presented as a current source

#### Scenario: startup reconciliation

- **WHEN** the server starts with a projection whose document id is missing
- **THEN** the orphan projection is deprecated or removed

### Requirement: Extracted text is not duplicated into the bundle

The `Source` concept body SHALL reference the document rather than embedding the full extracted text, so the SQLite document store remains the single copy of extracted text.

#### Scenario: source page references the document

- **WHEN** a `Source` concept is generated
- **THEN** its frontmatter carries the document id and its body summarizes or links the document instead of copying the full text
