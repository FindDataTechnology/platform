# Spec Delta

## MODIFIED Requirements

### Requirement: Pack drafts persist in the author's cell

A creator SHALL be able to create, edit, and delete pack drafts in their own cell. A draft SHALL contain a display name, description, tags, a list of skill entries, a list of MCP references, and a list of agent persona entries. A draft MAY additionally carry four optional pure-declaration module sets — `instructions`, `commands`, `rules`, `subagents` — each entry of which contains only text, prompts, and references to the pack's own skills or already-registered MCP servers, never an executable command, shell invocation, environment-variable write, or credential. Drafts SHALL persist in the author's cell storage across restarts and SHALL remain private to the author's cell until published.

#### Scenario: Draft survives a restart

- **WHEN** a creator closes and reopens a draft with all four module sets populated
- **THEN** every set and every entry is intact

#### Scenario: Drafts stay private

- **WHEN** a draft exists in the author's cell and it has never been published
- **THEN** no other user can see any trace of it in the marketplace

#### Scenario: A draft module with an undeclared reference is rejected

- **WHEN** a subagent entry references a skill name the draft does not declare
- **THEN** the draft cannot be published until the reference is fixed, and the error names the entry and the reference

## ADDED Requirements

### Requirement: Manifests carry four pure-declaration module sets

A pack manifest SHALL accept four optional sets: `instructions`, `commands`, `rules`, `subagents`, each a text/prompt declaration referencing only the pack's own skills and registered MCP servers. Absent, all four leave behavior byte-identical.

#### Scenario: All four sets validate on a well-formed pack

- **WHEN** a manifest declares one instructions block, one command, one rule, and one subagent that references a declared skill
- **THEN** publish and install validation both pass and each entry materializes into the subscriber's matching module set

Publish and install validation SHALL reject unknown keys, undeclared skill or unregistered MCP references, and any executable command, env-var write, or credential — naming the entry.

#### Scenario: An undeclared skill reference is refused at both gates

- **WHEN** a subagent references a skill name absent from the pack's skills
- **THEN** publish validation fails, and a manifest body reaching install validation fails there too, each naming the entry and reference

#### Scenario: An executable payload in any module is refused

- **WHEN** an instructions, command, rule, or subagent entry carries a shell command, an environment-variable field, or a credential field
- **THEN** validation fails, naming the entry and the disallowed key

#### Scenario: Absent sets change nothing

- **WHEN** a pack declares none of the four sets
- **THEN** its manifest, install, and uninstall are byte-identical to before this capability

### Requirement: Marketplace packs cannot declare executable modules

A pack manifest MUST NOT accept `hooks` or `envVars`: hooks run arbitrary shell on the subscriber's machine, envVars writes arbitrary values (incl. credentials) into a harness environment — trust a personal tool may hold, not a market.

#### Scenario: A pack declaring hooks is refused

- **WHEN** a manifest carries a `hooks` section
- **THEN** publish validation rejects it, naming hooks as outside the allowed module set for marketplace packs

#### Scenario: A pack declaring envVars is refused

- **WHEN** a manifest carries an `envVars` section
- **THEN** validation rejects it with the reason that environment/credential writes are outside a marketplace pack's trust scope
