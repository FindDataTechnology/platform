## ADDED Requirements

### Requirement: Per-agent usage is readable by the role's own owner

The system SHALL expose a per-agent usage read surface returning, for the requested window (default 7 days): each `agent_id` with its turn count and last-used timestamp. This surface SHALL be gated on the requesting identity (a logged-in user reads their own usage; an auth-off deployment's requester is the machine owner) and SHALL NOT require the ops credential. It SHALL draw from the same `pack_usage_events` rows as the per-pack aggregate — no second recording path, no second source of truth.

#### Scenario: An owner reads which roles they actually use

- **WHEN** a logged-in user requests their per-agent usage over 7 days
- **THEN** each agent id they used carries a turn count and a last-used timestamp, and agents they never used are simply absent (not zero-filled as if measured)

#### Scenario: No usage data without a record

- **WHEN** the window contains no rows for the requester
- **THEN** the surface answers with an empty list, never fabricated rows

#### Scenario: Unidentifiable requester is refused

- **WHEN** the per-agent surface is called with no resolvable requester identity on an auth-on deployment
- **THEN** the request is refused and no usage data is exposed

### Requirement: The ops per-pack aggregate keeps its gate and grouping

The existing ops-gated per-pack aggregate SHALL remain unchanged by this capability: same endpoint, same ops-credential requirement, same per-pack grouping. The two surfaces SHALL read the same rows and SHALL NOT diverge in what they count.

#### Scenario: The ops aggregate is unaffected

- **WHEN** the per-agent surface is added
- **THEN** `GET /api/ops/pack-usage` keeps its ops-credential gate and its per-pack grouping exactly as before