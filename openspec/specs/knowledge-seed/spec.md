# knowledge-seed Specification

## Purpose
Puts a documented, reproducible real corpus and a link structure into the knowledge bundle so the product can be used and evaluated, not just exercised with test pages.

## Requirements

### Requirement: Documented seed set

The seed command SHALL import an explicit, documented selection of repository prose (docs, ADRs, selected specs, CONTEXT) into the target bundle. The selection MUST be declared as data (a source list and a spec list), not as an ad-hoc command line, and SHALL be reported before import.

#### Scenario: Seed is reproducible

- **WHEN** the seed command runs twice over unchanged sources
- **THEN** the second run reports zero imports and leaves every concept byte-identical

#### Scenario: Selection is visible

- **WHEN** the seed runs
- **THEN** it prints the selected sources/specs and skipped count

### Requirement: Structure seeding

The seed SHALL generate the bundle map and SHALL add curated MOC concepts that link domain groups. At the current corpus scale the bundle SHALL contain at least 100 resolved concept links, and the generated map SHALL link every concept.

#### Scenario: Link target met

- **WHEN** seeding completes
- **THEN** resolved links are at least the documented target and `index.md` covers all concepts

#### Scenario: MOC pages are navigable

- **WHEN** a user opens a MOC concept
- **THEN** its links open the member concepts

### Requirement: Seed provenance

Every seeded concept SHALL record its repository source path in `sources[].resource`. Concepts created only as MOC/navigation SHALL declare `type: MOC` and their authored purpose.

#### Scenario: Source path is recorded

- **WHEN** a seeded concept is read
- **THEN** its sources name the repository path it came from
