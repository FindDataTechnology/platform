# tide-runner-lifecycle Specification

## Purpose
TBD - created by archiving change harden-tide-runner-lifecycle. Update Purpose after archive.

## Requirements

### Requirement: runner SHALL release its claim on every exit path
The tide dispatch runner MUST release the active claim it holds on ANY exit path: normal completion, SIGTERM, SIGINT, crash, or turn deadline. The release MUST be idempotent.

#### Scenario: kill is followed by immediate re-dispatch
- **WHEN** a running task's runner process receives SIGTERM
- **THEN** the task's active claim MUST be released, and a subsequent dispatch MUST NOT be refused with claim_active

### Requirement: notifyTerminal SHALL be silent without a db context
notifyTerminal MUST return silently (best-effort) when its db handle is null, instead of throwing.

#### Scenario: cancel from a context without a ledger db
- **WHEN** a task is cancelled in a CLI context with no ledger db handle
- **THEN** no `Cannot read properties of null (reading 'prepare')` is raised, and cancel completes
