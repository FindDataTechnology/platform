# harness-adapter — ACP permission policy

## MODIFIED Requirements

### Requirement: ACP permission policy

ACP adapters SHALL apply the agent's own permission strategy when answering
`session/request_permission` requests, not relying solely on a process-global
`AGENT_RUNNER_ACP_PERMISSION` env switch.

#### Scenario: public-facing agent denied dangerous tools

Given an agent whose `public_facing` is true
And the agent requests permission for a tool in `PUBLIC_FACING_DENIED_TOOLS`
When the ACP adapter answers `session/request_permission`
Then the verdict SHALL be deny (cancelled outcome)

#### Scenario: non-public-facing agent with allowed MCP tool

Given an agent whose `public_facing` is not true
And `descriptor.mcpTools` allows the tool's server and leaf name
When the ACP adapter answers `session/request_permission`
Then the verdict SHALL be allow

#### Scenario: no policy injected → legacy env behavior

Given the ACP adapter has no `permissionPolicy` injected
And `AGENT_RUNNER_ACP_PERMISSION=deny`
When the ACP adapter answers `session/request_permission`
Then the verdict SHALL be deny (legacy behavior preserved)

#### Scenario: legacy mode bypasses policy

Given `AGENT_RUNNER_ACP_POLICY=legacy`
And `permissionPolicy` is injected
When the ACP adapter answers `session/request_permission`
Then the verdict SHALL allow (legacy mode bypasses policy)

#### Scenario: no permission request received

Given the ACP adapter has a `permissionPolicy` injected
And the agent never sent `session/request_permission` during the turn
When the turn completes
Then `turn_ended.payload.toolPolicy` SHALL be `{ enforced: false }`