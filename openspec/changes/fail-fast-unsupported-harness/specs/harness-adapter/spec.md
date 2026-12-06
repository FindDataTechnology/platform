# harness-adapter — fail-fast unsupported harness

## MODIFIED Requirements

### Requirement: Harness spawn preflight

The runner SHALL validate harness hostability BEFORE any network I/O.

#### Scenario: unsupported harness fails immediately

Given an agent's descriptor declares `harness: "nonexistent"`
And the runner's allowlist does not include "nonexistent"
When `acquire` is called
Then the error SHALL be `{ code: "UNSUPPORTED_HARNESS", harness }`
And no skill fetch, secret fetch, or sleeping occurs

#### Scenario: error is not cold-start

Given an unsupported harness error is thrown
When `turnErrorKind` classifies it
Then `turnErrorKind` SHALL return `"harness_unsupported"`