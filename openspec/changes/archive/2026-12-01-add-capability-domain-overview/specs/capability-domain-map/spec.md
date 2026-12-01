# capability-domain-map Specification

## Purpose

The controlled, curated map of the platform's **infrastructure capability domains** — the "整体解决方案 / overall solution" axis the materials plaza presents alongside (never inside) the material inventory. A capability domain is a plane the platform provides to agent clusters: data acquisition, crawling, legal text, document processing, video generation, coding workspace, 智语 communication, 永忆 memory, customer-service desk, 萬星 runtime & connectors, 壹座 cluster orchestration. This axis is orthogonal to the marketplace subject axis (`pack-domain-taxonomy`): that classifies what a *material* is about; this names what the *platform itself* can do.

## ADDED Requirements

### Requirement: Capability domains are a curated, five-locale, ordered vocabulary

The platform SHALL maintain a single curated source of capability domains. Each domain SHALL carry a `slug` (lower-case kebab-case), labels in every locale the plaza serves (zh-CN, en, es, fr, ja), a one-sentence role, a `cluster`, a truthful `entry`, and a `boundary`. The vocabulary MUST be curated data, not derived from the material catalog. The vocabulary's order SHALL define the overview's presentation order.

#### Scenario: Domains come from curated data, not the catalog

- **WHEN** the capability-domain overview is rendered while the material catalog is unreachable
- **THEN** every capability domain still renders from the curated source, with no domain missing and no per-domain count fabricated

### Requirement: The capability axis is orthogonal to the marketplace domain axis

Capability domains SHALL be a distinct axis from marketplace domains (`pack-domain-taxonomy`). The two SHALL NOT share fields, and a capability domain MUST NOT be recorded as a marketplace domain nor vice versa.

#### Scenario: The two axes stay separate

- **WHEN** a capability domain slug and a marketplace domain slug would collide as strings
- **THEN** both remain valid in their own axis and neither is rejected or reinterpreted as belonging to the other

### Requirement: Each card's entry is truthful

Every capability domain SHALL render as one card with its localized name, one-sentence role, and boundary. When the domain has a reachable public/web/console/A2A entry, the card SHALL link to it; when the domain is internal or has no public entry, the card SHALL render without a link rather than pointing at a dead or guessed address.

#### Scenario: Internal domain renders without a dead link

- **WHEN** a capability domain is marked internal or carries no entry URL
- **THEN** its card renders its name, role and boundary with no anchor element, and no 404-producing link

### Requirement: No card fabricates a per-domain material count

A card MAY carry a pointer into the inventory for that domain, and MUST NOT display a number that is not sourced from the unified catalog. Because no per-domain mapping exists, the overview SHALL state no per-domain material count and SHALL NOT embed the full inventory.

#### Scenario: No fabricated counts on a card

- **WHEN** a card offers a "see this domain's materials" pointer
- **THEN** it routes into the catalog without stating a per-domain count, and the full inventory is not embedded

### Requirement: Capability-domain copy is five-locale without cross-locale mixing within a card

Capability-domain names, roles and boundaries SHALL be carried in all five locales, and the locale parity gate SHALL report the keys present in all five. Where a locale's prose is not yet human-authored, it SHALL carry the zh-CN source text rather than machine translation. One card SHALL NOT mix languages: a card rendered in the requested locale MUST NOT show one field in that locale and a sibling field in another.

#### Scenario: Every locale renders the overview

- **WHEN** a visitor opens the capability-domain overview in each of the five locales
- **THEN** every card renders its name, role and boundary without falling back to another locale within the same card, and the locale gate reports key parity across all five

### Requirement: The overview is static and catalog-independent

The capability-domain overview SHALL render fully with every catalog and market source unreachable, and its rendering MUST NOT depend on any material fetch. The same curated source SHALL populate the machine-readable faces (`llms.txt`, `infrastructure.md`) so human and AI readers see one set of domains.

#### Scenario: Overview survives with all sources down

- **WHEN** every catalog and market source is unreachable
- **THEN** the capability-domain overview renders identically to the connected case, with no empty or degraded section

#### Scenario: Machine face agrees with the human face

- **WHEN** an AI reader fetches the machine face and a human reads the overview in the same build
- **THEN** both list the same set of capability domains from the same curated source
