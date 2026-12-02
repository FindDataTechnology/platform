# knowledge-publication Specification

## Purpose
An explicit, anonymous, read-only projection of selected knowledge: a published snapshot or static page served without authentication, separate from the live shared bundle and stripped of private fields and provenance internals.

## ADDED Requirements

### Requirement: Publication is explicit and separate from the live bundle

The system SHALL produce a publication only when a concept is explicitly published for public reading. The publication MUST be a separate artifact from the live shared bundle; publishing for the public MUST NOT alter the owner's concept or the team shared copy.

#### Scenario: Only explicitly published concepts appear publicly

- **WHEN** a concept is shared with the team but not explicitly published publicly
- **THEN** it does not appear in the public projection

#### Scenario: Live copies are untouched

- **WHEN** a concept is published for public reading
- **THEN** the owner's file and the team shared copy are byte-unchanged

### Requirement: Public projection strips private fields

The public projection SHALL include only reader-facing content: type, title, description, status, and body. It MUST omit provenance internals such as `sources`, `generated`, `verified`, `audience`, local paths, and any field not required for reading.

#### Scenario: Provenance is not exposed

- **WHEN** a concept with `sources`, `generated`, `verified`, and `audience` is published publicly
- **THEN** the public projection contains none of those fields

### Requirement: Anonymous read-only route

The system SHALL serve the public projection without authentication through a dedicated route with its own health probe and cache behavior. The route MUST be read-only and MUST NOT expose any concept that was not explicitly published.

#### Scenario: Anonymous reader can read a published page

- **WHEN** an unauthenticated request asks for an explicitly published concept
- **THEN** the published projection is returned

#### Scenario: Unpublished id is not found anonymously

- **WHEN** an unauthenticated request asks for an id that was never published publicly
- **THEN** the response is not found
