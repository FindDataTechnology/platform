## ADDED Requirements

### Requirement: A cell-down response SHALL NOT expose the executor address

When a forwarded request fails because the executor is unreachable, the gateway
SHALL answer a programmatic client with a generic error body (`Cell unavailable`)
that carries no upstream host, port, or transport detail. The concrete failure
MAY be logged server-side only after redacting any `host:port` address.

#### Scenario: JSON failure body is generic

- **WHEN** an API request fails to connect to the executor with `ECONNREFUSED 127.0.0.1:41234`
- **THEN** the response body is `{"error":"Cell unavailable"}`
- **AND** it contains no `127.0.0.1:41234` or any other executor address

#### Scenario: the detail is still diagnosable for operators

- **WHEN** the same failure is logged
- **THEN** the log names the failure kind (e.g. `ECONNREFUSED`)
- **AND** the executor address appears only as a redacted `<host:port>`

### Requirement: Anonymous shard-0 forwarding SHALL share the passive health signal

When the router forwards unauthenticated traffic (login surface, pages, static
assets, SPA shell) to shard 0, a transport failure that means the executor is
unreachable SHALL mark shard 0 unhealthy, exactly as the authenticated path
does. A request-level error answered by a reachable executor MUST NOT mark it
unhealthy.

#### Scenario: anonymous failure takes shard 0 out

- **WHEN** an anonymous forwarded request gets `ECONNREFUSED`
- **THEN** the next anonymous request is answered `503` at the router with a `Retry-After` header
- **AND** it is not forwarded to shard 0 during the cooldown
