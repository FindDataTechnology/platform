# Spec Delta

## MODIFIED Requirements

### Requirement: Runtime seam without arbitrary execution

A recognized runtime SHALL execute only through its sanctioned implementation. The `daas` runtime, when configured with an approved endpoint, credentials, and indicator allowlist, SHALL fetch values through the closed connector described in `daas-attested-runtime` and attest them by deterministic re-fetch. When no connector is configured, the `daas` runtime SHALL return an explicit `runtime_unavailable` result and MUST NOT attempt network access. In all cases the runtime MUST NOT fall back to returning page prose as the computed value, and a page MUST NOT provide a URL, SQL, shell, JavaScript, or an unlisted indicator.

#### Scenario: Unconfigured runtime is explicit

- **WHEN** a concept names the `daas` runtime and no connector is configured
- **THEN** the run returns `runtime_unavailable` and no value is attested

#### Scenario: Configured runtime executes the sanctioned path

- **WHEN** a concept names `daas.<allowlisted-indicator>` and the connector is configured
- **THEN** the run executes only the fixed sanctioned request and reports an attestation verdict
