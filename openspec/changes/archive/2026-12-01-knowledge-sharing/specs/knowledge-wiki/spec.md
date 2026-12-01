# Spec Delta

## ADDED Requirements

### Requirement: Visibility is a concept field

A concept SHALL support `visibility: private | team`, with absent meaning `private`. The read model SHALL expose `visibility` and, when read from the shared bundle, `scope: team`.

#### Scenario: Default private

- **WHEN** a concept has no `visibility`
- **THEN** its read model reports `private`

### Requirement: Shared concepts are read with team scope

A concept read from the shared bundle SHALL report `scope: team`; a concept read from the owner's bundle SHALL report `scope: own`.

#### Scenario: Scope is explicit

- **WHEN** a client reads a team concept
- **THEN** the response says `scope: team` and `visibility: team`
