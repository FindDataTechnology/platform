# attested-computation Specification

## Purpose
Lets a knowledge concept name a sanctioned computation and prove that a value was produced the approved way, with a closed registry, typed parameters, deterministic re-computation, and an auditable verdict.

## Requirements

### Requirement: Attested Computation concept model

A concept with `type: Attested Computation` SHALL carry a non-empty `runtime` and a `computation` id from the server-side registry. It MAY carry typed `parameters`. A concept that references a computed value SHALL do so with a standard link to the computation concept.

#### Scenario: Valid computation concept

- **WHEN** a concept has `type: Attested Computation`, `runtime: bundle-stats`, and `computation: bundle.concept-count`
- **THEN** it is readable and runnable

#### Scenario: Missing runtime is a conformance failure

- **WHEN** an `Attested Computation` concept has no `runtime`
- **THEN** lint reports an error for that concept

### Requirement: Closed computation registry

The executor SHALL run only computations present in a server-side registry. A page MUST NOT be able to supply SQL, shell, JavaScript, or a URL that the executor runs. Each registry entry SHALL declare its parameter schema and reject missing or wrongly typed parameters with a specific error.

#### Scenario: Unknown computation is refused

- **WHEN** a page names a computation id not in the registry
- **THEN** the run returns an error naming the unknown id and executes nothing

#### Scenario: Wrong parameter type is refused

- **WHEN** a required numeric parameter is supplied as a non-number
- **THEN** the run returns a validation error before computing

### Requirement: Executor receipt

A successful run SHALL return a receipt containing the computation id, normalized inputs, the result, `computed_at`, and a digest over the normalized receipt. The receipt SHALL be deterministic for the same bundle state and inputs.

#### Scenario: Receipt is produced

- **WHEN** a registered computation runs with valid parameters
- **THEN** the receipt carries the result, inputs, timestamp, and digest

#### Scenario: Same inputs produce the same digest

- **WHEN** the same computation runs twice over an unchanged bundle
- **THEN** both receipts carry the same digest

### Requirement: Deterministic attester

The attester SHALL recompute the sanctioned computation and compare its digest with the receipt. A receipt SHALL be reported as `attested` only when the digests match; otherwise it SHALL be reported as `failed` with a reason. The attester MUST NOT use an LLM.

#### Scenario: Matching recomputation attests

- **WHEN** the receipt digest equals the recomputed digest
- **THEN** the verdict is `attested`

#### Scenario: Divergence fails safe

- **WHEN** the recomputation produces a different digest
- **THEN** the verdict is `failed` and the value is not presented as attested

### Requirement: Audit ledger

Every run SHALL append an audit row with the concept id, computation id, digest, verdict, and timestamp. The latest row for a concept SHALL be retrievable and SHALL drive the read model's verdict.

#### Scenario: Latest verdict is read

- **WHEN** a concept has prior runs
- **THEN** its read model reports the latest verdict and `computed_at`

#### Scenario: Failed run is recorded

- **WHEN** a run fails attestation or validation
- **THEN** the failure is recorded with its reason

### Requirement: Runtime seam without arbitrary execution

A recognized runtime SHALL execute only through its sanctioned implementation. The `daas` runtime, when configured with an approved endpoint, credentials, and indicator allowlist, SHALL fetch values through the closed connector described in `daas-attested-runtime` and attest them by deterministic re-fetch. When no connector is configured, the `daas` runtime SHALL return an explicit `runtime_unavailable` result and MUST NOT attempt network access. In all cases the runtime MUST NOT fall back to returning page prose as the computed value, and a page MUST NOT provide a URL, SQL, shell, JavaScript, or an unlisted indicator.

#### Scenario: Unconfigured runtime is explicit

- **WHEN** a concept names the `daas` runtime and no connector is configured
- **THEN** the run returns `runtime_unavailable` and no value is attested

#### Scenario: Configured runtime executes the sanctioned path

- **WHEN** a concept names `daas.<allowlisted-indicator>` and the connector is configured
- **THEN** the run executes only the fixed sanctioned request and reports an attestation verdict

### Requirement: Retrieval carries attestation state

A retrieval hit for an `Attested Computation` concept SHALL carry the latest verdict (`attested` / `failed` / `unknown`) and `computed_at`, so a citation can distinguish a checked value from an unchecked one.

#### Scenario: Hit carries verdict

- **WHEN** a computation concept is returned by search
- **THEN** its hit includes the latest verdict and computed time
