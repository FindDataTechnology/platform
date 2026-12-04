# Spec Delta

## ADDED Requirements

### Requirement: Upstream forwarding SHALL be bounded by a timeout

The router's HTTP and WebSocket forwarding SHALL apply an upstream deadline
configured by `SHARD_UPSTREAM_TIMEOUT_MS` (milliseconds; default `30000`; `0`
disables; invalid values fall back to the default). The deadline SHALL cover
connection establishment and the wait for the first upstream answer — the HTTP
response headers or the WebSocket handshake reply. A response or stream that has
started answering MUST NOT be cut off.

#### Scenario: a normal response is not cut off

- **WHEN** the executor answers within the deadline
- **THEN** the response is forwarded unchanged
- **AND** the shard is not marked unhealthy

### Requirement: An upstream timeout SHALL fail the request with 503 and mark the shard unhealthy

On expiry of the deadline the router SHALL abort the upstream request, mark that
shard unhealthy, and answer the caller `503` with a `Retry-After` header. A
client that disconnects or errors first MUST NOT mark the shard unhealthy.

#### Scenario: an executor accepts the connection and never answers

- **WHEN** a forwarded HTTP request's executor accepts the connection but no response headers arrive within the deadline
- **THEN** the upstream request is aborted
- **AND** the caller receives `503` with `Retry-After`
- **AND** the shard is marked unhealthy
- **AND** the next request bound to that shard is answered `503` at the router without being forwarded

#### Scenario: a client disconnect is not executor death

- **WHEN** the client disconnects before the executor answers
- **THEN** the upstream request is aborted
- **AND** the shard is not marked unhealthy

#### Scenario: a WebSocket upstream never completes the handshake

- **WHEN** an upgrade's upstream accepts the connection but no handshake reply arrives within the deadline
- **THEN** the client socket receives `503` with `Retry-After`
- **AND** the shard is marked unhealthy
- **AND** the next upgrade bound to that shard is answered `503` at the router without dialling the executor again
