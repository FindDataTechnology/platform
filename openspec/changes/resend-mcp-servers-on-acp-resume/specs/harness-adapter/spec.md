# harness-adapter — ACP resume MCP freshness

## MODIFIED Requirements

### Requirement: Resume carries current-generation MCP servers

When an ACP session is resumed after a process restart, the `session/resume`
request SHALL carry the current spawn generation's `mcpServers`.

#### Scenario: resume with mcpServers

Given an ACP agent whose `spawnSpec.acpMcpServers` is non-empty
And `session/resume` is called for a continued context
When the adapter sends the resume request
Then the request body SHALL include `mcpServers` from `spawnSpec.acpMcpServers`