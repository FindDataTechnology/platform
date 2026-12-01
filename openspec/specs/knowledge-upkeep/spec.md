# knowledge-upkeep Specification

## Purpose
Keeps the knowledge bundle alive without a human remembering to check it: a scheduled digest of structural decay and review debt, delivered to the team's alert channel, with honest failure states.

## Requirements

### Requirement: Scheduled knowledge digest

The system SHALL run a knowledge digest on a documented schedule (weekly by default) over the bundle. The schedule SHALL be configurable, and a disabled schedule SHALL be an explicit configured state rather than a silent absence.

#### Scenario: Weekly run happens

- **WHEN** the configured schedule fires
- **THEN** the digest runs over the current bundle and records a run entry

#### Scenario: Disabled schedule is explicit

- **WHEN** the schedule is disabled by configuration
- **THEN** the system reports it as disabled and does not claim a successful run

### Requirement: Digest content

The digest SHALL report at least: total concepts, concepts new or changed since the last successful run, orphan concepts, unresolved links, stale concepts, and concepts awaiting human review longer than the configured age threshold. Counts SHALL be derived from the bundle and lint output, not from an LLM.

#### Scenario: New pages are listed

- **WHEN** concepts were added since the last successful run
- **THEN** the digest names them or reports their count and ids

#### Scenario: Review debt is counted

- **WHEN** an agent-authored concept has no current human verification and is older than the threshold
- **THEN** the digest counts it in the review-debt section

### Requirement: Review-age threshold

The system SHALL support a configurable review-age threshold in days. A concept whose latest generation is older than the threshold and which lacks a current `human:` verification SHALL be reported as review debt. The threshold MUST have a documented default.

#### Scenario: Old unverified page surfaces

- **WHEN** an unverified agent page exceeds the threshold
- **THEN** the digest reports it as review debt with its age

#### Scenario: Reviewed page does not

- **WHEN** a concept has a current human verification
- **THEN** it is not counted as review debt regardless of age

### Requirement: Delivery through the alert channel

The digest SHALL be delivered through the platform's existing alert channel (Mattermost webhook). When the channel is not configured or delivery fails, the system SHALL report the digest as degraded (logged and visible) and MUST NOT report it as delivered.

#### Scenario: Delivered

- **WHEN** the webhook is configured and accepts the payload
- **THEN** the run records success and the delivery outcome

#### Scenario: Missing webhook is degraded, not silent

- **WHEN** no webhook is configured
- **THEN** the digest is written to the log with a degraded marker and the run is not recorded as delivered

### Requirement: Run ledger and overlap guard

The system SHALL record the last successful digest time and its summary so "new since last run" is honest. A digest run that overlaps an in-flight run SHALL be skipped or deferred rather than producing contradictory counts.

#### Scenario: No overlapping runs

- **WHEN** a scheduled digest fires while one is still running
- **THEN** the second run is skipped and the skip is recorded

#### Scenario: Baseline after a failed run

- **WHEN** the previous run failed before recording
- **THEN** the next successful run computes "new since" against the last successful run, not the failed one
