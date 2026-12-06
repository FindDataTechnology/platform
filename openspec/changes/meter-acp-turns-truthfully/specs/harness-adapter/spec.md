# harness-adapter — ACP usage metering

## MODIFIED Requirements

### Requirement: ACP billing token source

ACP adapters SHALL read billing token usage from `session/prompt` response's
`usage` field, NOT from `usage_update`.

#### Scenario: res.usage provides billing tokens

Given an ACP prompt response with `usage: { inputTokens: 1200, outputTokens: 300 }`
And a `usage_update` notification with `{ used: 12000, size: 200000 }`
When `turn()` returns
Then `usage` SHALL be the `res.usage` object
And `contextWindow` SHALL be `{ used: 12000, size: 200000 }`
And `tokensOf(usage)` SHULD return 1500

#### Scenario: no res.usage → null

Given an ACP prompt response without `usage`
And a `usage_update` notification
When `turn()` returns
Then `usage` SHALL be null
And `contextWindow` SHALL still be populated