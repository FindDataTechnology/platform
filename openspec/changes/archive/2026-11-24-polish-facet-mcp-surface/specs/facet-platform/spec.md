# Spec Delta

## MODIFIED Requirements

### Requirement: MCP catalog cards on the facet surface

The facet surface SHALL present the supply spine's MCP servers as cards — name, description, connection endpoint reference, required group when present, the declared tool count, and the "when to use" guidance when the entry carries it — read directly from the unified spine store (openspec: supply-store) instead of aggregated from the registry, honoring the same visibility gating the spine enforces for the viewing identity. When a spine entry carries a supply annotation (per `supply-annotation-overlay`), the card SHALL render the annotation's human track for the resolved locale (request `locale` parameter > `Accept-Language` > zh; missing locale falls back to zh, unannotated entries fall back to the stored raw text); the raw stored name and description SHALL remain visible in the depth view. Each card SHALL open a per-server depth view carrying: the server's tool surface (each tool's name and description, as stored on the spine entry; when a tool carries an annotation, its localized human label and summary SHALL render alongside the raw name and the raw name SHALL NOT be replaced; a server whose tool snapshot is absent renders an explicit "not captured" note rather than an empty list), its provenance (license and provider organization when the entry carries them; an entry without them SHALL render an explicit "not declared" mark, never an invented value), its required group and hosting tier as declared, and its endpoint with the connection essentials. The catalog and depth data SHALL be fetched with an explicit `locale` parameter derived from the surface's own locale selection, and a locale change SHALL refetch the data — the annotation language SHALL follow the user's chosen locale, not merely the browser's `Accept-Language`. The depth data SHALL load on demand — the card list payload SHALL NOT carry the tool surface. On large tool surfaces the depth view SHALL present tools in a space-efficient multi-column layout with per-tool descriptions constrained to a readable preview that expands on demand, and SHALL offer client-side filtering and grouping by tool-name prefix (a zero-data signal) — scanability governs density; when the surface renders more than one group, the depth view SHALL additionally carry an in-page jump navigation naming every group with its member count and moving the reader to that group; localized annotation labels lead where present and the raw name SHALL remain visible. The facet surface is the host of the registration truth for this species: entry writes pass only through the spine write gate with identity and audit, and the registry's software, domain, and deployment location remain unchanged (ADR-0015).

The facet surface SHALL additionally present a skills catalog: the spine store's skills as a browsable listing — name, description, upstream source repository when declared, author when declared, tags — under the same visibility gating (public entries visible anonymously; group-gated entries visible to a viewer whose identity carries a matching group). When a skill carries a supply annotation, its human track SHALL render for the resolved locale with the same fallback chain; unannotated skills render their stored raw text. The skills listing SHALL carry the provenance marks openspec: ecosystem-curation promises (upstream repository and license visible; ecosystem vs FindData-official distinguishable), and SHALL be read-only like the MCP surface: skill writes pass only through the spine write gate.

#### Scenario: Visible MCP servers appear as cards

- **WHEN** a visitor opens the facet surface's MCP section
- **THEN** spine store MCP servers visible to that identity are listed as cards with their endpoint reference

#### Scenario: Cards are read-only

- **WHEN** the facet surface is used by any identity
- **THEN** no spine entry is created, modified, or deleted except through the spine write gate, which carries the acting identity and audit

#### Scenario: The depth view carries the tool surface and provenance

- **WHEN** a visitor opens a server's depth view
- **THEN** every captured tool renders with its name and description, and the license, provider organization, required group, and endpoint render as declared on the spine entry

#### Scenario: Annotated entries render the resolved locale

- **WHEN** a visitor requests the catalog with `locale=en` for a server whose annotation carries zh and en tracks
- **THEN** the card renders the en human name and summary
- **WHEN** the same entry is requested with `locale=ja`
- **THEN** the card renders the zh track (no third-language fallback)

#### Scenario: Unannotated entries render byte-identical

- **WHEN** a visitor opens the catalog with any locale for an entry without annotations
- **THEN** the rendered name and description equal the stored raw text, exactly as before the annotation layer existed

#### Scenario: Missing metadata renders honestly

- **WHEN** a server's spine entry has no license, no provider organization, or no captured tool snapshot
- **THEN** the depth view renders an explicit not-declared / not-captured mark for that field, never an empty area and never an invented value

#### Scenario: The tool surface is loaded on demand

- **WHEN** a visitor opens the MCP section without opening any depth view
- **THEN** the card list renders without the tool surfaces; opening a depth view loads that server's tools

#### Scenario: Locale switch refetches data in the chosen locale

- **WHEN** a visitor whose browser prefers Chinese switches the surface locale to English
- **THEN** the catalog and depth data are refetched with `locale=en` and annotated entries render their English human track — chrome and data flip together

#### Scenario: Large tool surfaces group and filter

- **WHEN** a depth view carries a tool surface of over fifty tools
- **THEN** tools render in a multi-column layout grouped by name prefix with a client-side filter, and the filter narrows the list as the visitor types

#### Scenario: Long descriptions fold and expand

- **WHEN** a tool's description (annotated summary or raw text) exceeds the preview constraint
- **THEN** it renders clamped with an expand affordance; expanding reveals the full text and the raw name stays visible throughout

#### Scenario: Cards distinguish scale and state the entry point

- **WHEN** two servers with very different tool counts are listed — one with a single tool, one with a hundred or more
- **THEN** each card states its own declared tool count and its own "when to use" guidance, so the two cards are distinguishable without opening either
- **WHEN** a server carries no declared tool count or no "when to use" guidance
- **THEN** that card omits the item rather than rendering a zero or an invented sentence

#### Scenario: A large tool surface carries a jump navigation

- **WHEN** a depth view renders more than one tool group
- **THEN** a jump navigation lists every group with its member count, and selecting one moves the reader to that group's block without leaving the view

#### Scenario: Skills render with provenance

- **WHEN** a visitor opens the skills catalog
- **THEN** each visible skill renders with its description, upstream repository and author when declared, and tags; ecosystem entries are distinguishable from FindData-official entries by their provenance mark

#### Scenario: Skills gating follows the viewer's identity

- **WHEN** an anonymous visitor and a viewer with a required group each open the skills catalog
- **THEN** public skills appear for both, and group-gated skills appear only for the viewer whose identity carries a matching group

#### Scenario: The skills surface is read-only

- **WHEN** the facet surface's skills catalog is used by any identity
- **THEN** no spine skill entry is created, modified, or deleted except through the spine write gate


## ADDED Requirements

### Requirement: Tool search spans servers, not just one

The catalog surface SHALL offer a tool search answering over every MCP server the viewer can see, so a person who knows a tool's name or subject but not its server can find it. It SHALL match the raw tool name, the annotated human label and summary, and the stored description, and SHALL serve results under the same visibility rule and locale fallback chain as the card list.

#### Scenario: A tool is findable without knowing its server

- **WHEN** a visitor searches a term that appears only in a tool's label or description on a server whose own card text does not contain that term
- **THEN** the matching tool is returned, naming its server, even though no server card mentions the term

#### Scenario: Search respects visibility

- **WHEN** a server is invisible to the viewer
- **THEN** none of its tools appear in search results, and the result set does not disclose how many matches it contributed

#### Scenario: Search speaks the surface's locale

- **WHEN** the surface locale is English and a matched tool carries an English annotation
- **THEN** the result renders the English human label and summary, not the zh track

### Requirement: A tool search result leads into its server

Each tool search result SHALL name the server the tool belongs to, and selecting it SHALL open that server's depth view with the matching tool already filtered into view. The search SHALL be read-only.

#### Scenario: A result leads into that server's depth

- **WHEN** the visitor selects a search result
- **THEN** that server's depth view opens with its filter set to the matching tool, so the tool is already on screen

### Requirement: A skill card reaches the skill's own depth

A skill listed in the catalog SHALL open a detail panel from its card, carrying the skill's full description, its upstream source repository, author, version, tags, and license when declared — rendered honestly, with an explicit "not declared" mark for any absent field and never an invented value. The panel SHALL NOT require a network request beyond the catalog data already loaded, and SHALL NOT route the reader to another view to learn what the skill is. The listing SHALL remain read-only.

#### Scenario: A skill card opens the skill's detail

- **WHEN** a visitor selects a skill card
- **THEN** a detail panel opens inside the catalog showing that skill's declared description and provenance, without a navigation away from the catalog

#### Scenario: Absent provenance renders honestly

- **WHEN** a skill declares no author, no version, or no license
- **THEN** the panel renders an explicit not-declared mark for that field rather than an empty area or a placeholder value
