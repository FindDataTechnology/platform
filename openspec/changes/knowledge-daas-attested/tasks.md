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

## 5. Real endpoint activation (blocked, not done)

- [x] 5.1 No sanctioned endpoint/credentials were available in this environment; nothing to wire. Runtime ships dark only.
- [ ] 5.2 Verify against the approved endpoint once provisioned: one allowlisted indicator returns `attested`, and the audit row's digest matches a manual re-run
- [ ] 5.3 Confirm the real response contract matches `{ result: ... }` (or adapt the connector)

Archived only when 5.2/5.3 are done on a real endpoint; until then the change ships dark on `feat/knowledge-daas-runtime`.
