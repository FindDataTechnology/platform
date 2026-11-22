# Spec Delta

## MODIFIED Requirements

### Requirement: Browse, search, and inspect

Every authenticated user SHALL be able to list published packs (name, description, tags, author identity, latest version, last publish time), search them by name or tag, and open a **pack detail page** — excluding private packs the requester does not own (openspec: pack-visibility; admins see all). Unauthenticated visitors SHALL be able to list, search, inspect, and download the content of public packs without any account; private and unlisted packs SHALL remain invisible to them.

The detail SHALL be a **page addressed by the pack's identity** (`#/packs/<id>`), not a modal overlay: it SHALL be deep-linkable, reloadable, and shareable, and it SHALL present its sections as a navigable outline rather than one undifferentiated scroll column. A visitor SHALL be able to reach any section of the detail without traversing the ones above it.

The detail page SHALL return the full manifest of the latest version, including the complete body of every skill, so a subscriber can inspect exactly what will be installed before subscribing; a skill's auxiliary file set SHALL be represented in the detail payload as its file inventory (relative paths), with every file's content fetchable on demand under the same visibility rules as the detail itself — nothing installed by the pack is hidden from inspection, and no auxiliary content rides the default payload.

The detail page SHALL additionally render a usage-guide card when the client's guide content module contains an entry for that pack's id: the card presents the pack's three-step guide (prepare / ask / get) with the pack's own-language body content and i18n-resolved chrome labels. The card is informational only — a pack without guide content SHALL render the detail page exactly as before, with no guide card.

The listing SHALL carry each pack's curation category and featured flag, and browsing SHALL offer filtering by category and a featured presentation (openspec: pack-marketplace, Packs carry a curation category and featured flag). Listing summaries SHALL additionally carry `agentCount` (the latest version's declared agent count), and browsing SHALL offer an agent-count filter (1 / 2-3 / 4+) whose state lives in the `agents` URL query parameter; summaries without an agent count pass through unfiltered. When a pack's manifest declares `cluster` metadata, the detail page SHALL render a cluster section — cluster name, description, member count, the default members, and a toggle revealing the optional members (openspec: marketplace-cluster-view); packs without cluster metadata render exactly as before.

The detail page SHALL carry a **version-history section as a first-class section**, not a collapsed disclosure: it lists the pack's published versions in order, and for any version the viewer selects it SHALL present that version's manifest snapshot, so the current and an earlier version can be compared. The version list SHALL NOT be part of the default detail payload — it loads when the page renders its version section. Each version SHALL show its number, publish time, publisher identity, and the version's note when one is present. Version history SHALL follow the same visibility rules as the detail itself: reachable anonymously for public packs, reachable to the owner (and admins) for their own private or unlisted packs, invisible otherwise. Historical versions are read-only: inspection only, never an install action for a non-latest version.

Whether the detail page offers trading actions SHALL be decided by **the viewer's identity**, not by which view the viewer arrived from: a signed-in viewer sees subscribe, install and version selection; a visitor without a session sees the same detail read-only, with the trading actions replaced by a statement that signing in enables them. The catalog and the market SHALL link to the same detail address for the same pack, carrying no origin parameter.

#### Scenario: Search by tag

- **WHEN** a user searches the marketplace for the tag `法律`
- **THEN** the listing contains exactly the published packs tagged `法律` visible to that user

#### Scenario: Skill bodies are inspectable before subscribe

- **WHEN** a user opens the detail page of a pack
- **THEN** every skill's full content, every MCP reference with its required group if any, and every agent entry are visible before any install happens

#### Scenario: File inventory rides the detail, contents load on demand

- **WHEN** a user opens the detail page of a pack whose skill carries five auxiliary files
- **THEN** the detail payload lists the five file paths for that skill and does not inline their contents
- **AND** each file's content is fetchable on demand with the detail's own visibility, including anonymously for public packs

#### Scenario: Anonymous visitors see public packs only

- **WHEN** an unauthenticated visitor browses or searches the marketplace, opens a public pack's detail, or downloads a skill body
- **THEN** public packs are listed, inspectable, and downloadable without a credential
- **AND** private packs and unlisted packs are absent from every response

#### Scenario: Guide card renders for a covered pack

- **WHEN** the user opens the detail page of a pack whose id has guide content in the client content module
- **THEN** the detail page SHALL show the usage-guide card with the pack's three-step guide
- **AND** the card SHALL offer no subscribe, install, or navigation actions

#### Scenario: No card for uncovered packs

- **WHEN** the user opens the detail page of a pack with no guide content
- **THEN** the detail page renders exactly as it would for any other pack, with no empty or placeholder card

#### Scenario: Filtering by curation category

- **WHEN** the user filters the listing by a curation category
- **THEN** only the packs carrying that category are listed, and the filter state survives the round trip into a detail page and back

#### Scenario: Version history loads on demand and stays out of the default payload

- **WHEN** a user opens the detail page of a pack
- **THEN** the default detail payload carries no version list, and the version section loads its own list when the page renders it

#### Scenario: The detail is an address, not an overlay

- **WHEN** a viewer opens `#/packs/<id>` directly, or reloads while on it
- **THEN** the pack's detail page renders with that pack loaded, and the address can be shared with another viewer

#### Scenario: Any section is reachable without traversing the ones above

- **WHEN** a viewer selects a section from the detail page's outline
- **THEN** that section comes into view, and the outline marks it as the current section

#### Scenario: An earlier version can be compared with the current one

- **WHEN** a viewer selects a historical version in the version section
- **THEN** that version's manifest snapshot is presented alongside the current version's, and no install action is offered for the historical version

#### Scenario: Trading actions follow the viewer, not the arrival path

- **WHEN** an anonymous visitor and a signed-in user each open the same pack's detail address
- **THEN** the anonymous visitor sees it read-only with a statement that signing in enables subscribing, and the signed-in user sees subscribe and install — from the same address, with no origin parameter

#### Scenario: Version history is anonymously reachable for public packs

- **WHEN** an unauthenticated visitor opens a public pack's version section
- **THEN** the version list and every per-version link resolve without a credential

#### Scenario: Version history respects pack visibility

- **WHEN** a pack is private or unlisted
- **THEN** its version history is reachable only by the owner (and admins), consistent with the detail page's visibility rules

#### Scenario: History is inspect-only

- **WHEN** a viewer opens the version section of any pack
- **THEN** the rows offer inspection links only, with no install action for a non-latest version

#### Scenario: Agent-count filter narrows the listing

- **WHEN** a visitor selects the 2-3 agents bucket
- **THEN** only packs whose latest version declares two or three agents are listed, and a refresh keeps the bucket via `?agents=`

#### Scenario: Cluster section on a cluster pack's detail

- **WHEN** a user opens the detail page of a pack whose manifest declares `cluster`
- **THEN** the page shows the cluster name, description, member count, and default members, with the optional members behind a toggle
