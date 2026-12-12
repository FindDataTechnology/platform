# first-agent-default Specification

## Purpose
TBD - created by archiving change first-agent-default. Update Purpose after archive.

## Requirements

### Requirement: The deployment resolves one first agent, in a fixed order

Every hosted cell SHALL resolve the account's default persona at boot, before any profile patch is written, from exactly these sources in order: the user's explicit pick; an installed `team-steward` pack; the deployment's built-in steward; the `standard` composition root as the last resort. The resolved id SHALL be logged with the source that won, so "why is my default this persona" is answerable from one line.

#### Scenario: A fresh account starts on the built-in steward

- **WHEN** the cell boots with no explicit pick, no installed `team-steward` pack, and the seeded steward present in the roster
- **THEN** the resolved preset is the built-in steward and the log line names `source=builtin`

#### Scenario: An installed steward pack outranks the built-in one

- **WHEN** the `team-steward` pack is installed and its preset is in the roster
- **THEN** the resolved preset is `team-steward` and the log line names `source=installed-pack`

#### Scenario: An explicit pick always wins

- **WHEN** the account has an explicit pick (recorded marker or any persisted preset other than `standard`) that still exists in the roster
- **THEN** that preset is resolved and no other source is consulted

#### Scenario: Nothing resolvable falls back honestly

- **WHEN** the steward cannot be seeded and no other source applies
- **THEN** the resolved preset is `standard` and the log line names `source=fallback`

### Requirement: Only a user action makes a pick explicit

The system SHALL treat a preset as explicitly chosen only when the user switched to it (a recorded explicit-choice marker), or when the persisted value is anything other than the `standard` composition root. A persisted `standard` with no marker is the previous automatic default and SHALL be migrated once.

#### Scenario: The old automatic default migrates once

- **WHEN** the persisted preset is `standard` and no explicit marker exists, and the steward is available
- **THEN** the resolved preset becomes the steward, the preference is rewritten, and NO explicit marker is written (so a later boot re-evaluates the same way)

#### Scenario: A deliberate plain-assistant pick survives

- **WHEN** the user has explicitly selected the plain assistant (marker present) and that preset still exists
- **THEN** the next boot resolves the plain assistant and MUST NOT migrate to the steward

#### Scenario: A departed pack is corrected

- **WHEN** the persisted preset names a preset that is no longer in the roster
- **THEN** resolution proceeds from the next source and the log names the replaced id

### Requirement: The built-in steward is a stable, scoped persona

The deployment SHALL seed one built-in steward persona whose id does not derive from its display name, whose tool face is explicitly declared (read + draft servers, never an apply/publish verb), and whose seeding is idempotent. If a user preset already owns the reserved id, the seed SHALL refuse and report it rather than overwrite that user's persona. The deployment SHALL be able to opt out of seeding and of using the steward as the default.

#### Scenario: Seeding is idempotent and rename-proof

- **WHEN** the steward has been seeded and the cell boots again (including after the row was re-created)
- **THEN** exactly one steward row exists and its id is unchanged

#### Scenario: A user preset owns the reserved id

- **WHEN** a user preset (without the steward tag) already holds the reserved id
- **THEN** seeding refuses, the user's persona is untouched, and the log says the built-in steward is not seeded

#### Scenario: The deployment opts out

- **WHEN** the deployment sets `FIRST_AGENT=standard` (or `off`)
- **THEN** no steward is made the default and resolution follows the existing `standard` behaviour
