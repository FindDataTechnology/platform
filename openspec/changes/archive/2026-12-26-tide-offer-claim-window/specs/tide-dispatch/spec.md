# tide-dispatch delta

## Purpose

gate-snapshot-pin-discipline 的 review-verify 卡连续 **9 次**派发全部报 budget=ledger_contended，但台账零活跃 claim、写锁 20ms 内可得——「竞争」是谎报。

## ADDED Requirements

### Requirement: claim refusal names its real cause

The dispatcher SHALL record a claim-stage failure under its actual code (not_offered / assigned_elsewhere / cluster_locked / not_found) and reserve `task.ledger_contended` for genuine SQLITE_BUSY lock exhaustion.

#### Scenario: a queued card mislabeled as contention
- **WHEN** claimTask returns `{ok:false, code:"not_offered"}` for a card still queued
- **THEN** the ledger event is `task.claim_not_offered` and no `task.ledger_contended` is written

#### Scenario: real lock exhaustion stays contended
- **WHEN** every claim attempt fails with SQLITE_BUSY
- **THEN** the card records `task.ledger_contended` with reason `claim_backoff_exhausted`

### Requirement: a fresh offer survives a wave close

`closeWave` SHALL NOT reclaim an offered card younger than the handoff minimum age (120s), so an in-flight offer→claim handoff is not raced by the stale reclaim.

#### Scenario: offer mid-handoff
- **WHEN** a card was offered 30s ago and its wave closes
- **THEN** the card stays `offered` (no `task.stale_offered_reclaimed`)

#### Scenario: genuinely stale offer
- **WHEN** a card has been offered for 200s and its wave closes
- **THEN** it is reclaimed to `queued` with `task.stale_offered_reclaimed`
