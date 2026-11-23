# Spec Delta — facet-platform

## MODIFIED Requirements

### Requirement: The material catalog is one page, loaded one species at a time

The shell SHALL present every material species in **one** catalog view at `#/catalog`, addressed by
species tabs, with search and per-species counts. It SHALL NOT split the species across two different
views with two different presentations and two different data paths.

The set of species tabs SHALL be exactly the species this deployment can actually list. A species
whose endpoint this shell does not serve SHALL NOT appear as a tab, and prose SHALL NOT name a species
count larger than the tab row. A species that exists only on the 壹座 surface SHALL NOT be counted on
the facet surface.

The catalog SHALL load **one species at a time**: selecting a species tab fetches that species' own
endpoint and nothing else. The 全部 tab SHALL NOT fetch the full inventory; it SHALL present each
species' count and a short preview, and route the viewer into the species they choose. This bound is
a requirement, not an optimisation: an unbounded catalog once rendered 822 cards inline and pushed
the page to 32,600px — forty viewports — burying every section below it.

The 全部 tab SHALL, for each species, present something a viewer can decide on — that species'
one-sentence description, its count, or a preview entry. A card whose only content is an instruction
to open it SHALL NOT be rendered: a control that says "open this" carries no information about what
is behind it.

A material that has a **depth view** (its own tool surface, licence and tier) SHALL be reachable
into that depth from its card in the catalog. A catalog that lists a species but cannot reach its
depth SHALL NOT be considered complete for that species.

The catalog SHALL keep three invariants the previous surfaces had:

- **every species is present** — a species appearing in the supply enumeration appears here;
- **admission is each species' own** — the catalog SHALL NOT invent or restate an admission rule,
  and an entry a viewer may not see MUST NOT be listed for that viewer;
- **never an empty list while a source answers** — a failed fetch renders an explicit error, never a
  blank grid that reads as "this species has nothing".

The retired `#/mcp` address SHALL redirect to `#/catalog`, and any address that used to open the MCP
catalog SHALL keep resolving to a view that lists MCP servers.

The species names used by the tabs SHALL be the same names the species' own descriptions and the
intro view use. One species SHALL NOT carry two different words on two surfaces of the same shell.

A species whose entries differ sharply in browsing value (a small set of sources beside a large set
of individual data points) SHALL present the browse-worthy subset by default and fold the remainder
behind an affordance that states its total. Folding SHALL NOT cut the data face: the species'
endpoint continues to return every entry, and the machine surfaces are unaffected.

Where two species stand in a **staged relationship** — the same material as something obtainable and
as something already running — the catalog SHALL state that relationship in one sentence next to the
species. It SHALL NOT leave a reader to infer whether the two are duplicates, and it SHALL NOT merge
them: the running stage carries runtime state the obtainable stage does not.

Every species tab SHALL carry a **readable one-sentence description** of what that species is. A
species whose description is absent SHALL NOT be rendered as a bare label: a reader encountering an
unfamiliar species name must be able to learn what it means without leaving the view.

#### Scenario: one catalog carries every species

- **WHEN** a viewer opens `#/catalog`
- **THEN** every species in the supply enumeration has a tab, and each tab lists that species' own entries
#### Scenario: a species tab fetches only its own source

- **WHEN** a viewer selects a species tab
- **THEN** only that species' endpoint is fetched
#### Scenario: the 全部 tab does not load the whole inventory

- **WHEN** a viewer opens the 全部 tab
- **THEN** the catalog shows per-species counts and previews without fetching the full inventories
#### Scenario: a depth-capable material reaches its depth

- **WHEN** a species that declares a depth view lists an entry
- **THEN** the entry's card reaches that depth view
#### Scenario: an invisible entry stays invisible

- **WHEN** an entry is not visible to the requesting viewer
- **THEN** the catalog does not list it
#### Scenario: a failed fetch is an error, not an empty species

- **WHEN** a species' source fails to answer
- **THEN** the catalog renders an explicit error for that species, never a blank grid
#### Scenario: the retired address still resolves

- **WHEN** a viewer opens the retired `#/mcp` address
- **THEN** it resolves to a view that lists MCP servers

#### Scenario: every species explains itself

- **WHEN** a viewer opens any species tab
- **THEN** the tab carries a one-sentence description of that species, never an absent string

#### Scenario: a staged relationship is stated, not inferred

- **WHEN** the catalog presents a species that is the running stage of another species' material
- **THEN** the catalog states that relationship in one sentence beside the species
- **AND** the two species remain separate tabs, each keeping its own state

#### Scenario: a low-value tail folds without cutting the data

- **WHEN** a species mixes a small browse-worthy subset with a large tail of individual entries
- **THEN** the catalog lists the subset by default and folds the tail behind an affordance naming its total
- **AND** the species' endpoint still returns every entry

#### Scenario: one species, one name

- **WHEN** a species' name appears in the tab row, in its description, and in the intro view
- **THEN** all three use the same word

#### Scenario: the tab row is the counted set

- **WHEN** a deployment's shell serves five species endpoints while the supply enumeration names six
- **THEN** the tab row carries five tabs and the page prose says five, not six

#### Scenario: the 全部 card carries a fact

- **WHEN** a viewer opens the 全部 tab
- **THEN** each species card carries that species' description or a preview entry, not only an instruction to open it
