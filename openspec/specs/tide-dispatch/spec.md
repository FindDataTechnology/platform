# tide-dispatch Specification

## Purpose
TBD - created by archiving change tide-session-budget-reap. Update Purpose after archive.

## Requirements

### Requirement: leaked budget sessions are reaped by name

A budget session whose task is terminal, or whose task is not running and whose age exceeds the reap window, SHALL NOT count toward the live limit, and its closure SHALL be recorded as a named `stale_reap` event.

#### Scenario: task ended but session still open
- **WHEN** a session row is open and its task status is done/cancelled/failed
- **THEN** live does not count it and a stale_reap closure is recorded

#### Scenario: a running card's session is never reaped
- **WHEN** the task is running
- **THEN** the session stays open regardless of age
