# Spec Delta

## ADDED Requirements

### Requirement: Data-anchor entries are self-describing by kind on the catalog projection

The catalog projection SHALL carry each data-anchor entry's `anchorKind` and `anchorSource` through to the exported entry, so any presenting surface can layer by kind without re-deriving it. A field the source supplied SHALL NOT be dropped by the projection's field whitelist. This is the machine-face half of the `supply-catalog` presentation rule ("Sources lead, indicators fold").

#### Scenario: Kind survives to the machine face

- **WHEN** the export projects a data-anchor entry whose source carried a `kind`
- **THEN** the exported entry carries `anchorKind` equal to that kind and `anchorSource` equal to the source's native source name

#### Scenario: A source-kind entry is distinguishable from an indicator

- **WHEN** a consumer reads `catalog.json`
- **THEN** it can separate `source`-kind anchors from `indicator`-kind anchors by `anchorKind` alone, without string-matching names or summaries

### Requirement: Catalog provenance names a source face, not an internal address

Every catalog entry's `provenance.source` on the public machine and human surfaces SHALL be a logical label that names the source face (for example `market-listing`, `skills-catalog`, `mcp-catalog`, `daas-catalog`), matching the labels anchors and facades already carry. It SHALL NOT be an internal or loopback URL (a pod address such as `http://127.0.0.1:<port>/api/...`). The provenance `updatedAt` as-of date is unaffected.

#### Scenario: No internal address reaches the public surface

- **WHEN** any consumer reads a generated machine or human surface
- **THEN** no entry's `provenance.source` contains an internal host, port, or `127.0.0.1`/localhost address

#### Scenario: Labels match across species

- **WHEN** packs, skills, MCP servers, facades and data anchors are compared on provenance
- **THEN** every `provenance.source` is a logical face label, consistent in form across all species
