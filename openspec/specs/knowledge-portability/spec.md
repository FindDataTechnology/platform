# knowledge-portability Specification

## Purpose
Makes the knowledge bundle portable: a deterministic archive out, a validated import in, with an explicit conflict policy and an honest report, so a bundle can be backed up, migrated, or handed to another deployment without hand-copying files.

## Requirements

### Requirement: Deterministic bundle export

The system SHALL export the bundle's Markdown files as a gzip-compressed tar archive. Entries SHALL be ordered deterministically, SHALL contain only files inside the bundle, and two exports of an unchanged bundle SHALL be byte-identical.

#### Scenario: Export round-trips

- **WHEN** a bundle is exported and the archive extracted
- **THEN** the extracted Markdown files match the bundle, and exporting twice yields identical bytes

#### Scenario: Reserved map is included but regenerable

- **WHEN** the exported archive contains `index.md`
- **THEN** importing it regenerates the map rather than treating it as a concept

### Requirement: Import validates every entry

An import SHALL accept only relative `.md` paths that resolve inside the bundle. It MUST refuse absolute paths, `..` segments, symlinks, non-Markdown entries, and archives exceeding the documented size or entry count. A refused archive SHALL leave the bundle unchanged.

#### Scenario: Traversal is refused

- **WHEN** an archive contains `../outside.md` or an absolute path
- **THEN** the import is refused with a report and no file is written

#### Scenario: Oversized archive is refused

- **WHEN** the archive exceeds the documented size or entry cap
- **THEN** the import is refused before writing anything

### Requirement: Conflict policy is explicit

The import SHALL default to `skip`: an existing concept with identical bytes is counted skipped; an existing concept with different bytes refuses the whole import with a report naming it. `overwrite` MAY be requested explicitly; only then are differing concepts replaced.

#### Scenario: Identical concept is skipped

- **WHEN** an imported concept already exists with the same bytes
- **THEN** it is reported as skipped and the file is not rewritten

#### Scenario: Divergent concept refuses by default

- **WHEN** an imported concept exists with different bytes and mode is not overwrite
- **THEN** the import refuses and writes nothing

#### Scenario: Overwrite replaces

- **WHEN** the caller explicitly requests overwrite
- **THEN** the differing concept is replaced and reported as imported

### Requirement: Import report

The import SHALL report counts and ids for imported, skipped, and refused entries with reasons. The report SHALL be returned even when the import refuses, and a refusal SHALL NOT partially apply.

#### Scenario: Report explains a refusal

- **WHEN** an import is refused because a concept diverged
- **THEN** the report names the concept and says the bundle was not changed

### Requirement: Import is reindexed

After a successful import the derived index SHALL be rebuilt and the generated map regenerated, so imported concepts are searchable immediately.

#### Scenario: Imported concept is searchable

- **WHEN** an import adds a concept
- **THEN** it appears in the knowledge list and search without a restart
