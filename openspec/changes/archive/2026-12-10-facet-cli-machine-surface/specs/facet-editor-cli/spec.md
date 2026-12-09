# Delta: facet-editor-cli

## MODIFIED Requirements

### Requirement: Install is a version snapshot

A CLI install SHALL take the referenced pack's version snapshot at install time: no subscription is created, no update push occurs, and the CLI SHALL report the installed pack id and version for traceability. The install SHALL also record the pack's manifest on its `installed.json` row so the installed pack's roles, commands and MCP references remain readable offline after install.

#### Scenario: Reinstall takes the new snapshot

- **WHEN** a user re-runs install for the same pack after a new version was published
- **THEN** the installed files reflect the new version's snapshot

#### Scenario: No subscription side-effect

- **WHEN** an editor user installs a pack via the CLI
- **THEN** no subscription record is created at the facet service

#### Scenario: Manifest readable offline after install

- **WHEN** the machine is offline and `facet packs` is run after an install
- **THEN** the installed pack's roles/commands/MCP references are listed from the recorded manifest without a network call
