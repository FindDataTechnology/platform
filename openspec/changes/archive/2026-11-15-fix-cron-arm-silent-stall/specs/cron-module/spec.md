## ADDED Requirements

### Requirement: A task whose schedule cannot produce a next occurrence SHALL arm visibly broken

When the scheduler arms a task and no next invocation can be produced (for example a timezone that cannot be resolved), the task SHALL be marked `status:"error"` with an error naming the unresolvable value and persisted with the task record. It SHALL NOT remain in the state that reads as normally scheduled while it will never fire.

A task that is paused SHALL NOT be flagged by this check: not running is the owner's intent, and the check SHALL apply only where an arm was actually attempted.

#### Scenario: A legacy task with an unresolvable timezone becomes visibly broken at boot

- **WHEN** the store contains a recurring task with `tz:"Shanghai"` (not an IANA name) and the runtime boots
- **THEN** that task's status SHALL become `"error"` with an error message naming the timezone and stating the task would never fire, and the persisted store SHALL carry that status and message

#### Scenario: A valid timezone still arms normally

- **WHEN** a recurring task carries a resolvable timezone (e.g. `Asia/Shanghai`) and the runtime boots
- **THEN** the task SHALL remain `"scheduled"` with a non-empty next run

#### Scenario: A paused task is not flagged

- **WHEN** a recurring task with an unresolvable timezone is paused and the runtime boots
- **THEN** the task SHALL keep its paused state and SHALL NOT be marked as an error
