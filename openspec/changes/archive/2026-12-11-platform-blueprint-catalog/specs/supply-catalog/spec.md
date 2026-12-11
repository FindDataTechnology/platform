# Spec Delta

## MODIFIED Requirements

### Requirement: One catalog read path for seven species

The facet catalog API family SHALL be the single catalog read path for all ten material species — `pack`, `skill`, `mcp`, `facade`, `data-anchor`, `bench-asset`, `plugin`, `component`, `domain`, `capability` — whose enumeration is versioned: new species extend the enumeration with a version bump and never overload an existing value. The versioned-extension rule has been exercised twice: `plugin` was appended as the sixth species (`SUPPLY_SPECIES_VERSION` 1→2), and `bench-asset` as the seventh (2→3); `component`, `domain` and `capability` were appended together as the eighth–tenth (`SUPPLY_SPECIES_VERSION` 3→4, `CATEGORY_ENUM_VERSION` 1→2, platform-blueprint-catalog), while the earlier species values keep their meaning unchanged. `bench-asset` is the published bench asset/ontology identity projection (the bench anonymous overview `assets[]`); it is an independent species, not a facet of another, and its addition does not reopen the "facade is never a separate `agent` species" rule below. Every presenting surface that lists materials (the facet storefront, the 壹座 market cabinets, the plaza export, the machine faces) SHALL read this projection rather than maintaining its own catalog source. The catalog SHALL NOT restate or reinterpret admission: each species admits through its own source of truth (packs via the market listing rule, skills and MCP servers via registry visibility, facades via the deployments public face, data anchors via the DAAS catalog face, bench assets via the bench anonymous overview, plugins via the dsh plugin catalogue — the operator-curated list of harness plugins, reviewed under the ecosystem curation runbook and ledger).

For the `plugin` species the source of truth SHALL be that curated catalogue, NOT package-manager metadata at runtime: the catalog SHALL NOT enumerate an installed module tree, a lockfile, or any package registry reachable from a running profile, and a catalogued plugin SHALL NOT be reported as supplied or installed merely because it appears in the catalogue. A catalogued plugin's presence in the enumeration SHALL mean "the operator has reviewed and may offer this plugin", never "this deployment runs it".

Within the `mcp` species, the projection SHALL also carry the registry's enabled aggregated faces (openspec: pack-face-references) as their own entries, distinguished by an explicit aggregated-face marker and carrying their member backends and alias count. An aggregated face entry SHALL NOT be presented as a backend server and SHALL NOT be deduplicated against a same-named backend entry - both may appear, each labelled for what it is. An aggregated face inherits the registry visibility rule (required groups, enablement): a face the viewer cannot use SHALL be absent, exactly as an ungranted server is.

#### Scenario: Cabinet and plaza agree on the catalog

- **WHEN** the same material is listed through the 壹座 market cabinets and through the plaza export in the same refresh window
- **THEN** both surfaces render it from the unified catalog projection with the same name, description, and provenance, and neither carries an entry the other cannot trace to the projection

#### Scenario: Species enumeration extension bumps the version

- **WHEN** the species enumeration is extended with `bench-asset` as the seventh material species
- **THEN** the catalog species enumeration SHALL report version 3 and the `bench-asset` value SHALL be present alongside the earlier values
- **AND** the values `pack`, `skill`, `mcp`, `facade`, `data-anchor`, and `plugin` SHALL keep their meaning unchanged

#### Scenario: v3 enumeration serves seven species and a branchable version

- **WHEN** a client reads the species enumeration route `/api/supply-catalog/species`
- **THEN** the response SHALL list exactly seven species and report version 3
- **AND** a client written against an earlier version SHALL be able to branch on the reported version number instead of assuming a fixed species count

#### Scenario: Aggregated faces appear as their own MCP entries

- **WHEN** the registry has an enabled face and the viewer may use it
- **THEN** the `mcp` projection carries an entry for it marked as an aggregated face with its member backends and alias count, and its connection endpoint is the face's aggregated endpoint

#### Scenario: A face and a same-named server both remain visible

- **WHEN** an enabled face and a backend server share a name
- **THEN** the projection carries two distinct entries, each labelled for what it is, and neither replaces the other

#### Scenario: Three blueprint species extend the enumeration

- **WHEN** the catalog is exported after the blueprint-species extension
- **THEN** `component` (from the facet-components capability index), `domain` (public domains from the domain catalog) and `capability` (the platform capability axes) each appear as their own category, with the versioned enumeration bumped (never overloading an existing value), and every entry passes the same G2 annotation-shape gate as the older species
