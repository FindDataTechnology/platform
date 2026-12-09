# Design

## Context

See proposal.md - Why. Constraints that shape the approach:

- **Our services run on Linux k3s** (cheap/tencent contexts). Steel is the only surveyed provider that runs there (Docker, Apache-2.0, self-host). ego lite has no Linux installer → cannot be the online base.
- **Existing browser code is a different axis**: `browser-use` / `browser-lane-service` give a *cell's agent* a browser tool (identity = the cell's peer process, per-turn, `@playwright/mcp`). This change adds an *identity-scoped, externally-callable* execution resource for tide/controllers. They coexist; neither replaces the other.
- **Reuse the auth seam**: `facet/session-routes.js` and `facet/mobile-dispatch-routes.js` already do `resolveUser` → serve an external caller. The browser domain is the same shape with a different execution face.
- **tide gate already has an acceptance-probe seam** (`buildAcceptanceProbe` → `task-flow` kinds, and the new `buildGithubCiProbe`/`buildHttpStatusProbe` from today). A `browser-steps` kind plugs into the same place.

## Goals / Non-Goals

**Goals**
- A身份化 broker in facet: `resolveUser` → pick provider → A (steps→verdict+evidence) / B (acquire handle).
- Steel self-hosted as the **default/online** provider (context reuse, CDP, screenshots, anti-detect).
- ego desktop as a **supplementary** provider for real-login/handOff; cloud CDP as a pluggable third.
- `browser-steps` acceptance kind wired into tide gate.
- Honest provider capability degradation (no silent provider swap, no fake pass on `unknown`).

**Non-Goals**
- Not replacing `browser-use`/`browser-lane-service` (cell tool lane stays).
- Not running ego on Linux (impossible today); ego stays desktop-only.
- Not building our own browser runtime — Steel/ego/cloud are the runtimes.
- No visual dashboard for browser sessions in v1 (Steel's own live-view UI suffices for debugging).

## D1. Broker shape and the two call forms

```
facet/browser-domain/
  broker.js          resolveUser → provider registry → dispatch A|B
  providers/steel.js  Steel API adapter (sessions/context/actions, CDP)
  providers/ego.js    node-registry + `ego-browser nodejs` script runner
  providers/cdp.js    generic CDP endpoint (Browserbase/Browserless/self)
  context-store.js    owner → provider-context-id mapping (per owner, DNA of isolation)
```

- **A (judge)**: `POST /api/browser/run {steps, provider?, owner?}` → provider executes steps, returns `{status: pass|fail|unknown, evidence:{screenshots, failedStep?}}`. Steps are a fixed JSON vocabulary (goto/waitFor/assertText/click/fill/screenshot) mapped to each provider's action API — never raw code from the caller in v1 (raw code is B's job).
- **B (lease)**: `POST /api/browser/acquire {provider?, owner?}` → `{sessionId, cdpEndpoint, provider}`; caller connects a standard CDP client. `POST /api/browser/release {sessionId}`.
- Auth: every route goes through `resolveUser`; the returned session is tagged with the owner and stored so a later call without that identity cannot touch it.

## D2. Provider registry & selection

- Registry: `{steel, ego-desktop, cdp-cloud}`, each `{available(), run(steps), acquire(), release()}`.
- Selection order when the caller does not name one: **steel (default) → cdp-cloud if configured → ego-desktop only if the request declares `needsHumanLogin`**. A request that needs human login but only headless is available MUST return `{status:"unavailable", reason:"no desktop provider for human-login"}` — never a logged-out session dressed as success.
- Each provider declares `capabilities: {humanLogin, handOff, headless, cdp, screenshots, contextReuse}`; the broker refuses to route a request whose required capability the provider lacks (D3 honesty rule).

## D3. Login-state context reuse & isolation

- `context-store` keys context ids by `(owner, provider)`. Steel: a persistent browser context id; ego: a profile id named per owner.
- First login: a headless script logs in once (test account `aloadtree`, creds from secret, never in code), persists context; subsequent sessions reuse it. Expiry → Steel provider reports `unavailable: context_expired`; the broker surfaces it, does not auto-fake.
- **Isolation is the security spine**: a child subagent on behalf of owner A may use A's context; no other owner, and no process, may read A's cookies/artifacts. Enforced at the broker (owner from `resolveUser`, not from request body) + Steel/ego per-context separation. This inherits the `browser-lane-service` precedent goal ("每 cell 独立状态") but keyed on owner, not cell.

## D4. Steel deployment

- `fd-infra-deploy/all-services/steel/values.yaml`: one Deployment + Service in its own namespace; image `ghcr.io/steel-dev/steel-browser` pinned by digest (same tag-discipline as other images); a NodePort or cluster-internal Service the broker reaches.
- **No unauthenticated exposure**: Steel's control port has no auth by default (README warns). Mitigation: only cluster-internal Service (no public route) + a broker-side shared secret header, or a sidecar auth. Must be in the deploy values.
- Capacity: one Steel pod = N concurrent sessions bounded by memory; set `maxSessions`, expose `/health` + session count; broker queues/rejects past cap (matches the "容量如实暴露" requirement).
- Anti-detection: Steel's stealth/fingerprint defaults; real-site封 is the biggest operational risk (see Risks).

## D5. tide gate wiring

- `task-flow` kind `browser-steps` (see spec delta). `server/browser-steps-probe.js` implements the `probes.acceptance` path for it: POST to the broker A endpoint, map `{pass|fail|unknown}` + screenshot evidence into a `task-flow` verdict. `unknown` never counts as pass (matches the gate's existing posture).

## Risks / Trade-offs

- **Steel is public beta** (README self-declares) → API may shift. Mitigation: pin image digest, isolate Steel specifics in `providers/steel.js` so an API change touches one file.
- **Real-site blocking**: self-hosted headless gets fingerprinted/blocked by some sites (eastmoney etc. already ban free proxies per repo Gotchas). This is the #1 reason the domain needs ego-desktop as a fallback and honest "unavailable" — a blocked site must read as `unknown`/`unavailable`, not silent `fail`.
- **Ops cost of the desktop tier**: ego nodes = real mac/win machines + login-state rotation. v1 keeps ego optional; if it becomes load-bearing, that's a separate ops change. Stated plainly, not hidden.
- **Memory**: Steel + chromium per pod is heavy; must set per-pod session caps and node headroom (align with the cluster's 86%-full disk / quota discipline; see AGENTS.md cluster notes).

## Migration

Greenfield: new broker + new Steel service + one new acceptance kind. No existing behavior changes; `browser-use`/`browser-lane-service` untouched. Rollback = unset the broker route / omit the Steel service; gate's `browser-steps` kind simply never appears.
