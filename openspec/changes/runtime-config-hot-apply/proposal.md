# Proposal

## Why

Running agents live on a per-process dsh child, and today **applying a config change frequently kills that child**. The child bakes model/preset/mcp into `initialize`, so persona switch, MCP add/remove, and workspace change all go through `dsh-bridge.restart()` — a fresh spawn (measured 1.2–6.0 s, budgeted 45 s) that drops in-memory session state and drags behind it a whole defensive machinery (`defer → busy 判定五源 → retry 120 looks → turn claim`) whose only job is to make restarts safe. The user-visible result is the recurring "I installed it but it isn't there / it jitters" complaint.

Crucially, the live contracts **already exist upstream and in our own runner**: the platform bridge serves `preset/set` (park-to-next-session), `model/set`, `tools/set`, and `plugins/set_enabled`; the runner's `harness/dsh.js` already parks presets per session. The gap is not missing capability — it is that **(a) the cell path does not use these surfaces** (model switch is live, but persona/MCP still restart, and `agent-preset-selection` *mandates* the restart), and **(b) there is no single, observable decision layer**, so the choice "live vs restart" is re-derived separately in `dsh-bridge.js` and `harness/dsh.js`. Doing the same thing twice is a defect we are already paying for.

## What Changes

- **Introduce one config-apply decision surface** shared in semantics by the cell bridge and the runner harness. For every config mutation it resolves to either a **live surface** (when the running child declares it) or a **restart**, records **which** it chose and **why**, and exposes that reason on the observability surface. A silent restart becomes a defect the change forbids.
- **Persona/preset switch stops restarting.** When the child declares `preset/set`, the cell applies a pick by **parking it for the next blank session** (the contract `dsh-runtime-bridge` already defines), instead of spawning a fresh child. Restart remains only the fallback against an older child that lacks the method. This flips the `agent-preset-selection` requirement that today mandates a restart.
- **MCP add/remove/enable prefers a live surface.** Enable/disable of an already-composed server continues through the session gate; a **shape-changing** add/remove tries a declared live reload surface (`plugins/set_enabled` bundle-layer reload) first and falls back to restart only when the child reports none. **This half is gated on a live probe** (task 0): if the pinned dsh matrix answers only `restart-required` for a new server, this half is dropped and recorded, not silently shipped.
- **Cell idle reaping tuned by measurement, not guess.** Lower `CELL_IDLE_REAP_SECS` to a value derived from the measured idle cell footprint (a config + evidence change, not a new mechanism — `cell-lifecycle` on_demand already owns the semantics).

**Non-goals (deliberately out of this version, recorded so they are not mistaken for omissions):**

- **Breaking the 32-port ceiling via single-listener path routing.** This is a deployment-topology change gated on real agent count; today multi-agent packs are ≈0 and `AGENT_RUNNER_POD_MODE` is inert. Revisit when a runner actually approaches port span, as its own change.
- **Merging the cell's and runner's *policy* state** (busy sources, turn claim, deferred delivery). Only the **protocol client + apply decision** is shared; the strategies differ by design and stay separate.
- **A non-disruptive cwd/workspace switch.** dsh exposes no per-session cwd; that restart is structurally required and stays.

## Capabilities

### New Capabilities

- `runtime-config-apply`: the single, observable policy by which a config mutation (model, persona/preset, MCP enable/shape-change, skill, workspace) reaches a live runtime — preferring a declared live surface, parking creation-time-only changes to the next session, and restarting only when no surface can carry the change, always naming the surface or the restart reason. Owns the "cell and runner apply config the same way" contract.

### Modified Capabilities

- `agent-preset-selection`: the requirement "Selecting a preset applies to the next session only" currently mandates applying a pick via the bridge restart path. It changes to apply via the live `preset/set` park when the child declares it, with restart only as fallback.

## Impact

- **Code:** `dsh-bridge.js` (surface-declaration probe + apply routing), `server/agent-session.js` (`switchPresetTo`, MCP mutation path), `server.js` (extensions `/api/extensions/mcp*` delivery), `agent-runner/harness/dsh.js` + `agent-runner/harness/adapter.js` (shared apply decision + capability report), and the extracted shared module beside them.
- **Specs:** new `runtime-config-apply`; `agent-preset-selection` requirement rewrite (with its scenarios).
- **Observability:** `/trace` and the bridge log must name the surface used or the restart reason; `docs/agent-runtime-lifecycle.md` gains the decision table.
- **Deploy:** `CELL_IDLE_REAP_SECS` value in `fd-infra-deploy/all-services/prod/platform.yaml`, set from a measured idle footprint.
- **No** new dependency; **no** change to the WS/event vocabulary; **no** tenant-boundary change.
