## MODIFIED Requirements

### Requirement: Refresh triggers and the cheap freshness gate

A bound chart SHALL be refreshable by explicit user action. It MAY additionally refresh on open when its data is older than a per-binding TTL, and on a per-binding cron rule the user sets. Every refresh tick — manual, on-open, or scheduled — SHALL first consult a cheap freshness signal (the source's coverage statistics for the bound concept) and SHALL skip the series read when nothing moved upstream since the last observation; a manual refresh SHALL always perform the series read regardless of the gate. A refresh SHALL NOT trigger any upstream data fetch: only cache-read tools are replayable, and the read-through/force-fetch variants SHALL NOT be invoked by any automatic trigger.

The gate is a signal, not a fact: because it comes from the source, it can be stale or wrong, and nothing inside a binding can falsify it. Skipping SHALL therefore be bounded in time. When the binding's last successful read is older than a configured bound (default 24 hours), a scheduled or on-open tick SHALL perform the series read even if the freshness signal is unchanged, and SHALL record that tick as having bypassed the gate rather than as having found nothing new. The bound SHALL be expressed as an age, not as a count of consecutive skips, so that a per-second rule and a daily rule are held to the same guarantee: no binding goes longer than the bound without a real read.

#### Scenario: a manual refresh always reads

- **WHEN** the user activates refresh on a bound chart
- **THEN** the bound data call is executed and the observation recorded, regardless of the freshness gate

#### Scenario: a scheduled tick skips when upstream has not moved

- **WHEN** a scheduled refresh tick runs, the freshness signal is unchanged since the last observation, and the last successful read is within the configured bound
- **THEN** no series read is made
- **AND** the refresh is recorded as skipped-for-freshness, not as an error

#### Scenario: the gate cannot park a binding forever

- **WHEN** a refresh tick runs, the freshness signal is unchanged since the last observation, and the binding's last successful read is older than the configured bound
- **THEN** the series read is performed and the observation recorded
- **AND** the tick is recorded as having bypassed the gate, including the age of the previous read, so that this read is distinguishable from one the gate allowed

#### Scenario: refresh never forces an upstream fetch

- **WHEN** any refresh of a bound chart executes
- **THEN** it calls only the bound cache-read tool
- **AND** no read-through or force-fetch variant is invoked
