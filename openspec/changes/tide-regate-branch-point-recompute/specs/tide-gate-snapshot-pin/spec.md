# tide-gate-snapshot-pin delta

## ADDED Requirements

### Requirement: the branch point is recomputed when the recorded base drifted

When a card's recorded baseSha is not an ancestor of its delivery commit, regate SHALL recompute the true branch point as merge-base(delivery, gitee/main) and use it as the fallback base, recording both values in the event; a delivery with no common ancestor still refuses.

#### Scenario: recorded base drifted past the lane fork
- **WHEN** baseSha is a main commit newer than the lane's fork
- **THEN** the probe judges against merge-base(delivery, main), labels baseRecomputed:true with the original base in evidence

#### Scenario: genuinely unrelated delivery
- **WHEN** the delivery shares no ancestor with main
- **THEN** the refusal stays (unrelated), never a fabricated pass
