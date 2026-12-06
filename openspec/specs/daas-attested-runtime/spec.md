# daas-attested-runtime Specification

## Purpose
Adds the sanctioned `daas` runtime for attested computations: an operator-configured, allowlisted data connector whose values are fetched through a fixed call shape and re-fetched by a deterministic attester. The surface stays closed — the page names an indicator and typed parameters, never a URL, SQL, or code.

## Requirements

### Requirement: Config-gated activation

The `daas` runtime SHALL be active only when the operator configures a base URL, a bearer token, and an indicator allowlist. Absent or partial configuration SHALL keep the existing behavior: the run returns `runtime_unavailable` and performs no network access. Configuration SHALL be evaluated at run time, not only at import.

#### Scenario: No connector configured

- **WHEN** a concept has `runtime: daas` and none of the daas env settings are present
- **THEN** the run returns `runtime_unavailable` with no receipt and no request

#### Scenario: Partial configuration is not activation

- **WHEN** a base URL is set but the token or allowlist is missing
- **THEN** the run still returns `runtime_unavailable`

### Requirement: Allowlisted call surface

A daas computation SHALL be named `daas.<indicator>`. The indicator MUST appear in the configured allowlist; otherwise the run SHALL be `invalid` and MUST NOT issue a request. Parameters SHALL be flat scalars (bounded string, finite number, or boolean) with bounded count and key charset; nested values and oversized input SHALL be refused. Parameters are transmitted only as query values.

#### Scenario: Unlisted indicator is refused

- **WHEN** a concept names `daas.secret` and `secret` is not in the allowlist
- **THEN** the run returns `invalid` and zero requests are made

#### Scenario: Invalid computation shape is refused

- **WHEN** a daas concept's computation id does not start with `daas.`, or a parameter is an object/array
- **THEN** the run returns `invalid` before any request

### Requirement: Fixed sanctioned request shape

The executor SHALL issue exactly a `GET` to the configured base URL plus `/indicators/<url-encoded indicator>` with the configured bearer token, and no other host, path, method, headers, or body chosen by the page. A page-supplied string that looks like a URL or SQL SHALL be sent only as a query value and MUST NOT alter the request target.

#### Scenario: URL/SQL-looking values stay inert

- **WHEN** a computation supplies parameters `url=http://evil.example/...` and `sql=SELECT ...`
- **THEN** every request still targets the configured base and the allowlisted indicator path, with those strings present only as query values

#### Scenario: Response contract

- **WHEN** the endpoint responds non-2xx, times out, or returns JSON without a `result` field
- **THEN** the run is `failed` with a reason and no value is attested

### Requirement: Deterministic daas attester

The attester MUST re-run the same sanctioned computation through the connector and compare the canonical receipt digest. The verdict SHALL be `attested` only when both fetches produce the same digest; otherwise it SHALL be `failed`. The attester MUST NOT use an LLM.

#### Scenario: Stable re-fetch attests

- **WHEN** two sanctioned fetches of the same indicator and parameters return the same result
- **THEN** the verdict is `attested`

#### Scenario: Drift fails safe

- **WHEN** the second fetch returns a different result (or errors)
- **THEN** the verdict is `failed` and the value is not presented as attested

### Requirement: Receipt and audit parity

A daas run SHALL produce a receipt with the same fields as bundle computations (`computation`, normalized `inputs`, `result`, `computed_at`, `digest`) and SHALL append the same audit row (`knowledge_attestations`) with verdict, digest, and reason. No separate ledger is introduced.

#### Scenario: Daas run is audited

- **WHEN** a daas computation runs via the recording executor
- **THEN** the latest attestation for that concept carries the daas verdict and digest

### Requirement: Retrieval annotation for daas-backed facts

A retrieval hit for a daas-backed `Attested Computation` SHALL carry the latest verdict and `computed_at`, so a citation can distinguish a checked value from an unchecked one.

#### Scenario: Hit carries daas verdict

- **WHEN** a daas computation concept is returned by search after a run
- **THEN** its hit includes the latest verdict and computed time

### Requirement: Configured indicator visibility

Configured indicators SHALL be listed as registry computations (`daas.<indicator>`) without contacting the endpoint. Lint SHALL accept `daas.<indicator>` ids and SHALL report an unlisted indicator only while a connector is configured.

#### Scenario: Listed and linted

- **WHEN** the allowlist contains `pe_ratio`
- **THEN** `listComputations` includes `daas.pe_ratio`, and a concept naming `daas.other` gets a not-allowlisted warning
