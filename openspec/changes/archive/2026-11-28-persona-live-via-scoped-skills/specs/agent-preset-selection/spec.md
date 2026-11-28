# Spec Delta

## MODIFIED Requirements

### Requirement: Selecting a preset applies to the next session only

A preset choice is fixed when a session is created; dsh refuses to recompose a session that has produced turns. The server SHALL apply a selected preset by **parking it for the next blank session through the runtime's per-session preset method**, and when the runtime composes per-session skills it SHALL deliver the target persona's skills as a **scope-local layer** of that preset's standing mount — so a parked persona carries its own skills, never another persona's. The server SHALL respawn the runtime with the preset in the fresh handshake only as a fallback when the runtime cannot compose a per-session skill scope. In every case the selection applies to the **next** session only and never recomposes a session that already has turns. The server SHALL reject a preset switch while a turn is streaming, reject an unknown or broken preset id with an `error` sent only to the requesting client, and persist the choice so a server restart keeps it.

#### Scenario: pick a mode from the welcome state
- **WHEN** the user selects a different preset in the picker while no turn is streaming and the runtime composes per-session skills
- **THEN** the server SHALL persist the choice, park it for the next blank session (delivering that persona's skills as its own scope), and broadcast `current_preset` — without respawning the runtime
- **AND** the composer SHALL show the same pending-configuration block it shows for a model switch

#### Scenario: persona carries its own skills, not the previous one's
- **WHEN** a persona is parked and the next blank session is created
- **THEN** that session SHALL see only the parked persona's skills, and MUST NOT see skills scoped to a different persona

#### Scenario: runtime without per-session skills falls back to restart
- **WHEN** the runtime cannot compose a per-session skill scope
- **THEN** the pick SHALL be applied via the restart path with the preset in the fresh handshake
- **AND** no session SHALL be composed with another persona's skills

#### Scenario: pick rejected while streaming
- **WHEN** a `set_preset` message arrives while the agent is responding
- **THEN** the server SHALL leave the current preset unchanged and answer an error

#### Scenario: existing sessions keep their preset
- **WHEN** the user opens a session created under another preset
- **THEN** that session SHALL keep the composition it started with; the picker is not offered mid-session
