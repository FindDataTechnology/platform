# agent-turn-metering — model recording

## MODIFIED Requirements

### Requirement: Turn model recording

Turn-level events SHALL carry the actual model used this turn.

#### Scenario: ACP model from declaration

Given an ACP agent with `spawnSpec.model: "claude-sonnet-4-5"`
And `setModel` succeeds
When `turn()` returns
Then `model` SHALL be `"claude-sonnet-4-5"` and `model_from_declaration: true`

#### Scenario: ACP model fallback

Given an ACP agent with `spawnSpec.model: "claude-sonnet-4-5"`
And `setModel` throws
When `turn()` returns
Then `model` SHALL be null and `model_from_declaration: false`