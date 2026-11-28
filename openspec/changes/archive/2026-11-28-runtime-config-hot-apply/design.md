# Design

## Context

See proposal.md — Why. The current state that shapes the approach:

- **Two hosts, two restart implementations.** The cell's `dsh-bridge.js` decides live-vs-restart inline (`hasLiveMethod("model/set")` gate in `server/agent-session.js`); the runner's `agent-runner/harness/dsh.js` parks presets per session in its pod path. The same "which surface applies this" question is answered twice.
- **The live contracts already exist.** `dsh-runtime-bridge` specs `preset/set` parking + `platform/capabilities` reporting it; `live-runtime-control` specs `model/set`, `session/cancel`, `tools/set` + capability handshake; `dsh-plugin-supply` specs `plugins/set_enabled` (bundle-layer, HMR `applied` vs `restart-required`). This change does not invent surfaces — it routes through them.
- **The restart tax is real and bounded.** `docs/agent-runtime-lifecycle.md` documents the defer/busy/retry machinery that exists only because config changes restart. Cutting restart frequency shrinks the surface that machinery must defend.
- **One hard ceiling stays.** dsh turn-close serializes at the PROCESS level (measured, upstream, 3 generations). This change does not touch it; it is why high-throughput agents still want solo and why restart cost matters.

## Goals / Non-Goals

**Goals**
- One decision function, shared in semantics by cell and runner, that maps `(config dimension, runtime capabilities)` to a surface + reason.
- Persona and (conditionally) MCP shape-change stop restarting where the runtime declares a live surface.
- Every config-caused restart is observable and named.

**Non-Goals** (design-level boundaries, complementing the proposal's non-goals)
- Not merging the hosts' *policy* state — only the protocol client + decision. Busy detection, turn claims, deferred delivery stay per-host.
- Not adding a non-disruptive cwd switch; the runtime has no per-session cwd.
- Not changing the WS/event vocabulary — `current_preset`, `model_changed`, `tool_*` keep their shapes.

## Decisions

### D1 — Extract a `config-apply` module: decision + evidence, not policy state

A new module (mirroring the existing `lib/*` pure-policy + thin-adapter split, e.g. `lib/catalog-restart-retry.js`) exports:

```
decide({ dimension, capabilities, current }) -> { surface, reason }
```
with a closed `surface` set (`live:model/set`, `live:preset/set-park`, `live:tools/set`,
`live:plugins/set_enabled`, `park:next-session`, `restart:<why>`) and a closed `reason` vocabulary.
It is pure and unit-tested (table-driven: every `(dimension × capability)` cell asserts a surface).
Both hosts import it; each host keeps its own executor that performs the chosen surface.

**Alternative rejected:** a shared base class / merged adapter. It would drag the cell's
busy-five-source and the runner's pod-membership into one type — exactly the merge the
proposal forbids. A pure decision function shares the *answer* without sharing *state*.

### D2 — Capability probe is the gate, and it is the same probe both hosts already make

Both hosts already probe the child (`hasLiveMethod`, `platform/capabilities`, adapter
`capabilities()`). The module takes the capability set as input; it does not probe itself.
This keeps the probe (I/O) at the host edge and the decision (pure) testable.

### D3 — Persona: park only where the FULL face is per-session composable

The naive plan ("if `preset/set` is declared, park") is wrong and would ship a capability
leak. Measured while implementing:
- **MCP tool face** IS per-session: `dsh-profile.js:1829` writes a `byPreset` section consumed by
  `applyMcpToolRestrict(agentCtx, presetId)` at session creation — a parked pack persona holds
  its own MCP face.
- **Skills face is NOT per-session in the cell**: `writeSkillsPatch({agentPreset})` scopes
  `customSkillDirs` to ONE persona and is read at spawn (`dsh-profile.js:2434`). dsh exposes no
  per-session skill set. So a persona parked in the cell would inherit the **boot** persona's
  skills — exposing skills the target persona never declared.

Therefore parking is gated on a capability token `persona-parkable` (not merely `preset/set`):
"the runtime can compose the target persona's complete face — tool face AND skill face — at
session creation." The **cell does not declare it** (shared process-level skills patch); the
**runner does** (each pod member has its own materialized home with its own skills root). The
shared `decide()` then returns park for the runner and `restart:preset` (named) for the cell —
the same ladder over different capability input (spec R5).

**Consequence for this version:** the cell's persona switch still restarts, but as a **named**
`restart:preset` (D6), never silent. Flipping the cell to park is a follow-up change that adds a
per-session skills face (`persona-parkable`), recorded as an explicit non-goal below rather than
half-shipped.

**Alternative rejected:** park on `preset/set` alone. It reads clean but leaks skills across
personas — exactly the kind of "looks like it works" defect the constraint
`criterion-must-fire-on-real-data` forbids shipping on a green test.

### D4 — MCP: server-set changes are already live (hot-swap); credential-value changes restart

The plan assumed MCP server add/remove needed a probe to learn whether it could be live. Reading
the actual delivery path (`server.js:1214–1282`) settles it — and corrects an earlier misread:

**Verdict: MCP server-SET changes are already LIVE via cordis patch hot-swap.** The "deliberately
NOT hot-watched" note (`dsh-profile.js:3276`) is about the **presets** overlay, not the mcp patch.
Evidence:
1. `dshUpdateMcp` (server.js) rewrites `mcp.patch.yml`; when `PLATFORM_MCP_HOTSWAP !== "0"` (default
   on), the child was spawned with that patch, and this is not a credential-value change, cordis'
   Chokidar watcher hot-swaps `dsh-mcp-client` — no restart (`server.js:1275–1282`).
2. A **credential VALUE** change is the exception — "HMR does not deliver header-value changes" —
   so it restarts (deferred to the turn boundary).
3. When hot-swap is unavailable (`PLATFORM_MCP_HOTSWAP=0`, or the child was not spawned with the
   patch), a set change falls through to restart.

**Consequence:** the mcp-composition dimension is `live:mcp-hotswap` in the ladder (not restart);
`mcp-credential` is the restart-only exception. This is **existing, shipped behavior** — the change
formalizes it in the shared ladder rather than changing it. The MCP half is therefore NOT a code win
this version; it is correctness in the decision record (and the reason a "restart-required" verdict
must never be shipped on a misread of an unrelated comment).

**What remains the real, unsolved restart:** persona (D3) — no per-session skills face on the cell,
and the presets overlay is not hot-watched. Skills-patch hot-swap is **unverified** (it is in the
spawn `--patch` list, but whether `skill-filesystem` re-reads on the watcher is unproven), so
`skills` is conservatively `restart:skills`. Making persona fully live is the follow-up change.

### D5 — Cell idle reap: measured, reversible config

`CELL_IDLE_REAP_SECS` is an operator knob (`cell-lifecycle` on_demand already owns the
semantics). The design does not add a mechanism. The task measures a representative idle
cell's resident footprint and wake latency, then sets the value; the value is a one-line
`platform.yaml` change with a documented rollback (raise it back). No code path changes.

### D6 — Evidence surface: one reason line per applied change

Reuse the bridge log + `/trace`. A config change emits one line naming `dimension`, chosen
`surface`, and `reason`; a restart caused by config emits the same line with `surface=restart`.
This is the same posture as `docs/agent-runtime-lifecycle.md`'s "delivery is judged by the
child" — here, "apply is judged by the named surface."

## Risks / Trade-offs

- **[Parked persona surprises the user]** A picker choice that "takes effect next session" can
  read as "nothing happened." → Mitigation: broadcast `current_preset` immediately and show the
  same pending-config block model switch uses (already in `agent-preset-selection` scenarios).
- **[Probe says restart-required]** The MCP half yields nothing. → Mitigation: D4 records the
  negative and the change still ships persona + decision + observability; no rework trap.
- **[Two hosts drift again]** The shared decision function is imported by both, but executors
  differ. → Mitigation: table-driven unit test on the pure function + a contract test asserting
  both hosts produce the same `(surface, reason)` for a shared capability fixture.
- **[Reap too aggressive]** Lower reap value kills cells users expect warm. → Mitigation: set
  from measurement, keep rollback to prior value, and the on_demand wake path is unchanged.

## Migration Plan

1. Task 0: run the MCP HMR probe → decide D4's branch (record result in this design).
2. Land D1 (pure module + tests) and D5 (config) independently — both revertible alone.
3. Land D3 (persona park) behind the existing capability probe; fallback path is today's code.
4. Land D4 only if the probe permits; otherwise record negative.
5. Rollback: each is a separate commit; D3/D4 fall back to restart when capabilities are absent,
   so reverting the lane restores restart behavior without a data migration.

## Open Questions

- Field richness of `platform/capabilities` for `plugins/set_enabled` on the pinned matrix —
  answered by task 0, does not change D1/D3/D5.
- Whether `/trace` or the bridge log is the better long-term home for the reason line — either
  is acceptable; pick at implementation, the spec only requires *an* observable surface.
