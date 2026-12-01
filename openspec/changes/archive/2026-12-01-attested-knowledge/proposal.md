# Proposal

## Why

Phase 1 put real knowledge into the bundle, but every fact is still prose: a number in a page cannot be checked against how it was produced. OKF v0.3 makes attested computation first-class — a concept can name its runtime and the sanctioned way to compute a value, so a reader can confirm the agent ran the approved computation instead of writing a different number. This is the difference between a wiki and a trustworthy data knowledge base.

The security boundary must be explicit: knowledge pages are data, not code. Execution is limited to a server-side registry of named computations with typed parameters; a page selects one, it cannot define one. A `daas` runtime is defined as a seam behind configuration but is not wired to production credentials in this change.

## What Changes

- **New concept type `Attested Computation`**: frontmatter carries `runtime` (required for this type), optional typed `parameters`, and a `computation` id from the server registry. Concepts that consume a value link to the computation concept.
- **Computation registry and executor**: a server module exposes a closed registry of sanctioned computations (v1: `bundle.concept-count`, `bundle.type-count`, `bundle.trust-count`, `bundle.link-count`) with typed parameter validation. There is no arbitrary SQL, shell, or JavaScript taken from a page.
- **Deterministic attester**: the executor returns a receipt (computation id, normalized inputs, result, computed_at, digest); the attester recomputes and compares the digest. A receipt is `attested` only when the comparison succeeds.
- **Audit ledger**: every run records `concept_id`, receipt digest, verdict, and time in a new additive table, so the UI and retrieval can report the latest known state.
- **Read API and UI**: run a computation with parameters, show result + attested verdict + last run; the workspace surfaces this on `Attested Computation` pages.
- **Retrieval annotation**: a computation concept hit carries its latest verdict (`attested` / `failed` / `unknown`) and `computed_at`, so answers can cite a checked value.
- **`daas` runtime seam**: a runtime identifier is recognized but returns an explicit `runtime_unavailable` result until a connector and credentials are configured; it never silently falls back to prose.
- **Lint**: an `Attested Computation` without `runtime` or with an unknown runtime is a conformance error/warning; a value page linking to a missing computation is an unresolved-link warning.

## Capabilities

### New Capabilities
- `attested-computation`: the computation concept model, registry, executor/attester contract, receipts, audit, and read API.

### Modified Capabilities
- `knowledge-authoring`: the workspace can run a computation and display its attested verdict.
- `knowledge-wiki`: `Attested Computation` is a recognized type whose concepts carry runtime/parameters and a latest verdict in read models.

## Impact

- **Code**: new `knowledge-attest.js` (registry, executor, attester, receipts), `db.js` migration for the audit ledger, `server/routes/knowledge.js` run/audit endpoints, `knowledge-lint.js` rules, `web/src/components/knowledge/KnowledgeWorkspace.tsx` (run/verdict card), `packages/core/src/api/knowledge-api.ts`.
- **Dependencies**: none new; hashing uses `node:crypto`.
- **Security**: no page-provided code executes; runtimes are closed and parameter types are validated before execution.
- **Out of scope**: wiring the `daas` runtime to credentials/network, external HTTP runtimes, and signed third-party attesters.
