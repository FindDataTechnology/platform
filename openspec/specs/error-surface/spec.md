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

- **WHEN** a downstream gateway client rejects with `connect ECONNREFUSED 198.51.100.3:30480`
- **THEN** the client sees `gateway unreachable: connect ECONNREFUSED <host:port>`

### Requirement: Redaction SHALL cover IPv6, Windows paths and schemeless credentials

The shared redactor MUST mask bracketed IPv6 (including IPv4-mapped), bare IPv6
addresses, Windows/UNC and POSIX absolute paths (including paths whose
intermediate components contain spaces), and credential-bearing query strings
on schemeless inputs. It MUST NOT mangle dates or clock times.

#### Scenario: an IPv4-mapped or bare IPv6 address is masked

- **WHEN** the detail contains `[::ffff:127.0.0.1]:8080`, `2001:db8::1:8080` or `fe80::1`
- **THEN** the returned text replaces each address with `<host:port>`

#### Scenario: Windows and spaced paths are masked in full

- **WHEN** the detail contains `C:\Users\x\app\main.log` or `/var/log/my app/error.log`
- **THEN** the whole path becomes `<path>` with no trailing fragment

#### Scenario: a schemeless URL's token is masked

- **WHEN** the detail contains `api.internal/hooks?access_token=SECRET`
- **THEN** the token value becomes `<redacted>`

#### Scenario: dates and times survive

- **WHEN** the detail contains `12/04/2026` or `12:30:45`
- **THEN** the text is returned unchanged

### Requirement: Client error codes SHALL come from an allowlist

A client-facing `code` MUST be a caller-supplied static code or a member of the
shared allowlist. Any other `err.code` MUST be replaced with `internal_error`
(5xx) or `invalid_request` (4xx).

#### Scenario: an internal driver code is not exposed

- **WHEN** a handler answers `500` for an error carrying `code: "SQLITE_PRIVATE_TABLE"`
- **THEN** the body's `code` is `internal_error`

### Requirement: No 500 handler or WebSocket payload SHALL echo a raw error message

Every `res.status(500)` path and every WebSocket `error`/`cron_error` payload MUST
route the message through `publicError`, `publicErrorFor` or `redactDetail`.

#### Scenario: the static gate finds no raw echo

- **WHEN** the source tree is scanned for `res.status(500).json({ error: err.message })`
  or a WS `message: err.message`
- **THEN** no offender exists under `server/`, `gateway/` or `lib/`
