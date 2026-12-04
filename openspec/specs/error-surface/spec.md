# error-surface Specification

## Purpose

What a failed request tells the caller, and what it must never tell them. Platform
errors may carry a stable code and a human reason; they must not carry the
transport or storage internals (request URLs, tokens in query strings, host:port
pairs, absolute filesystem paths) that an operator needs only in the log.

## Requirements

### Requirement: Client-facing errors SHALL NOT carry transport internals

An error string returned in an HTTP response body or WebSocket error payload
MUST NOT contain a request URL, an IP host:port, an absolute filesystem path, or
a raw driver/transport message. A caller that needs a reason MAY receive a
static message plus a stable `code`; the unredacted detail SHALL go to the
operator log only.

#### Scenario: an upstream URL with a token never reaches the client

- **WHEN** an outbound call whose URL carries `?access_token=<secret>` fails or times out
- **THEN** the thrown error's message contains no URL and no token
- **AND** the token-bearing URL is available only on an error property for logging

#### Scenario: a driver error is answered generically

- **WHEN** a route catches a raw driver/transport error while building a `500`
- **THEN** the client receives `{ error: <static>, code: <stable> }`
- **AND** the logged line has host:port and paths replaced by placeholders

### Requirement: Reasons that are surfaced SHALL be redacted

When a route deliberately keeps a human-readable reason in a `502` body, the
reason MUST pass through the shared `redactDetail` transform so URLs, host:port
pairs and absolute paths are replaced with placeholders.

#### Scenario: a gateway-unreachable 502 keeps the cause but not the address

- **WHEN** a downstream gateway client rejects with `connect ECONNREFUSED 100.64.0.3:30480`
- **THEN** the client sees `gateway unreachable: connect ECONNREFUSED <host:port>`
