# Proposal

## Why

The attested-computation substrate shipped with a closed registry and a `daas` seam that returns `runtime_unavailable`. The unique value of the knowledge base — numbers you can re-compute — only exists once a sanctioned data connector is wired.

## What Changes

- Add a `daas` runtime implementation behind an approved endpoint and credentials: a computation concept names an indicator/query and parameters; the executor fetches the sanctioned result, and a deterministic attester re-runs and compares.
- Keep the existing security boundary: no page-provided SQL/URL/code; the connector exposes only an allowlisted call surface.
- Add receipt/audit parity with the existing bundle computations, and retrieval annotation for daas-backed facts.
- Configuration is explicit; absent configuration keeps today's `runtime_unavailable`.

## Capabilities

### New Capabilities
- `daas-attested-runtime`: the sanctioned daas connector, its allowlist, receipts, and attestation.

### Modified Capabilities
- `attested-computation`: adds the daas runtime executor/attester while keeping the closed-registry rule.

## Impact

- **Code**: `knowledge-attest.js` runtime registry extension, a connector module, config/env.
- **External**: approved endpoint + credentials + network path (not yet available).
- **Out of scope**: arbitrary SQL, external HTTP runtimes, third-party attesters.
