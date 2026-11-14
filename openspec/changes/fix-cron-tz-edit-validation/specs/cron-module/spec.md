## MODIFIED Requirements

### Requirement: Schedules are timezone-aware

A job MAY carry an IANA timezone identifier. When present, its cron schedule SHALL be evaluated in that timezone. When absent, the schedule SHALL be evaluated in the cell's local timezone.

A timezone supplied by a caller SHALL be validated against the zone database that the scheduler itself uses, at the moment it is accepted, and SHALL be rejected with a structured error when it is not resolvable as an IANA identifier. Validation SHALL hold on **every write face** — creating a job and editing an existing job — and SHALL NOT depend on the caller also supplying a cron expression in the same request: an edit that changes only the timezone SHALL be validated exactly like one that changes both, and a rejected value SHALL leave the stored timezone unchanged.

When a write is rejected because the timezone is unresolvable, the error SHALL name the timezone as the cause; it SHALL NOT be reported as an invalid cron expression, because in that case the expression was never the problem.

Existing jobs that already carry an unresolvable timezone SHALL NOT be rewritten by this validation; they remain readable and are repaired only through a subsequent accepted edit.

#### Scenario: User timezone applies
- **WHEN** a job is created with cron `0 9 * * *` and timezone `Asia/Shanghai` on a cell running in UTC
- **THEN** the job SHALL fire at 09:00 Asia/Shanghai time

#### Scenario: Legacy job falls back to cell timezone
- **WHEN** a persisted job carries no timezone
- **THEN** its schedule SHALL be evaluated in the cell's local timezone, matching pre-change behavior

#### Scenario: Unresolvable timezone is rejected on create
- **WHEN** a job is created with a timezone that is not a resolvable IANA identifier (for example `Shanghai`, whose IANA name is `Asia/Shanghai`)
- **THEN** the request SHALL be rejected, the error SHALL name the timezone as the cause, and no job SHALL be stored

#### Scenario: Timezone-only edit is validated too
- **WHEN** an existing job is edited with only a timezone and no cron expression, and that timezone is not resolvable
- **THEN** the request SHALL be rejected and the job's stored timezone SHALL remain unchanged

#### Scenario: Valid timezone-only edit still applies
- **WHEN** an existing job is edited with only `Asia/Shanghai` and no cron expression
- **THEN** the job SHALL store that timezone and SHALL keep its existing cron expression unchanged

#### Scenario: A rejected timezone leaves a working schedule working
- **WHEN** a job whose schedule currently fires is edited with an unresolvable timezone
- **THEN** the edit SHALL be rejected and the job SHALL keep firing on its existing timezone
