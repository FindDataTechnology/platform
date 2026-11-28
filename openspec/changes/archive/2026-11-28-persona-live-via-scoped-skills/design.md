# Design

## Context

See proposal — Why. Constraints that shape the approach:

- **0.2.2 scoped skills.** `@deepseek-ai/dsh-skill` reads skills per `ScopeKey`; "a scoped context (an agent preset's standing mount) registers for that scope alone … the nearest layer wins". `dsh-scope` provides `bindScopeParent`/`rebind` and calls the blank-session recompose "the blank-session recompose contract".
- **`preset/set` park unchanged** on 0.2.2 (`AgentPresetRegistry.mount` still composes; `select`/`recompose`/`serviceFor` also exist).
- **The composition layer is being rewritten now.** `follow-dsh-0-2-2` (22/27, on-disk `0.2.2-rc.5`) is rewriting `platform-preset-bridge.js`, `dsh-profile.js` composition and the persona `{{cwd}}` interpolation. This change touches the same files.
- **⑨b now PASSES on 0.2.2** — process-level turn-close serialization is upstream-solved. Relevant context; explicitly not acted on here.

### Readiness evidence (2026-11-28, after the upgrade landed)

- The upgrade is **committed to main** (`f798f0a7d feat(dsh): follow upstream to 0.2.2-rc.5`, HEAD pins `0.2.2-rc.5`) — the code blocker is cleared; working tree has no uncommitted composition edits.
- **Local `dsh-contracts --tree .` → 18/18 PASS** on this Mac against the on-disk 0.2.2 tree, including ⑩ (two presets mounted in one process, no cross-pollution) and ⑯ (two co-hosted members, parked persona+model isolated). Per-session preset mounting is empirically proven, not just typed.
- **Skills today are baseline-only, global**: the run logs `wrote skills patch (full; customSkillDirs: <repo>/skills, <repo>/custom-skills)` — one process-level face, no per-persona scoped row. This confirms the refactor target: move per-persona roots out of the global `customSkillDirs` into each preset's scoped `skill-filesystem` row.
- **Still open (the real gate, task 0.1):** a skills-isolation probe proving a preset's `skill-filesystem` row lands in that preset's scope and a session sees only its own skills. Contract ⑩ already scans `ctx.dummyLlm.requests` for injected skill descriptions, so the probe clones that pattern (distinct MARK skills per preset). **Task 1 must not land until this probe is green — moving global skills to baseline-only is a live change for every user, not a ships-dark one.**

## Goals / Non-Goals

**Goals:** persona selection stops restarting on 0.2.2 (park + per-session skills); no cross-persona skill leak.

**Non-Goals:** flipping `turn-dispatch` (⑨b) — separate change; re-deciding the MCP half — `runtime-config-hot-apply`'s deferred gate; new deps; vocabulary/tenant changes.

## Decisions

### D1 — Deliver persona skills as scope-local layers, not one process-level face

Replace the single `writeSkillsPatch({agentPreset})` `customSkillDirs` face with a per-preset
**scoped skill layer** registered by the preset's standing mount (0.2.2). A session created under
a parked preset resolves the skill layers along its scope chain and sees only that persona's
skills.

**Alternative rejected:** compose the union of all personas' skill roots + per-session
`restrict` to hide the rest. It looks like `byPreset` for tools, but skills are catalog entries,
not gated tools — a union exposes every persona's skill bodies to enumeration. Rejected on the
same leak reasoning as `runtime-config-hot-apply` D3.

### D2 — Gate on a verified `persona-parkable` capability, not on `preset/set` alone

`capabilitiesFor` reports `persona-parkable` only when the runtime composes per-session skills —
established by task 0 on the frozen 0.2.2 tree, not inferred from a type. `preset/set` being
declared is necessary but not sufficient (it was declared on 0.2.0, where park still leaked).

### D3 — Sequence strictly after `follow-dsh-0-2-2`; build on the landed composition

This change edits the composition files the upgrade is rewriting. Landing it in parallel is a
guaranteed conflict and risks building on `{{cwd}}`/mount semantics that are changing. It is
blocked-by `follow-dsh-0-2-2` and builds on the shared ladder from `runtime-config-hot-apply`
(both need to be landed/archived first).

### D4 — Re-verify the deferred live surfaces on 0.2.2 before flipping

Because `follow-dsh-0-2-2` records that "MCP dynamic add/remove & patch HMR" changed, task 0
re-runs on the frozen tree: (a) does an MCP server-set change still hot-swap
(`dshUpdateMcp`/cordis watch)? (b) does a preset's standing mount actually register its skills
into the agent scope as the types suggest? Each either confirms or forces a recorded negative —
no flip on a guess.

**Verdict (2026-11-28): (b) CONFIRMED at runtime — contract ⑲ PASS, 19/19 locally.** A preset's
scoped `skill-filesystem` row (`composePresetRows(..., { skillDirs })`) registers its skill into
that preset's scope: the ALT session's wire carried `CONTRACTS-ALT-SKILL-MARKER`, the standard
session did not. (a) MCP hot-swap is carried on `runtime-config-hot-apply`'s gate. So the
mechanism is proven and task 1 may proceed; the flip of `persona-parkable` still waits for the
same probe to be green on the deployed 0.2.2 image.

### D5 — The MCP tool face is the OTHER half; parking needs both

Parking a persona is leak-free only if BOTH its skill face AND its **MCP tool face**
are per-session. Skills are now solved (contract ⑲: a preset's scoped `skill-filesystem`
row isolates its skills). The tool face is only half-solved: `byPreset` in the tool-filter
covers **pack personas** (dsh-profile `packPersonaToolFaces`), but **not custom presets**.
So parking a custom preset today would expose the boot persona's MCP tools.

**Therefore this change enables only the skill half this version, shipped DARK:** a flag
(`PERSONA_SCOPED_SKILLS`, default off) makes `writeSkillsPatch` baseline-only and gives each
preset its scoped skill row; persona selection still **restarts** (decision stays
`restart:preset`). Flag off is byte-identical to today. The user-visible win — no restart —
requires the tool face per-session too: pack personas via `byPreset` (exists), custom presets
via per-agent tool `restrict` at creation (contract ⑪ proves per-agent restrict works). That
is a follow-up slice; `persona-parkable` flips only when both faces hold.

### D6 — Framework-native fast switch: use dsh 0.2.2 `select`/`recompose` (supersedes park)

Investigation finding (2026-11-28, read `dsh-agent-preset-registry` 0.2.2 source): the framework
already provides a live, no-restart persona switch, and the platform is not using it.

- `select(agent, id)` refuses a non-blank session (`agent-preset/locked: This session has
  already started`) and otherwise calls `recompose(agent.ctx, id)` → `mount(ctx, id)`, re-mounting
  the preset's composition into the SAME agent in place; it then `emit("tools/change")` and logs
  `agent-preset/selected` so resume/fork reconstruct. **No process restart, no session swap, no
  park-to-next-session.**
- The platform bridge only exposes `preset/set` (park: `#pendingPresets` consumed at the next
  session's creation, then `mount` + `applyMcpToolRestrict`). That is the 0.2.0 shape; 0.2.2's
  `select`/`recompose` are new and unadopted (`candidate-measurement.md`: "AgentPresetRegistry 仍
  以 mount 为准，另有 select/recompose 可用").

**Revised approach (much simpler than park):**
1. Each preset's composition carries its own scoped skill row (D1, done) — so a remount swaps
   skills too.
2. Bridge adds `preset/select {sessionId, presetId}` → `agentPresets.select(agent, id)` then
   `applyMcpToolRestrict(agentCtx, id)` (re-narrow tools to the new preset) — the tool face the
   framework's `emit("tools/change")` signals.
3. `switchPresetToInner` on a blank session calls `preset/select` (no restart); a non-blank
   session gets `agent-preset/locked` (consistent with the picker being welcome-state only).

**Open verification (probe ⑳ before flipping):** confirm on the 0.2.2 tree that `select` on a
blank session swaps persona+skills+tools live (same agent, no restart) and that a non-blank
session is refused. Tool-face re-application after `recompose` depends on the bridge re-running
`applyMcpToolRestrict`; the probe asserts the narrowed roster follows the new preset.

**Verdict (2026-11-28): (b) CONFIRMED — contract ⑳ PASS, 20/20 locally.** `select` on a blank
session swapped persona AND scoped skills in place (no restart, same agent); a non-blank session
was refused with `agent-preset/locked`. The scoped skill row in the preset composition is what
makes skills swap on the same remount. Remaining to implement: bridge `preset/select`
(select + `applyMcpToolRestrict`) and `switchPresetToInner` calling it on a blank session.

## Risks / Trade-offs

- **[Upgrade not landed / composition still moving]** → Design stays a proposal; task 0 re-reads
  the landed tree. Do not implement against the old composition.
- **[Scoped mount doesn't deliver skills as typed]** → task 0 negative stops the flip; persona
  stays `restart:preset` (named), nothing leaks. The change records the negative.
- **[Recompose/replay across a parked persona]** → the blank-session recompose contract
  (`dsh-scope` `rebind`) must hold; task 0 covers a parked→created→reloaded session, not just a
  fresh one.

## Migration Plan

1. Wait for `follow-dsh-0-2-2` to land (pin `0.2.2-rc.5`, composition green).
2. Task 0: verify scoped skills mount + MCP hot-swap on the frozen tree; record.
3. Land D1 (scoped skill composition), then flip `persona-parkable` on 0.2.2.
4. Rollback: unset `persona-parkable` (ladder returns `restart:preset`) — the restart path is
   unchanged, no data migration.

## Open Questions

- Exact registration seam for a preset's skills into its scope (mount hook vs a separate scoped
  registration) — settled by task 0; does not change the approach or the spec.
