# Spec Delta — agent-spec-sheet

## MODIFIED Requirements

### Requirement: The three buckets are always rendered, empty included

The spec sheet SHALL always render the three buckets — persona, skills, and MCP tool face — in a fixed order. When a bucket is empty, the spec sheet SHALL present it explicitly as empty rather than omitting it. Each bucket SHALL be individually inspectable: the persona SHALL support a summary with expandable full text, the skills SHALL list names with expandable bodies, and the MCP bucket SHALL list references with their declared tool face (declared count and any narrowed allowlist).

The persona bucket's collapsed state SHALL carry the role's display name and SHALL NOT render the full persona body until the reader expands it. A persona body MAY exceed the summary by any amount; the sheet SHALL NOT let one role's body push the buckets below it out of the first viewports.

#### Scenario: An agent with only a persona

- **WHEN** an agent declares a persona but no skills and no MCP references
- **THEN** the spec sheet shows the persona bucket with content and shows the skills and MCP buckets explicitly empty

#### Scenario: Full bucket inspection

- **WHEN** a user inspects an agent that declares skills and MCP references
- **THEN** the skills list each name with an expandable body and the MCP bucket lists each reference with its tool face

#### Scenario: A long persona does not bury the rest

- **WHEN** an agent's persona body is longer than 2000 characters
- **THEN** the persona bucket renders collapsed with the role name and summary, and the body appears only after the reader expands it

## ADDED Requirements

### Requirement: Derived facts render as reader-facing statements, never as raw keys

When a derivation produces facts for a spec sheet, the sheet SHALL render them as statements a reader can act on. Where the same payload carries both a machine identifier and a human label, the sheet SHALL render the label.

A field path (`kpi.hit_rate`), an enum member (`own+shared`), or a JSON literal (`null`) SHALL NOT appear as the primary text of a reader-facing line.

#### Scenario: KPI slots render their labels

- **WHEN** a roster post declares `kpiSlots: [{ key: "topics_picked", label: "立项选题" }]`
- **THEN** the sheet renders 立项选题, and the raw key appears only as a secondary machine-readable marker or not at all

#### Scenario: Dashboard blocks are named, not counted

- **WHEN** a pack declares five console blocks
- **THEN** the sheet lists the five blocks by their registered display names, and does not present "5 blocks" as the whole statement

#### Scenario: An unimplemented declaration says so

- **WHEN** a declared memory sub-key is reported as not executed by any consumer
- **THEN** the sheet marks that row as declared-but-not-in-execution, rather than presenting it as an active setting

### Requirement: Declared and platform-default values are two visible states

When a derivation reports both the value an author declared and the value in effect, the spec sheet SHALL present them as distinguishable states. An effective value that the author did not declare SHALL be attributed to its source (platform default, pack, or role) and SHALL NOT be rendered as though the author had declared it. A declared value that differs from the effective one SHALL be shown as a divergence, not silently resolved to either side.

#### Scenario: A platform default is not attributed to the author

- **WHEN** a memory sub-key has `declared: null`, `inherited_from: "platform"`, and `effective: 1200`
- **THEN** the sheet shows 1200 attributed to the platform default, and does not render the string `null`

#### Scenario: A divergence is visible

- **WHEN** a role narrows a pack-level declaration so the effective value differs from the declared one
- **THEN** the sheet shows both values and names which level changed it

### Requirement: Every fact the response carries reaches a segment or is deliberately excluded

Every fact the pack detail response carries — team roster, edges and acceptance, the three pillars, connector bindings, the product-card declaration, the monitoring declaration — SHALL reach a rendered segment, or its exclusion SHALL be a recorded decision. A fact that is derived and served but rendered nowhere SHALL be treated as a defect.

Each rendered segment SHALL be reachable from the detail page's section navigation, and each navigation entry SHALL resolve to exactly one rendered segment.

#### Scenario: A declared acceptance list is shown

- **WHEN** a pack declares `acceptance[]` assertions
- **THEN** the sheet renders them as a readable checklist naming each assertion's kind and target

#### Scenario: Navigation and content agree in both directions

- **WHEN** a pack declares memory only at the role level, so the derivation reports memory present
- **THEN** the section navigation carries a memory entry and the content carries exactly one matching anchor

#### Scenario: No duplicated provenance rendering

- **WHEN** the sheet is rendered inside a host that already shows the pack's badges
- **THEN** the page carries one badge group, not two, and no anchor identifier appears twice on the page
