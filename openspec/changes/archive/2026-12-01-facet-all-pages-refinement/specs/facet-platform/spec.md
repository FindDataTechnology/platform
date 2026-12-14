# Spec Delta

## ADDED Requirements

### Requirement: The market's first screen shows content or a truthful state

The packs market (`#/packs`) SHALL present, within its first screen, either real entries or an explicit loading/empty/error state that names what is happening. A shelf of skeleton cards followed by blank space MUST NOT be the resting first impression once the request has settled. When the inventory is empty for the viewer, the empty state SHALL offer an actionable next step.

#### Scenario: settled data fills the first screen

- **WHEN** the market request has completed with visible packs
- **THEN** the first screen shows real entries, not only skeletons and empty space

#### Scenario: loading is bounded and named

- **WHEN** the market request is in flight
- **THEN** a structural skeleton matches the loaded layout and no large unexplained blank region sits below it

#### Scenario: an empty market offers a next step

- **WHEN** the viewer has no visible packs
- **THEN** the empty state offers an activatable path (for example, signing in to publish or browsing another species)

#### Scenario: a failed market names the failure

- **WHEN** the market request fails
- **THEN** the view names the failure and offers a retry

### Requirement: The domains view carries one clear action per card

Each domain card in `#/domains` SHALL carry a single primary action with a distinct label, and the page SHALL establish a visible hierarchy between the line group, the domain name, and the action. Repeating the identical secondary label on every card without a distinct page-level primary action MUST NOT be the only wayfinding.

#### Scenario: one primary action per card

- **WHEN** the domains view renders a line group with several domain cards
- **THEN** each card has exactly one primary action, and the page-level hierarchy is legible at a glance

#### Scenario: labels stay distinct from the page heading

- **WHEN** the page heading and the card actions render together
- **THEN** the card actions do not compete with the page's own title scale

### Requirement: Every detail surface reads as one document

A facet detail surface (pack, domain, MCP server, bench asset, ontology node, gallery item) SHALL present one page title, a bounded reading measure for its prose, and a clear separation between reading and acting. Code blocks and long identifiers MAY scroll horizontally; prose MUST NOT span the full container on wide viewports.

#### Scenario: prose keeps a readable measure

- **WHEN** a detail surface renders at 1440px
- **THEN** its prose column stays within a comfortable character count while code and identifiers remain scrollable

#### Scenario: reading and acting are separated

- **WHEN** a detail surface carries both explanatory prose and actions
- **THEN** the actions are visually distinct from the reading column and do not interrupt it

### Requirement: Every signed-in work surface offers a next step when empty

Each signed-in facet work surface (`#/mine`, `#/curate`, `#/fleets`, the team console) SHALL, when empty or failed, name the state and offer an activatable next step to where the work happens, in addition to any retry. A terminal "nothing here" sentence MUST NOT be the only content.

#### Scenario: an empty work surface routes to its next action

- **WHEN** a signed-in surface has no items
- **THEN** the empty state offers an activatable link to the next action

#### Scenario: a failed work surface keeps recovery

- **WHEN** a signed-in surface fails to load
- **THEN** it names the failure and offers a retry without losing the viewer's place

### Requirement: Facet pages share one shell rhythm

Every facet page SHALL use the shell's single heading scale and one page-level `h1`, the container tier assigned to its surface type, and the shared three-state and motion contract. A page MUST NOT introduce a second page-title scale or a private loading pattern.

#### Scenario: one title scale across pages

- **WHEN** any two facet pages render their page headers
- **THEN** both use the same heading scale and a single `h1` each

#### Scenario: states use the shared kit

- **WHEN** any facet page loads async data
- **THEN** it uses the same skeleton/empty/error shapes as the other facet pages

## MODIFIED Requirements

<!-- none: 不改既有 requirement 文本，新行为以上面 ADDED 叠加 -->
