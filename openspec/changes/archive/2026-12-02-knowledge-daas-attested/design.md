# Design

## Context

`attested-computation` shipped a closed registry and a `daas` runtime seam that always returns `runtime_unavailable`. The proposal asks for the real `daas` runtime: a computation concept names an indicator and parameters; the executor fetches the sanctioned result through an approved endpoint and credentials; a deterministic attester re-runs and compares. The sanctioned endpoint/credentials were **not available at proposal time**, so the runtime first shipped dark: config-gated and verifiable against a fake connector. They were provisioned on 2026-12-02: the DAAS catalog sidecar's deterministic `GET /indicators/<id>` face (read-only SQLite `observations`, `limit`-pinned earliest prefix), verified live in task 5.2.

Existing substrate this builds on:

- `knowledge-attest.js` — runtime registry, `runComputation` / `runAndRecord`, receipts, digest, attester.
- `knowledge-lint.js` — declares known runtimes/computations, currently warns for unknown computation ids.
- `knowledge-store.js` — search hits for `Attested Computation` already carry `attested` / `computedAt`.
- `knowledge_attestations` — audit ledger (schema v143), already written by `runAndRecord`.

## Goals / Non-Goals

**Goals**

- Add a `daas` executor behind explicit operator config (base URL, token, indicator allowlist).
- Keep the closed surface: the page never provides a URL, SQL, code, or an unlisted indicator.
- Deterministic attester: re-fetch the same sanctioned call and compare digests; drift fails safe.
- Receipt and audit parity with bundle computations; retrieval annotation keeps working.
- Absent config keeps today's `runtime_unavailable`.

**Non-Goals**

- Arbitrary SQL / arbitrary HTTP / agent-authored queries.
- Browser- or gateway-side credential handling.
- A retry/backoff policy or caching layer beyond the single re-fetch.
- Verifying a real endpoint where none exists (now done: the DAAS catalog sidecar face, task 5.2).

## Decisions

### D1 Config-gated activation (ships dark)

Activation requires all of `KNOWLEDGE_DAAS_URL`, `KNOWLEDGE_DAAS_TOKEN`, and `KNOWLEDGE_DAAS_ALLOWLIST`. Partial config is treated as unconfigured: `runComputation` returns `runtime_unavailable` and makes no network call. `daasConfig()` is evaluated at call time so tests and operators can toggle without restarting imports.

### D2 Allowlisted call surface only

A daas computation is named `daas.<indicator>` in the concept's `computation` field. The indicator must appear in `KNOWLEDGE_DAAS_ALLOWLIST`; otherwise the run is `invalid` before any request. Parameters are flat scalars (string ≤200 chars, finite number, boolean), at most 32, with `[A-Za-z0-9_.-]` keys; nested values and oversized input are refused. They are sent as query **values** only.

The executor builds exactly one shape: `GET <configured base>/indicators/<encodeURIComponent(indicator)>?<params>` with `Authorization: Bearer <token>`. The page cannot choose the host, path, method, headers, or body. SQL/URL-looking strings are inert values.

### D3 Sanctioned response contract

The endpoint returns JSON with a `result` field; anything else is a failed run. This is the documented contract the real connector must honor. Non-2xx and timeouts are failed runs with a reason and no attested value.

### D4 Deterministic attester re-fetches

The attester performs a second sanctioned fetch and compares `digestReceipt({computation, inputs, result})`. Equal digests → `attested`; different → `failed` with `recomputed digest differs`; second-fetch error → `failed`. Because the source is live, drift between the two fetches is intentionally surfaced as failure rather than papered over.

### D5 Receipt and audit parity

Daas runs reuse `buildReceipt` / `digestReceipt` and `runAndRecord`, so receipts carry the same fields (`computation`, `inputs`, `result`, `computed_at`, `digest`) and the same `knowledge_attestations` rows. No new table.

### D6 Async executor

Network execution requires `runComputation` and `runAndRecord` to be `async`; the compute route awaits. Bundle computations are unchanged in behavior and now return through the same async path.

### D7 Lint / listing

`listComputations()` appends configured daas indicators. Lint accepts `daas.<indicator>` ids without the static-registry warning, and reports `attested-daas-indicator-not-allowlisted` only when a connector is configured. With no connector configured, lint stays quiet (ships dark).

## Risks / Trade-offs

- **Live non-determinism** — two fetches of a live series can disagree; the verdict is `failed` by design. A real endpoint that needs pinned snapshots must expose them through the indicator contract.
- **Contract mismatch** — the fake connector encodes our assumed `{result}` contract; the real endpoint may differ. Only the connector module changes when that is known.
- **Timeout default** — 10s (`KNOWLEDGE_DAAS_TIMEOUT_MS`), chosen to keep a compute request bounded; tune per endpoint.
