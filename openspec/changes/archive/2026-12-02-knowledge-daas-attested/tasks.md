# Tasks

## 1. Connector

- [x] 1.1 `knowledge-daas.js`: `daasConfig()` / `daasAllowlist()` read `KNOWLEDGE_DAAS_URL`, `KNOWLEDGE_DAAS_TOKEN`, `KNOWLEDGE_DAAS_ALLOWLIST`; partial config = unconfigured
- [x] 1.2 Fixed call shape `GET <base>/indicators/<indicator>`, bearer token, timeout (`KNOWLEDGE_DAAS_TIMEOUT_MS`, default 10s)
- [x] 1.3 Parameter validation: flat string/number/boolean only, ≤32 params, key charset, ≤200-char strings
- [x] 1.4 Response contract `{ result: ... }`; non-2xx / malformed / timeout are failed runs

## 2. Runtime executor + attester

- [x] 2.1 `runComputation` / `runAndRecord` made async; compute route awaits
- [x] 2.2 `daas` runtime: unconfigured → `runtime_unavailable` (unchanged); unknown/`daas.`-less id → `invalid`
- [x] 2.3 Non-allowlisted indicator → `invalid` before any request
- [x] 2.4 Receipt reuses `buildReceipt` / `digestReceipt`; second sanctioned fetch compared → `attested` / `failed`
- [x] 2.5 Audit parity: runs written to `knowledge_attestations` via `runAndRecord`
- [x] 2.6 `listComputations()` appends configured daas indicators; lint accepts `daas.<indicator>` and warns `attested-daas-indicator-not-allowlisted` only when configured
- [x] 2.7 Retrieval annotation verified for daas-backed computation hits (`attested` / `computedAt`)

## 3. Tests

- [x] 3.1 `scripts/test-knowledge-daas.mjs`: unconfigured → `runtime_unavailable`
- [x] 3.2 Configured (fake HTTP endpoint) → fetch + attest pass; token + path + params observed; audit row recorded
- [x] 3.3 Mismatch on re-run → `failed` with `recomputed digest differs`
- [x] 3.4 Non-allowlisted indicator → `invalid`, zero requests; direct connector call rejected
- [x] 3.5 No URL/SQL passthrough: URL-shaped/SQL values stay query values, path stays fixed; URL-shaped computation id refused; nested params refused
- [x] 3.6 Existing `scripts/test-knowledge-attest.mjs` updated for async and still green

## 4. Docs

- [x] 4.1 `docs/knowledge-wiki.md`: daas concept shape + env config + ships-dark behavior
- [x] 4.2 `.env.example`: `KNOWLEDGE_DAAS_*` entries

## 5. Real endpoint activation

- [x] 5.1 No sanctioned endpoint/credentials were available in this environment at proposal time; the runtime shipped dark first.
- [x] 5.2 Verified against the sanctioned endpoint (2026-12-02): the DAAS catalog sidecar (`fd-daas-mcp:8312`) serves a deterministic `GET /indicators/600519_ma5?limit=100` (read-only SQLite `observations`, earliest-prefix pinned). Production `runAndRecord` returned `attested`, digest `180227b8…d48ae542`; the audit row carried the same digest and a manual connector re-run reproduced it exactly. Unconfigured → `runtime_unavailable`; non-allowlisted → `invalid` with zero requests; a controlled second-fetch drift → `failed` (`recomputed digest differs`).
- [x] 5.3 Confirmed the live response contract is `{ "result": { indicator, count, points:[{date,value}] } }`; the connector accepts it unchanged (no adaptation needed). Determinism is guaranteed by the adapter's `(date, source, function_name)` ordering plus the immutable `limit` prefix.

Archived 2026-12-02 after 5.2/5.3 were verified on the live endpoint.
