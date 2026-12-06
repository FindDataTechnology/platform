# knowledge-onboarding Specification

## Purpose
Turns an existing repository's prose into a curated, navigable knowledge bundle: a documented selection of documents, mapped to house types with provenance, plus a generated map that makes every concept reachable.

## Requirements

### Requirement: Onboarding imports a documented selection, not the whole repo

The import command SHALL import from an explicit, documented set of sources: `docs/`, `docs/adr/`, the repository `CONTEXT.md`, and an explicitly configured list of `openspec/specs` paths. It MUST NOT import every Markdown file it can reach, and unknown or excluded paths SHALL be reported rather than silently skipped.

#### Scenario: Curated set is imported

- **WHEN** the import runs against a repository
- **THEN** only files under the documented source set become concepts
- **AND** the command reports how many candidates were skipped and why

#### Scenario: Unlisted spec is not pulled in

- **WHEN** an `openspec/specs` capability is not in the configured list
- **THEN** it is not imported, even though it is Markdown under the repo

### Requirement: House-type mapping and source provenance

Each imported concept SHALL be assigned a house type by a documented mapping (ADRs → `Decision`, `CONTEXT.md` → `Explanation`, guides/runbooks → `Howto` or `Runbook`, reference material → `Reference`), and SHALL record its repository-relative path in `sources[].resource`. A type outside the house set SHALL be tolerated and displayed as a generic concept.

#### Scenario: ADR becomes a decision

- **WHEN** a file under `docs/adr/` is imported
- **THEN** its concept carries `type: Decision` and a `sources` entry naming the file path

#### Scenario: Unknown mapping does not reject the file

- **WHEN** a source has no matching house type
- **THEN** it is imported with a tolerated type and remains readable

### Requirement: Import is idempotent

Running the import twice against unchanged sources SHALL leave every concept file byte-identical. The first import's `generated` timestamp SHALL be preserved, and a changed source SHALL produce exactly one updated concept rather than a duplicate.

#### Scenario: Second run changes nothing

- **WHEN** the import runs again with no source change
- **THEN** it reports zero imports and the bundle files are unchanged

#### Scenario: Changed source updates in place

- **WHEN** one source file changes
- **THEN** its concept is rewritten in place and no second concept appears

### Requirement: Generated index.md map

The import SHALL generate `index.md` as a reserved map that lists every concept, grouped by directory space and then by `type`, with a Markdown link to each concept id. Generation SHALL be deterministic: the same bundle produces the same `index.md`. The generated map is not a concept and MUST NOT be hand-edited as a source of truth.

#### Scenario: Every concept is reachable

- **WHEN** the map is generated for a bundle of N concepts
- **THEN** `index.md` contains a link to each of the N concepts and the lint orphan rule no longer fires for them

#### Scenario: Regeneration is stable

- **WHEN** the map is generated twice without bundle changes
- **THEN** the two files are byte-identical

#### Scenario: Hand edits are replaced, not merged

- **WHEN** an author adds a note directly to the generated `index.md` and regeneration runs
- **THEN** the note is not preserved and the author is directed to a non-reserved map page

### Requirement: Import writes only inside the bundle

The import MUST resolve every target path inside the configured bundle directory, MUST NOT follow symlinks out of the source repository, and MUST leave the source files unchanged.

#### Scenario: Source is untouched

- **WHEN** the import completes
- **THEN** every source file has the same bytes and mtime relationship as before the run

### Requirement: Production seed configuration is reusable data

The curated import SHALL accept a seed configuration file naming the source set and spec list, so the production seed is reproducible without remembering CLI flags. An invalid or missing config SHALL fail with a named error before writing anything.

#### Scenario: Config drives the import

- **WHEN** the seed runs from a configuration file
- **THEN** exactly the configured sources/specs are imported and the run prints the config path

#### Scenario: Missing config is explicit

- **WHEN** the named config file does not exist
- **THEN** the command fails before any write
