## ADDED Requirements

### Requirement: A round stopped early says why it stopped

An execution record SHALL carry the executor's own verdict when a round was stopped before it could finish, whenever the executor declared one. A round stopped by the budget soft stop SHALL be recorded with a machine-readable soft-stop marker beside its failure state and its message; it SHALL NOT be indistinguishable from a round that failed on its own. The same rule applies to any other early stop the executor names (platform-skipped rounds already carry `skippedReason`).

The marker SHALL be taken from the executor's structured verdict, not inferred from the human-readable message text, and SHALL survive persistence: the stored record read after a restart SHALL carry it.

Recording a stop reason SHALL NOT change the success/failure verdict of the round: a soft-stopped round is still not a success, because it did not finish.

#### Scenario: a soft-stopped round carries the marker
- **WHEN** a fleet round is stopped at the budget soft-stop threshold
- **THEN** its execution record carries the failure state, the message naming the stop, and the soft-stop marker

#### Scenario: the marker survives persistence
- **WHEN** the task store is written after a soft-stopped round
- **THEN** the stored execution record carries the marker, so a reader after a restart still knows why the round stopped

#### Scenario: a round that failed on its own carries no marker
- **WHEN** a round fails with an ordinary error (upstream connection loss, timeout)
- **THEN** its execution record carries no soft-stop marker

#### Scenario: the marker does not depend on the message wording
- **WHEN** the executor declares a soft stop but its message text does not name it
- **THEN** the record still carries the marker

#### Scenario: a successful round carries no marker
- **WHEN** a round completes normally
- **THEN** its execution record carries no soft-stop marker and its success verdict is unchanged
