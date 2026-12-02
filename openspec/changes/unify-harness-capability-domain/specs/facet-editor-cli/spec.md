# Spec Delta

## MODIFIED Requirements

### Requirement: Skills install into editor targets

The `@finddatatechnology/facet` CLI SHALL install a published pack's skills from the facet service into supported editor targets — every harness id that the harness catalog declares with an `install` facet (openspec: harness-catalog) — each target using its native skill layout (user-level by default, project-level where the target supports it). Installing SHALL write each skill's content with its name and description metadata, taken from the referenced pack version's snapshot. Installing SHALL NOT require any credential and SHALL NOT depend on the target's MCP authorization behaviour. **After the skills are written, the CLI SHALL run an offline credential self-check and, per missing key, print what it is for and the one command that obtains it — it MUST NOT end an install silently when a key needed to actually run the pack is absent.**

When a pack manifest declares its install harness set, the CLI SHALL refuse a target outside that set and SHALL state the declared set; a pack without a declaration remains installable into every install-capable harness.

#### Scenario: Claude Code user-level install

- **WHEN** a user runs the CLI with a pack reference and the Claude Code target
- **THEN** each skill of the pack appears in the user-level skills directory with its content and metadata

#### Scenario: Install ends with an explicit credential check

- **WHEN** an install completes and the target has no usable model-call key (`sk-`) on file
- **THEN** before returning, the CLI prints that the model key is missing, what it pays for, and the one command that obtains it (`facet key provision --target <t>`)
- **AND** the two credential domains (`wgk-` tool surface vs `sk-` model billing) are stated separately, never collapsed into one "missing credential"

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

#### Scenario: A target outside the pack's declared set is refused

- **WHEN** a pack declares an install harness set and the CLI is asked for a target outside it
- **THEN** it refuses, names the declared set, and writes nothing

#### Scenario: Unknown pack reference errors

- **WHEN** the CLI is given a pack reference that does not resolve to a published pack
- **THEN** it exits with an error naming the reference, and writes nothing
