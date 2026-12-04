# Spec Delta

## ADDED Requirements

### Requirement: A forwarding failure SHALL mark the shard unhealthy

When forwarding a request (HTTP or WebSocket upgrade) fails with a transport
error that means the executor is unreachable — `ECONNREFUSED`, `EHOSTUNREACH`,
`ENETUNREACH`, `ETIMEDOUT`, `ECONNRESET`, `EAI_AGAIN`, or a timeout — the router
SHALL mark that shard unhealthy for a cooldown period. A request-level error
answered by a reachable cell MUST NOT mark the shard unhealthy.

#### Scenario: a dead executor stops receiving traffic

- **WHEN** the shard's executor refuses the connection (`ECONNREFUSED`) on a forwarded request
- **THEN** the router marks the shard unhealthy
- **AND** the next request bound to that shard is answered `503` at the router instead of being forwarded

#### Scenario: a reachable cell's own error is not a death sentence

- **WHEN** the executor accepts the connection and answers a request with an error status
- **THEN** the shard is not marked unhealthy

### Requirement: An unhealthy shard SHALL answer 503 + Retry-After, never reroute

While a shard is unhealthy, the router SHALL answer its requests with `503` and a
`Retry-After` header without forwarding, and MUST NOT reroute them to another
shard. After the cooldown expires the shard is treated as healthy again so the
next request acts as the probe; a probe that fails SHALL re-arm the cooldown.

#### Scenario: cooldown refusal names no other shard

- **WHEN** a request is refused during the cooldown
- **THEN** the response carries a `Retry-After` header
- **AND** its body names only the requested shard index and no other shard's host or port

#### Scenario: the shard recovers after the cooldown

- **WHEN** the cooldown has expired and the executor is reachable again
- **THEN** the next request is forwarded normally
- **AND** if that probe still fails, the shard is marked unhealthy for another cooldown

### Requirement: Active health probing SHALL be opt-in

The router MAY probe each executor's `GET /healthz` on an interval controlled by
`SHARD_ACTIVE_PROBE_SECS`. When the variable is unset or `0`, no active probe
runs and health is learned only from forwarding failures. A probe that fails or
times out SHALL mark the shard unhealthy; a 2xx response SHALL mark it healthy.

#### Scenario: active probe is off by default

- **WHEN** `SHARD_ACTIVE_PROBE_SECS` is unset or `0`
- **THEN** no active `/healthz` probe runs

#### Scenario: a failing active probe takes the shard out

- **WHEN** an active probe gets a non-2xx response or times out
- **THEN** the shard is marked unhealthy
