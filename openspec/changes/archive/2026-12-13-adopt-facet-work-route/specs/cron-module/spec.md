# Spec Delta

## MODIFIED Requirements

### Requirement: Job scheduling API

The system SHALL accept three schedule forms for tasks whose trigger is a schedule: one-shot at an absolute time, one-shot at a relative delay from acceptance, and recurring either on a cron expression (5-field, explicit IANA timezone) or on an every-N interval rule (number 1–200 × unit minute/hour/day/week). A relative delay SHALL be resolved at acceptance into an absolute time before declaration. Each accepted schedule SHALL be declared to the work route as a rhythm; this module MUST NOT own a second firing clock or persist a parallel schedule store. A recurring task MAY carry a maximum run count; the cap and the catch-up policy SHALL be declared on the task and evaluated by the work route, and on reaching the cap the task reads as completed (work-route state `committed`). Each task carries a prompt and its target-persona/session binding. Management operations — list, remove, pause, resume, run-now, and **update** (change name/prompt/schedule/max-runs while preserving the task id, its execution history, and its paused state) — SHALL remain available over the existing cell WebSocket surface using the existing `cron_*` message and event types, operating on the same work-route task address. Interval validation SHALL reject units outside the supported set with a structured error.

#### Scenario: Create a recurring job
- **WHEN** a client sends a job-create request with a cron expression and a prompt
- **THEN** the system SHALL declare a work-route task with a schedule trigger and broadcast its status with an identifier, schedule, and next-run time

#### Scenario: Create an interval job

- **WHEN** a client sends a job-create request with an interval rule (e.g. every 90 minutes) and a prompt
- **THEN** the system SHALL declare a recurring work-route task anchored at acceptance that fires at each elapsed period

#### Scenario: Interval unit outside the supported set is refused

- **WHEN** a client sends a job-create or update request with an interval unit of `month` or `year`
- **THEN** the system SHALL reject it with a structured validation error naming the supported units

#### Scenario: Create a one-shot job
- **WHEN** a client sends a job-create request with an absolute time and a prompt
- **THEN** the system SHALL declare a work-route task scheduled to run once at that time

#### Scenario: Pause and resume
- **WHEN** a task with a schedule trigger is paused
- **THEN** its schedule SHALL stop firing until it is resumed
- **AND** on resume a recurring task SHALL continue from the next future occurrence

#### Scenario: Run now
- **WHEN** a run-now request is sent for a task
- **THEN** the task SHALL execute once immediately regardless of its schedule, without affecting future scheduled occurrences

### Requirement: Jobs persist across restarts

All tasks with schedule triggers SHALL be persisted by the work route in the user root and restored by the kernel tick when the cell starts; this module SHALL NOT reschedule them locally or keep a second schedule store. Execution-level restart semantics (queued resumes, running becomes abandoned) remain the engine's.

#### Scenario: Restore after restart
- **WHEN** the cell starts and persisted schedule-triggered tasks exist
- **THEN** enabled recurring schedules SHALL be restored by the kernel tick
- **AND** one-shot schedules whose time has not passed SHALL remain scheduled

#### Scenario: Atomic persistence
- **WHEN** a task or schedule mutation is persisted
- **THEN** the work-route storage write SHALL be atomic, such that a crash mid-write cannot corrupt previously stored tasks

#### Scenario: 宿主不建第二份排期存储
- **WHEN** 审查 cell 的持久化文件
- **THEN** 任务与排期只在 work 路由的用户根存储中有一份，宿主侧没有可写的并行排期副本

### Requirement: Downtime and expiry lifecycle

Recurring schedules whose occurrences passed while the runtime was down SHALL be evaluated by the work route at the next tick against the catch-up policy declared on the task: occurrences inside the tolerance window (the host declares 2× period, 6-hour floor; kill switch `PLATFORM_CRON_CATCHUP`) SHALL be made up once with a make-up marker, and occurrences beyond the window SHALL NOT execute — the gap SHALL be recorded as a missed record and surfaced through the explicit missed-beat alert (openspec: task-engine). One-shot schedules whose time passed while down SHALL mark their task expired at load or tick. The declared policy is the single authority for catch-up semantics; residency and wake surfaces (openspec: cell-gateway, cell-lifecycle) reference it and SHALL NOT redefine it.

#### Scenario: Missed occurrences are not replayed
- **WHEN** a daily task's cell was down longer than the catch-up tolerance window across one scheduled occurrence and starts afterwards
- **THEN** the missed occurrence SHALL NOT execute
- **AND** the task SHALL record a missed marker for it
- **AND** future occurrences SHALL fire normally

#### Scenario: Missed occurrence inside the tolerance window is made up once

- **WHEN** a daily task's cell was down briefly across one scheduled occurrence and starts afterwards
- **THEN** the occurrence SHALL be made up exactly once with a make-up marker
- **AND** future occurrences SHALL fire normally

#### Scenario: Missed occurrences beyond the tolerance window are recorded and alerted

- **WHEN** a task's cell was down longer than the tolerance window and occurrences were skipped
- **THEN** the skipped occurrences SHALL NOT execute
- **AND** the task SHALL record the miss and an explicit missed-beat alert SHALL be emitted naming the task and count
- **AND** future occurrences SHALL fire normally

#### Scenario: One-shot expired during downtime
- **WHEN** the cell starts and a one-shot task's time is in the past
- **THEN** the task SHALL be marked expired without executing

### Requirement: Finite runs close themselves out

A recurring task with a maximum run count SHALL count completed executions (run-now and re-runs included as completed executions) against the counter held by the work-route task record, retire the task at the cap (reads as completed; work-route state `committed`), stop firing, and expose progress (executed/cap) on the task record. The counter SHALL NOT live in a host-side parallel field.

This SHALL hold for **every recurring form** — an every-N interval rule and a cron expression alike. The cap is declared on the task, and creation accepts it for both forms, so an accepted cap that is never counted for one of those forms is a declaration silently ignored; that state SHALL NOT exist. No host-side timer SHALL remain for a retired task: the kernel exposes no next occurrence.

A task that declares no cap SHALL NOT have its run counter advanced, so its persisted shape is unchanged by this rule.

The run counter SHALL NOT be reconstructed from execution history: a history row does not establish the counter's prior value, and seeding it could retire a task that never actually completed its declared number of rounds.

Once a task reaches its cap, its `completed` status is a designed terminal state alongside `expired` — read surfaces and health judgements SHALL treat it as finished rather than as a schedule that failed to run.

#### Scenario: task retires at its cap
- **WHEN** the third run completes for a max-runs=3 recurring task
- **THEN** the task shows `completed`, no further occurrences fire, and history retains all three runs

#### Scenario: Capped cron task retires at its cap
- **WHEN** a cron task declares a maximum of two runs and completes its second round
- **THEN** its run counter is 2, the task shows `completed`, the kernel exposes no next occurrence, and a further round does not start

#### Scenario: Capped cron task keeps firing below its cap
- **WHEN** a cron task declares a maximum of two runs and completes its first round
- **THEN** the task stays armed with exactly one pending next occurrence, and its run counter is 1

#### Scenario: Uncapped task keeps its counter untouched
- **WHEN** a recurring task declares no maximum run count and completes a round
- **THEN** its run counter is not advanced and it remains armed as before

#### Scenario: Completed is not a failing schedule
- **WHEN** a task holds `completed` after reaching its cap, including when its final round ended in failure
- **THEN** read surfaces and health judgements report it as a designed terminal state, not as a schedule that failed to run
