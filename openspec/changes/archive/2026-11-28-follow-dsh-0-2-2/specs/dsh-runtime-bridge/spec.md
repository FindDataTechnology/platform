# dsh-runtime-bridge Delta

## MODIFIED Requirements

### Requirement: The generated dsh profile composes the agent-preset roster and bridge

On profile generation, the server SHALL write a patch overlay inserting (1) the pinned dsh generation's agent-preset **roster** surface, configured with the shipped preset root resolved from the installed `@deepseek-ai/dsh` package and a default of `standard`, and (2) a local bridge plugin that serves the platform's JSON-RPC face — row id `sdk-jsonrpc-server`, replacing the stock row — so both load into the spawned dsh child. The overlay SHALL name the roster surface the pinned generation actually ships; a package or plugin name that the pinned generation no longer ships SHALL NOT be written, and the choice SHALL be verifiable from the pinned install tree rather than from memory. When the shipped preset root cannot be resolved, the generator SHALL skip those rows with a warning (graceful degradation: chat still works, preset picker stays empty) rather than fail profile generation.

#### Scenario: profile contains the roster + bridge rows
- **WHEN** the server generates the platform dsh profile at boot
- **THEN** the generated patch SHALL contain a roster row naming a plugin present in the pinned install tree, and a `sdk-jsonrpc-server` row whose plugin resolves to the local bridge file
- **AND** the bridge file exists in the generated profile directory

#### Scenario: shipped root unresolvable
- **WHEN** the `@deepseek-ai/dsh` package's preset root directory cannot be resolved at generation time
- **THEN** the server SHALL log a warning and boot normally with an empty roster

#### Scenario: overlay naming a package the pin does not ship is a defect
- **WHEN** the generated overlay names a roster plugin or package absent from the pinned install tree
- **THEN** boot-time closure resolution SHALL fail loudly for that row rather than silently degrading the preset picker
- **AND** the row SHALL be corrected against the pinned tree, not against the upstream default branch

### Requirement: The bridge mounts the selected preset before session publication

The bridge SDK server SHALL accept an `agentPreset` parameter on `initialize` and SHALL, when lazily creating OR resuming a session's agent, compose the unpublished agent under that preset through the mount surface the pinned generation declares, so a broken or unknown preset fails session creation or resume **before** the agent is published. The requirement is behavioural: which internal service or method performs the mount is a generation detail and SHALL NOT be named by this contract. The bridge SHALL add a `presets/list` JSON-RPC method returning the roster's rows. When no preset is named it SHALL leave session creation to the roster default configured on the plugin.

#### Scenario: selected mode is mounted on the next session
- **WHEN** the server initializes the bridge with `agentPreset: "minimal"` and the first prompt lazily creates the session
- **THEN** the created agent SHALL be composed under the `minimal` preset before its first prompt is admitted

#### Scenario: broken preset fails session creation
- **WHEN** `initialize` names a preset the roster marks broken
- **THEN** the first prompt SHALL surface a session-creation error naming the preset and no half-composed agent SHALL remain published

#### Scenario: roster query
- **WHEN** a `presets/list` JSON-RPC request arrives
- **THEN** the bridge SHALL answer with every roster row (id, display name, description, trust, broken state) or an empty list when no roster is composed

#### Scenario: resumed sessions carry the preset mount too

- **WHEN** the bridge resumes a persisted session and a preset is selected
- **THEN** the resumed agent SHALL be composed under that preset before publication, through the same pre-publication path as a created session

#### Scenario: upstream mount rename does not silently disable the mount
- **WHEN** the pinned generation renames or removes the mount surface the bridge currently calls
- **THEN** the failure SHALL surface as a session-creation error naming the preset, not as a session that publishes and then runs with no persona
