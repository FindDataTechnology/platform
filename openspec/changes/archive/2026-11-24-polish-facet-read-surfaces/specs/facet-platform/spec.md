# Spec Delta — facet-platform

## MODIFIED Requirements

### Requirement: One container grid spends the viewport

The facet web shell SHALL lay every view on a single shared container grid so that no view wastes the viewport while a sibling fills it. Content views (intro, docs) SHALL fill the container with a two-part composition — navigational rail plus reading measure — rather than a narrow measure centered with unused margins on both sides, and their reading measure SHALL stay within a comfortable line length. Listing surfaces (packs market, curation board, creator console) SHALL use the project's existing responsive ladder so entries tile in multiple columns on wide viewports instead of one full-width column. The three-pane creation face SHALL spend the available width and SHALL NOT stack redundant chrome above its own toolbar. At narrow viewports every view SHALL collapse to a single column with no page-level horizontal scrolling.

Collapsing to a single column SHALL be stated in the grid itself, not left to the implicit column the browser derives before the first responsive breakpoint: a grid that names only `sm:`/`md:`/`lg:` column counts renders its implicit columns at the widest child's minimum content width, which on the market and catalog surfaces reaches beyond the viewport. Every listing grid SHALL therefore declare a single-column base, and every grid child that holds text SHALL be allowed to shrink below its minimum content width.

A reading measure SHALL be bounded by character count, not by the container: the detail page's prose column SHALL NOT exceed a comfortable line length merely because the viewport is wide.

#### Scenario: a wide viewport is tiled

- **WHEN** the packs market renders at a viewport of 1920px
- **THEN** pack entries appear in at least three columns, and no entry's text line spans the full container width

#### Scenario: content views fill the container

- **WHEN** the intro or the docs view renders at a viewport of 1920px
- **THEN** the content occupies the shared container with a rail beside the reading measure, rather than a narrow centered column with unused margins on both sides

#### Scenario: the creation face has one header

- **WHEN** a viewer opens `#/studio`
- **THEN** exactly one row of shell/face chrome appears above the three-pane work area, and the work area uses the remaining width

#### Scenario: narrow viewports stay usable

- **WHEN** any view renders at a viewport of 375px
- **THEN** content collapses to a single column and the page does not scroll horizontally

#### Scenario: every listing view collapses at the narrowest breakpoint

- **WHEN** the entry view, the packs market, or the catalog renders at a viewport of 390px
- **THEN** the document's scroll width equals its client width on each of the three views, in each of the five locales

#### Scenario: the detail prose keeps a readable measure

- **WHEN** the pack detail page renders at a viewport of 1440px
- **THEN** its prose column stays within a comfortable character count and is narrower than the full container, while code blocks remain horizontally scrollable

## ADDED Requirements

### Requirement: Catalog entries carry the material's own name

Every catalog card SHALL show the material's display name, drawn from that species' authoritative read face and rendered in the reader's current locale. A card whose title is a machine identifier SHALL NOT be rendered. For a pack the authoritative read face is the market listing projection, so the same pack reads identically in the catalog and in the market.

#### Scenario: A pack card names the pack, not its id

- **WHEN** a viewer opens the catalog's pack species tab
- **THEN** every card's title is the pack's display name, and no card's title is the pack's identifier

#### Scenario: One material carries one name

- **WHEN** the same pack is listed in the catalog and in the market
- **THEN** both surfaces show the same name for it

#### Scenario: Counts and admission do not change

- **WHEN** the catalog's species tabs render after this requirement takes effect
- **THEN** each tab's count and its listed entries are the same set the tab listed before, and every depth-capable entry still reaches its depth view

### Requirement: Catalog entry copy follows the reader's locale

Every catalog card's one-sentence description SHALL be rendered in the reader's current locale. For a species whose copy rides a five-locale annotation, the card SHALL resolve that locale before falling back to the Chinese track, and SHALL NOT read a top-level field the annotation supersedes. A card whose copy is in a different language from the requested locale SHALL NOT be rendered when that species' read face carries the requested locale.

#### Scenario: A localized card renders localized copy

- **WHEN** a viewer opens the catalog in a non-Chinese locale for a species whose read face carries that locale
- **THEN** the card's name and description render in that locale

#### Scenario: One card never mixes languages

- **WHEN** a card renders in a locale its species' read face covers
- **THEN** both its name and its sentence are in that locale

### Requirement: The detail page reads as a document

The pack detail page's heading structure SHALL be continuous — a section heading SHALL NOT skip a level below the page's own title — so the document outline reflects the reading order. Its outline rail SHALL remain available to the reader while the prose scrolls, so that a reader deep in the page can still reach another section without scrolling back. Horizontal overflow of the shell's own chrome SHALL NOT be introduced by the rail at narrow viewports, where the rail is not rendered at all.

#### Scenario: the outline stays reachable while reading

- **WHEN** a viewer scrolls the detail page past the first viewport at a viewport of 1440px
- **THEN** the outline rail is still visible and each of its entries jumps to its section

#### Scenario: section headings nest directly under the page title

- **WHEN** the detail page renders any of its sections
- **THEN** every section heading is one level below the page's own title, with no skipped levels in the document outline
