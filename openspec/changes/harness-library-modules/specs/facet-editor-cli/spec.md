# Spec Delta

## MODIFIED Requirements

### Requirement: Skills install into editor targets

The `@finddatatechnology/facet` CLI SHALL install a published pack's skills from the facet service into supported editor targets — CC, Cursor, ZCode, Codex, Gemini CLI, and WorkBuddy — each target using its native skill layout (user-level by default, project-level where the target supports it). Installing SHALL write each skill's content with its name and description metadata, taken from the referenced pack version's snapshot. Installing SHALL NOT require any credential and SHALL NOT depend on the target's MCP authorization behaviour. **After the skills are written, the CLI SHALL run an offline credential self-check and, per missing key, print what it is for and the one command that obtains it — it MUST NOT end an install silently when a key needed to actually run the pack is absent.**

Every skill the CLI writes SHALL be recorded in the shared applied ledger (see `harness-library-applied-ledger`) with its harness, path, content hash and the pack id/version it came from, so a later update or uninstall can retract exactly the bytes this install wrote and nothing else.

#### Scenario: Claude Code user-level install

- **WHEN** a user runs the CLI with a pack reference and the Claude Code target
- **THEN** each skill of the pack appears in the user-level skills directory with its content and metadata
- **AND** each written skill is recorded in the applied ledger with its path and content hash

#### Scenario: Install ends with an explicit credential check

- **WHEN** an install completes and the target has no usable model-call key (`sk-`) on file
- **THEN** before returning, the CLI prints that the model key is missing, what it pays for, and the one command that obtains it (`facet key provision --target <t>`)
- **AND** the two credential domains (`wgk-` tool surface vs `sk-` billing) are stated separately, never collapsed into one "missing credential"

#### Scenario: WorkBuddy install lands in its native layout

- **WHEN** a user runs the CLI with a pack reference and the WorkBuddy target
- **THEN** each skill of the pack is written as its own directory containing a `SKILL.md` under that client's native skills location, user-level by default and project-level when a project directory is named
- **AND** the CLI reports the paths it wrote

#### Scenario: Project-level install

- **WHEN** the install names a project directory
- **THEN** skills are written into that project's layout instead of the user-level directory

#### Scenario: Unsupported target is refused with guidance

- **WHEN** the CLI is asked to install to a target it does not support
- **THEN** it refuses with a message listing the supported targets, and writes nothing

#### Scenario: Unknown pack reference errors

- **WHEN** the CLI is given a pack reference that does not resolve to a published pack
- **THEN** it exits with an error naming the reference, and writes nothing

#### Scenario: A target outside the pack's declared set is refused

- **WHEN** a pack declares an install harness set and the CLI is asked for a target outside it
- **THEN** it refuses, names the declared set, and writes nothing

## ADDED Requirements

### Requirement: Supported modules install to catalog-declared layout

Beyond skills, the CLI SHALL install a pack's declared instructions, commands, rules and subagents into each target at the location its harness-catalog `install` facet declares, writing each as a managed block and recording it in the applied ledger. For a target whose catalog record declares no location for a given module kind, the CLI SHALL report that module as unsupported for that target and skip it with a readable reason — it MUST NOT guess a path or write to an undeclared location.

#### Scenario: Commands install where the catalog says

- **WHEN** the CLI installs a pack with one command to a target whose catalog record declares a commands directory
- **THEN** the command file is written there, and the install report names the path and records it in the ledger

#### Scenario: A module a target cannot take is reported, not guessed

- **WHEN** a pack declares a subagent and the target declares no subagents directory
- **THEN** the install report lists that subagent as unsupported for the target and the rest of the pack installs normally

### Requirement: A pack can be uninstalled from its applied records

The CLI SHALL provide an uninstall action that removes exactly the bytes recorded in the applied ledger for a pack on a target, leaving every byte outside those records untouched, and warns before removing any managed block whose content no longer matches its recorded hash. Uninstall MUST NOT remove content with no ledger record, and MUST NOT remove MCP server configurations (shared utilities other packs may reference).

#### Scenario: Uninstall removes only the pack's own bytes

- **WHEN** a user uninstalls a pack that wrote two skills and one instructions block to a target
- **THEN** those are removed, the file's other content is byte-identical to before install, and the ledger entries are cleared

#### Scenario: Hand-edited block warns before removal

- **WHEN** a managed block's current content no longer matches the ledger hash and the user uninstalls
- **THEN** the CLI warns that block was edited and requires explicit confirmation before removing it

#### Scenario: MCP config survives uninstall

- **WHEN** a user uninstalls a pack that referenced an MCP server
- **THEN** the MCP server configuration remains installed and connectable
