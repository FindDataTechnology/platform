# Spec Delta — agent-materials-plaza

## MODIFIED Requirements

### Requirement: The human face is a five-locale static site with a fixed narrative structure

The plaza's human face SHALL be an entry view rendered by the facet web shell at its hash root `#/`,
serving five locales (zh-CN, en, es, fr, ja) with locale parity enforced by the shell's locale gate.
It SHALL NO LONGER be a standalone static site with its own root path: the supply domain has one
product address, and the entry view is part of that shell, not a second page competing for `/`.

The entry view SHALL present, in order: the **capability-domain overview** (the platform's overall
solution — one card per capability domain, per the `capability-domain-map` capability, rendered as the
lead narrative chapter); the material narrative (what a material is, the five species as one card each
with a concrete example); the supply mechanism chain in four segments (publish → obtain → run → serve),
each explained from the material's perspective; the product's team-template and creation-path
narrative; and the dual audience section (human paths and AI paths). No locale SHALL fall back to
another locale's text.

The entry view SHALL NOT embed the full inventory. It MAY carry a **bounded preview** that counts the
species and routes into the catalog; it MUST NOT render a species' full list. The inventory itself
lives in the shell's single catalog view (`#/catalog`), which carries the per-species tabs, the
official/facade badges, the category filtering, the search, and the per-species counts. The
capability-domain overview SHALL NOT embed the full inventory either: it routes into the catalog and
states no per-domain material count.

A preview entry's display name and its one-sentence description SHALL be carried in every locale the
export serves, and the shell SHALL render the entry in the reader's current locale. One preview block
SHALL NOT mix languages: a species whose copy exists in the requested locale SHALL NOT fall back to
another locale's sentence while a sibling entry on the same card renders in the requested locale.

The narrative sections SHALL be static. A viewer MUST be able to read the whole narrative and reach
the rest of the shell with every catalog source unreachable — the entry view SHALL NOT depend on any
material fetch to render.

#### Scenario: Five locales render complete pages

- **WHEN** a visitor opens the entry view in each of the five locales
- **THEN** every section renders fully in the requested locale, and the locale gate reports key parity across all five

#### Scenario: The narrative reads without a catalog

- **WHEN** every catalog source is unreachable or slow
- **THEN** the narrative sections and the shell navigation render identically, and no section of the entry view is missing or empty

#### Scenario: The mechanism chain explains infrastructure through materials

- **WHEN** a reader follows the supply mechanism section
- **THEN** each of the four segments states what the mechanism does for the materials (e.g. publish freezes an immutable version snapshot) rather than presenting an architecture lecture

#### Scenario: The capability-domain overview leads the narrative

- **WHEN** a visitor opens the entry view
- **THEN** the capability-domain overview renders as the first narrative chapter, ahead of the material narrative, one card per capability domain with its truthful entry and boundary, and with no full-inventory list embedded

#### Scenario: Hero carries the species inventory

- **WHEN** the entry view's preview loads with a valid source
- **THEN** it shows the per-species counts (agents/packs, skills, MCP services, facades, official data) and the tool count, not only a single pack count

#### Scenario: Species tab filters the gallery

- **WHEN** a visitor selects the skills or MCP species tab in the catalog
- **THEN** the catalog narrows to that species and the other species' cards are hidden, with counts per tab visible

#### Scenario: Hostname preselects the species

- **WHEN** a visitor arrives through `skills.finddatatech.cloud`
- **THEN** the redirect carries the skills species preselection and the catalog opens on it, while the bare canonical address opens the entry view unfiltered

#### Scenario: Preview entries speak the reader's language

- **WHEN** a visitor opens the catalog's 全部 tab in a non-Chinese locale
- **THEN** every preview entry's name and sentence render in that locale, and no entry on the page renders in a different language from its siblings

#### Scenario: A material link still resolves

- **WHEN** a reader follows any material's self-contained page link from the catalog
- **THEN** that page is served at its unchanged address, independent of which view renders the link
