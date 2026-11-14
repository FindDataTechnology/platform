## MODIFIED Requirements

### Requirement: Update preserves identity and history

An update changing the schedule SHALL recompute the next occurrence from the new form while keeping the task id, its execution history, and its paused state. An update MAY change name, prompt, schedule form, max-runs, and the target persona/session binding (re-binding detaches the old session attachment and attaches the new target while preserving history). Pause/resume is honored as-is.

An update that changes the schedule form SHALL replace the previous form, never shadow it. A stored task SHALL NOT carry two scheduling forms at once (a cron expression together with an interval rule and its anchor, or either with a one-shot time), because creating such a shape is rejected — and the scheduler consults the interval rule before the cron expression, so a surviving old form keeps firing while the record, and every list view that renders it, reports the new one. The form a task reports SHALL be the form that fires.

An update SHALL produce a record that creation would also accept. Every cross-field constraint creation enforces SHALL hold on the edit face as well, judged on the prospective record rather than on the fields the request happened to carry: a tool target's prompt MUST parse as a JSON object, a run cap MUST sit on a recurring form, and the relative-delay form MUST NOT be combined with an absolute time. A constraint SHALL be judged only when the part it governs is being changed, so an unrelated edit never rejects a legacy record.

All validation SHALL complete before the stored record is touched. A rejected update SHALL leave every stored field at its previous value — not only on disk, but in memory, because the record is mutated in place and a later unrelated save would otherwise persist the rejected value.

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

#### Scenario: a tool task's prompt cannot be edited into a non-JSON string
- **WHEN** an existing tool-targeted task is updated with a prompt that is not a JSON object
- **THEN** the update is rejected with an error naming the JSON object requirement, and the stored prompt keeps its previous value in memory as well as on disk

#### Scenario: a tool task's prompt can still be edited to another JSON object
- **WHEN** an existing tool-targeted task is updated with a different JSON object as its prompt
- **THEN** the update is accepted and the new arguments are stored

#### Scenario: a run cap cannot be placed on a non-repeating task
- **WHEN** a one-shot task is updated with a maximum run count
- **THEN** the update is rejected because no recurring form is present, and the record keeps no cap

#### Scenario: a recurring task can be given a cap in place
- **WHEN** a recurring task without a cap is updated with a maximum run count
- **THEN** the cap is stored and its executed counter starts at zero

#### Scenario: a relative delay cannot be combined with an absolute time
- **WHEN** an update supplies both a relative delay and an absolute `when`
- **THEN** the update is rejected as exclusive, rather than silently keeping one and dropping the other

#### Scenario: a rejected update leaves the live record untouched
- **WHEN** any update is rejected by a cross-field check
- **THEN** every field of the in-memory record still holds its previous value, so a later unrelated save cannot persist the rejected edit
