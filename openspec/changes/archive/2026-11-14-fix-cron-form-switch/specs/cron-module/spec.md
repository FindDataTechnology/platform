## MODIFIED Requirements

### Requirement: Update preserves identity and history

An update changing the schedule SHALL recompute the next occurrence from the new form while keeping the task id, its execution history, and its paused state. An update MAY change name, prompt, schedule form, max-runs, and the target persona/session binding (re-binding detaches the old session attachment and attaches the new target while preserving history). Pause/resume is honored as-is.

An update that changes the schedule form SHALL replace the previous form, never shadow it. A stored task SHALL NOT carry two scheduling forms at once (a cron expression together with an interval rule and its anchor, or either with a one-shot time), because creating such a shape is rejected — and the scheduler consults the interval rule before the cron expression, so a surviving old form keeps firing while the record, and every list view that renders it, reports the new one. The form a task reports SHALL be the form that fires.

#### Scenario: reschedule keeps the record
- **WHEN** a running-since-weeks daily job is updated to `0 10 * * 1-5`
- **THEN** the same id keeps its history rows and now fires weekday 10:00, unpaused if it was unpaused

#### Scenario: retarget keeps the record
- **WHEN** a task is updated to a different target persona
- **THEN** the same id keeps its history rows and future occurrences fire on the new target

#### Scenario: interval task switched to a cron expression fires on the expression
- **WHEN** a task created as an every-40-days interval is updated to the cron expression `0 9 * * *`
- **THEN** the stored task carries the cron form only, its next occurrence follows that expression (within a day, not forty), and the dropped interval rule no longer influences firing

#### Scenario: interval task switched to an absolute time becomes a one-shot
- **WHEN** a task created as an every-N-days interval is updated with an absolute `when`
- **THEN** the task is a one-shot, the interval rule and its anchor are gone, and the next occurrence is that exact time

#### Scenario: an updated record is a shape creation would accept
- **WHEN** any in-place update changes the schedule form
- **THEN** the resulting stored task never carries both a cron expression and an interval rule, matching the exclusivity creation enforces

#### Scenario: an unrelated edit leaves the armed occurrence alone
- **WHEN** an interval task is updated with only a prompt change
- **THEN** its interval rule and its already-armed next occurrence are unchanged
