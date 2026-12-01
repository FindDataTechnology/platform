# Spec Delta — pack-authoring

## ADDED Requirements

### Requirement: The draft editor exposes the pillar declarations

The pack draft editor SHALL provide an authoring surface for the manifest's memory axes, per-role memory guidance, and the dashboard `console` declaration. Every enumerated field SHALL offer an explicit "undeclared" choice; clearing all fields SHALL remove the key rather than write an empty or default value. The surface SHALL show a preview computed by the same derivation the market detail page uses, requested from the server rather than re-derived in the browser.

#### Scenario: Author declares a dashboard

- **WHEN** the author selects two registered console blocks and a headline, then saves the draft
- **THEN** the draft carries a `console` declaration with exactly those blocks and headline, and the preview renders the same blocks the market detail page will render

#### Scenario: Author clears a declaration

- **WHEN** the author removes every selected field of a formerly declared pillar and saves
- **THEN** the declaration key is absent from the draft and from the published manifest, not present with empty values

#### Scenario: Preview never invents values

- **WHEN** the draft declares nothing
- **THEN** the preview reports the pillar as undeclared rather than showing a default declaration

### Requirement: Saving a draft preserves the full declarable content

Saving a pack draft SHALL NOT drop manifest sections the draft already carries. `memory`, `console` and `fleet` SHALL round-trip through save unchanged when the editor did not modify them, and SHALL reflect the editor's current values when it did. A draft that carries no such section SHALL save byte-identically to its previous form (no new empty keys).

#### Scenario: Imported declaration survives a save

- **WHEN** a draft carrying a `console` declaration is opened and saved without touching the dashboard editor
- **THEN** the saved draft still carries the same `console` declaration

#### Scenario: Absent stays absent

- **WHEN** a draft carrying no `memory`, `console` or `fleet` section is saved
- **THEN** the saved entries contain none of those keys

### Requirement: The editor offers per-role tool leaves from the catalog

For each agent entry, the editor SHALL offer an `mcpTools` dimension alongside the existing skills and MCP-reference dimensions. For each MCP reference the draft declares, the author SHALL be able to select tool leaf names from that reference's catalog-served tool list or declared allowlist. The picker SHALL accept no free-form tool name and SHALL list no server the draft does not declare.

#### Scenario: Author narrows one role without touching the pack face

- **WHEN** the author enables the `mcpTools` dimension for one role and selects two tools of one declared reference, then saves and publishes
- **THEN** the role's declaration carries exactly those two tool names, the pack-level allowlist is unchanged, and the market detail page shows the role's tool face as narrowed

#### Scenario: Only own references are offered

- **WHEN** the author opens the per-role tool picker
- **THEN** it lists only the draft's own MCP references, and each reference's chips come from its catalog-served tool list with no free-text input

### Requirement: The per-role tool dimension only narrows

An absent `mcpTools` dimension SHALL inherit the pack-level allowlist for every reference. A present-but-empty mapping for a server SHALL yield no tools for that server to that role. A role's tool set SHALL NOT widen a pack-level allowlist.

#### Scenario: Absent inherits, empty denies

- **WHEN** a role declares no `mcpTools` for a server and another role declares an empty list for the same server
- **THEN** the first role uses the pack-level allowlist and the second gets no tools from that server
