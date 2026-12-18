# tide-dispatch delta

## ADDED Requirements

### Requirement: running cards always carry an open budget session

A card in running state MUST have exactly one open session_budget row; when a running card has none, the live count SHALL include it and record a named `budget_row_missing` event instead of silently under-counting.

#### Scenario: running card without a session row
- **WHEN** a running card has no open session_budget row
- **THEN** live counts it and a budget_row_missing event names the card

#### Scenario: normal card is not double counted
- **WHEN** a running card already has one open session row
- **THEN** the live count counts it once
