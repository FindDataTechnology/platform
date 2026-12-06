# agent-service-config — harness persistence on redeploy

## MODIFIED Requirements

### Requirement: Harness as deployment state

The harness choice SHALL be preserved across redeploys like model and budget.

#### Scenario: preserved harness survives redeploy

Given a previous deploy chose `harness: "acp-claude-code"` (stored in metadata)
And the current deploy request has no `harness` override
When `composeDescriptor` resolves the effective harness
Then the effective harness SHALL be `"acp-claude-code"`