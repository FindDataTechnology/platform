## MODIFIED Requirements

### Requirement: Finite runs close themselves out

A recurring task with a maximum run count SHALL count completed scheduled executions (run-now and re-runs included as completed executions), transition to `completed` on reaching the cap, stop firing, and expose progress (executed/cap) on the task record.

This SHALL hold for **every recurring form** — an every-N interval rule and a cron expression alike. The cap is declared on the task, and creation accepts it for both forms, so an accepted cap that is never counted for one of those forms is a declaration silently ignored; that state SHALL NOT exist. Re-arming after a counted round SHALL remain the interval path's business only: a cron handle repeats by itself, and re-arming it here would create a second timer for one task.

A task that declares no cap SHALL NOT have its run counter advanced, so its persisted shape is unchanged by this rule.

The run counter SHALL NOT be reconstructed from execution history: a history row does not establish the counter's prior value, and seeding it could retire a task that never actually completed its declared number of rounds.

Once a task reaches its cap, its `completed` status is a designed terminal state alongside `expired` — read surfaces and health judgements SHALL treat it as finished rather than as a schedule that failed to run.

#### Scenario: task retires at its cap
- **WHEN** the third run completes for a max-runs=3 recurring task
- **THEN** the task shows `completed`, no further occurrences fire, and history retains all three runs

#### Scenario: Capped cron task retires at its cap
- **WHEN** a cron task declares a maximum of two runs and completes its second round
- **THEN** its run counter is 2, the task shows `completed`, its timer is cancelled, no next occurrence is exposed, and a further round does not start

#### Scenario: Capped cron task keeps firing below its cap
- **WHEN** a cron task declares a maximum of two runs and completes its first round
- **THEN** the task stays armed on its existing handle with exactly one timer, and its run counter is 1

#### Scenario: Uncapped task keeps its counter untouched
- **WHEN** a recurring task declares no maximum run count and completes a round
- **THEN** its run counter is not advanced and it remains armed as before

#### Scenario: Completed is not a failing schedule
- **WHEN** a task holds `completed` after reaching its cap, including when its final round ended in failure
- **THEN** read surfaces and health judgements report it as a designed terminal state, not as a schedule that failed to run
