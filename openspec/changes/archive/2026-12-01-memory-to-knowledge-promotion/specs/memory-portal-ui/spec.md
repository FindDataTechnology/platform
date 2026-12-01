# Spec Delta

## ADDED Requirements

### Requirement: Memory entries offer promotion

The memory panel SHALL offer a "晋升为知识页" action on promotable L1/L2 entries. On success it SHALL report the created or existing concept id; on failure it SHALL show the specific error without disabling the rest of the panel.

#### Scenario: Promote from the list

- **WHEN** the user activates promotion on a memory entry
- **THEN** the panel reports the knowledge concept id that now holds the promoted text

#### Scenario: Failure leaves the panel usable

- **WHEN** promotion fails because memory is unavailable
- **THEN** an error is shown and the memory list remains usable
