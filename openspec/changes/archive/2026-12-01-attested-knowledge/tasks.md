# Tasks

## 1. Registry, executor, attester

- [x] 1.1 Implement the closed computation registry and typed parameter validation; verify unknown ids and wrong parameter types are refused before execution.
- [x] 1.2 Implement receipt construction and canonical digest (sorted keys, computed_at excluded from digest); verify the same inputs over an unchanged bundle produce the same digest.
- [x] 1.3 Implement the deterministic attester (recompute + digest compare) with `attested` / `failed` / `invalid` / `unavailable` verdicts; verify a forced mismatch reports `failed`, not attested.
- [x] 1.4 Implement the `daas` runtime seam returning `runtime_unavailable` without a configured connector; verify it never returns prose as a value.

## 2. Audit ledger and read API

- [x] 2.1 Add the additive `knowledge_attestations` migration and accessors; verify a run appends a row and the latest verdict is retrievable.
- [x] 2.2 Add run and latest-audit endpoints to the knowledge REST API; verify a run returns receipt + verdict and a missing concept returns 404.
- [x] 2.3 Record failed/invalid runs with their reason; verify a validation failure leaves an audit row with verdict `invalid`.

## 3. Retrieval and lint

- [x] 3.1 Annotate `Attested Computation` search hits with the latest verdict and `computed_at`; verify an attested concept and an unknown concept are distinguishable in results.
- [x] 3.2 Add lint rules for missing runtime (error), unknown runtime (warning), and unknown computation id (warning); verify each with a fixture and that existing lint exit codes are unchanged.

## 4. Workspace

- [x] 4.1 Add the computation card to `Attested Computation` pages (runtime, computation id, typed inputs, run action); verify a run shows result + verdict + computed time.
- [x] 4.2 Show the latest known verdict on open and explain `runtime_unavailable` without presenting a value; verify in the running app.

## 5. Acceptance

- [x] 5.1 Run the full affected unit set and verify green.
- [x] 5.2 Deploy and verify in-pod: run a computation, confirm audit row, retrieve it via search with verdict, and check the workspace card.
- [x] 5.3 Verify no page-provided code path exists: an unknown computation id and an injection-looking `computation` value both refuse.

## Workflow follow-up

- Archive after production verification.
- Follow-ups: daas connector with approved credentials, external/signed attester.
