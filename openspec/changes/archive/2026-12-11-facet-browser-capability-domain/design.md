# Design

## Context

See proposal.md - Why. Constraints that shape the approach:

- **Our services run on Linux k3s** (cheap/tencent contexts). Steel is Apache-2.0, Docker self-host, and runs **all three platforms** (Linux cluster + Windows/macOS desktop nodes via host Chrome). One runtime everywhere; no second provider needed.
- **Existing browser code is a different axis**: `browser-use` / `browser-lane-service` give a *cell's agent* a browser tool (identity = the cell's peer process, per-turn, `@playwright/mcp`). This change adds an *identity-scoped, externally-callable* execution resource for tide/controllers. They coexist; neither replaces the other.
- **Reuse the auth seam**: `facet/session-routes.js` and `facet/mobile-dispatch-routes.js` already do `resolveUser` → serve an external caller. The browser domain is the same shape with a different execution face.
- **tide gate already has an acceptance-probe seam** (`buildAcceptanceProbe` → `task-flow` kinds, and the new `buildGithubCiProbe`/`buildHttpStatusProbe` from today). A `browser-steps` kind plugs into the same place.

## Goals / Non-Goals

**Goals**
- A身份化 broker in facet: `resolveUser` → pick provider → A (steps→verdict+evidence) / B (acquire handle).
- Steel self-hosted as the **default/online** provider (context reuse, CDP, screenshots, anti-detect, interactive live-view for human takeover).
- Cloud CDP as a pluggable optional provider.
- `browser-steps` acceptance kind wired into tide gate.
- Honest provider capability degradation (no silent provider swap, no fake pass on `unknown`).

**Non-Goals**
- Not replacing `browser-use`/`browser-lane-service` (cell tool lane stays).
- Not building our own browser runtime — Steel/cloud CDP are the runtimes.
- No visual dashboard for browser sessions in v1 (Steel's own live-view UI suffices for debugging).

## D1. Broker shape and the two call forms

```
facet/browser-domain/
  broker.js          resolveUser → provider registry → dispatch A|B
  providers/steel.js  Steel API adapter (sessions/context/actions, CDP, live-view handoff)
  providers/cdp.js    generic CDP endpoint (Browserbase/Browserless/self)
  context-store.js    owner → Steel context-id mapping (per owner, DNA of isolation)
```

- **A (judge)**: `POST /api/browser/run {steps, provider?, owner?}` → provider executes steps, returns `{status: pass|fail|unknown, evidence:{screenshots, failedStep?}}`. Steps are a fixed JSON vocabulary (goto/waitFor/assertText/click/fill/screenshot) mapped to each provider's action API — never raw code from the caller in v1 (raw code is B's job).
- **B (lease)**: `POST /api/browser/acquire {provider?, owner?}` → `{sessionId, cdpEndpoint, provider}`; caller connects a standard CDP client. `POST /api/browser/release {sessionId}`.
- Auth: every route goes through `resolveUser`; the returned session is tagged with the owner and stored so a later call without that identity cannot touch it.

## D2. Provider registry & selection

- Registry: `{steel, cdp-cloud}`, each `{available(), run(steps), acquire(), release()}`.
- Selection order when the caller does not name one: **steel (default) → cdp-cloud if configured**. A request that names an unavailable provider MUST return `{status:"unavailable", reason}` — never fall through to another provider dressed as success.
- Each provider declares `capabilities: {humanLogin, liveView, headless, cdp, screenshots, contextReuse}`; the broker refuses to route a request whose required capability the provider lacks (D3 honesty rule). Human-login/2FA is satisfied by `liveView` (Steel interactive live-view); a provider without it returns `unavailable`.

## D3. Login-state context reuse & isolation

**Model**: a browser login is a Steel `sessionContext` (cookies/localStorage), whose ownership, isolation and lifetime live in the broker's `context-store` keyed by `(owner, provider)` — NEVER in Steel (each Steel session is an isolated incognito context; Steel persists nothing across our sessions). Login flow: authenticate once → export `sessionContext` → store under the owner → every later session for that owner is created with `sessionContext` → already signed in.

- **Whose login (owner)**:
  - **Human owner** (a logged-in 壹座/谦面 user): their identity. On first use of a site, the broker hands the session's interactive live-view (owner-authed) to them; they sign in once; the broker exports the cookie into THEIR context. Reused for all their sessions. Never fabricated who is who — owner is from `resolveUser`.
  - **Shared service account** (e.g. a test account a tide gate verifies as): creds from a **k8s secret** (never code/pack); a headless login script (task 2.4) signs in once and exports the context under a "service owner".
- **Expiry**: cookie expiry → the site redirects to login → Steel provider reports `unavailable: needs_reauth` (or `context_expired`); the broker surfaces it and offers live-view re-login; never auto-fakes a logged-in session. A background liveness probe MAY mark `needs_reauth` per owner so the next use is warned early.
- **Isolation is the security spine**: a child subagent on behalf of owner A may use A's context; no other owner, and no process, may read A's cookies/artifacts. Enforced at the broker (owner from `resolveUser`, not from request body) + Steel per-context separation + encrypted-at-rest store (D3.1). This inherits the `browser-lane-service` precedent goal ("每 cell 独立状态") but keyed on owner, not cell.

## D3.1 Online login-state persistence (the cluster case)

The in-memory `context-store` is fine for LOCAL (a restart forcing re-login is the safe default). Online it is not — pod restarts and multiple replicas would drop every login and force the user to re-auth constantly. Online store SHALL be:

- **Persistent + shared across replicas**: backend = PG (canonical `guangzhou-xinru`) or Redis (`fd-redis`). Table/key = `(owner, provider[, site]) → encrypted context JSON`. Replicas read/write the same store; a pod restart does not lose logins.
- **Encrypted at rest (envelope)**: a login cookie is a credential. Context JSON is stored **encrypted** with a key from a k8s secret (e.g. `CONTEXT_ENCRYPTION_KEY`), AES-GCM. A direct DB/Redis read must NOT yield plaintext cookies; only the broker (holding the key) can decrypt. Key rotation = re-encrypt on next write / lazy.
- **No outer boundary leak**: the store is reachable only by the broker (cluster-internal), and the broker gates every read by owner auth — DB creds alone are not enough to read another owner's session.
- **`context-store` gains a pluggable backend**: `createContextStore({ backend })` where backend ∈ `memory` (local default) | `pg` | `redis`. The interface (get/set/has/delete by owner) stays; only persistence moves. **v1 ships `memory`; the `pg`/`redis` backend is the online follow-up** (this change records the contract; the backend is a task, not built here).
- **Failure honesty**: if the persistent store is unreachable, the broker MUST report `unavailable: context_store_unavailable` rather than silently creating a logged-out session (which would look like "the site logged me out").

## D4. Steel deployment

- `fd-infra-deploy/all-services/steel/values.yaml`: one Deployment + Service in its own namespace; image `ghcr.io/steel-dev/steel-browser` pinned by digest (same tag-discipline as other images); a NodePort or cluster-internal Service the broker reaches.
- **No unauthenticated exposure**: Steel's control port has no auth by default (README warns). Mitigation: only cluster-internal Service (no public route) + a broker-side shared secret header, or a sidecar auth. Must be in the deploy values.
- Capacity: one Steel pod = N concurrent sessions bounded by memory; set `maxSessions`, expose `/health` + session count; broker queues/rejects past cap (matches the "容量如实暴露" requirement).
- Anti-detection: Steel's stealth/fingerprint defaults; real-site封 is the biggest operational risk (see Risks).

## D5. tide gate wiring

- `task-flow` kind `browser-steps` (see spec delta). `server/browser-steps-probe.js` implements the `probes.acceptance` path for it: POST to the broker A endpoint, map `{pass|fail|unknown}` + screenshot evidence into a `task-flow` verdict. `unknown` never counts as pass (matches the gate's existing posture).

## Risks / Trade-offs

- **Steel is public beta** (README self-declares) → API may shift. Mitigation: pin image digest, isolate Steel specifics in `providers/steel.js` so an API change touches one file.
- **Real-site blocking**: self-hosted headless gets fingerprinted/blocked by some sites (eastmoney etc. already ban free proxies per repo Gotchas). A blocked site must read as `unknown`/`unavailable`, not silent `fail`. If a site needs a real human profile, run Steel on a desktop node with host Chrome (`CHROME_EXECUTABLE_PATH`) and use interactive live-view — still one runtime, no second provider.
- **Memory**: Steel + chromium per pod is heavy; must set per-pod session caps and node headroom (align with the cluster's 86%-full disk / quota discipline; see AGENTS.md cluster notes).

## Migration

Greenfield: new broker + new Steel service + one new acceptance kind. No existing behavior changes; `browser-use`/`browser-lane-service` untouched. Rollback = unset the broker route / omit the Steel service; gate's `browser-steps` kind simply never appears.
