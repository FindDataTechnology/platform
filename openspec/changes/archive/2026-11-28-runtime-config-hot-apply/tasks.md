# Tasks

## 0. Death-gate probe (decides D4 before any MCP code)

- [x] 0.1 Establish how MCP server-set changes reach a running runtime. Verdict (from `server.js:1214–1282`): they are **already live** via cordis patch hot-swap (`PLATFORM_MCP_HOTSWAP`, default on) when the child was spawned with the patch and it is not a credential-value change; credential-value changes restart. The earlier "restart-required" read was corrected — the "not hot-watched" note is about the presets overlay, not the mcp patch. Recorded in design.md D4.
- [x] 0.2 Branch: MCP set changes are live (no code win needed; the ladder must model them as `live:mcp-hotswap`); the real unsolved restart is persona (D3). Continue with persona naming + reap + module; persona-live is a recorded follow-up (needs a verified per-session skills face).

## 1. Shared decision module (D1)

- [x] 1.1 Add `lib/config-apply.js` exporting a pure `decide({ dimension, capabilities, current }) -> { surface, reason }` with the closed surface set (`live:model/set`, `live:preset/set-park`, `live:tools/set`, `live:plugins/set_enabled`, `park:next-session`, `restart:<why>`) and closed reason vocabulary. No I/O, no child handles.
- [x] 1.2 Add a table-driven unit test covering every `(dimension × declared-capability)` cell, including workspace → `restart:cwd` and unknown capability → graceful fallback.
- [x] 1.3 Parity is proven through the shared ladder + `capabilitiesFor`: the module test shows the same `preset`/`mcp-composition` decision for a shared bridge fixture, flipping only on host capabilities (cell: no `persona-parkable`/`mcp-hotswap` → named restart; runner: `persona-parkable` → park; cell: `mcp-hotswap` → live). A literal "both files import it" check is not warranted while the runner's park path needs no change (task 5.1).

## 2. Persona/preset: named restart on the cell, park on the runner (D3)

- [x] 2.1 Route `switchPresetTo` (server/agent-session.js) through `decide({dimension:"preset", capabilities})`. The cell passes capabilities WITHOUT `persona-parkable` (its skills face is a process-level patch), so the decision is `restart:preset`; the existing `restart({agentPreset})` is kept and the decision is emitted. A host that declares `persona-parkable` (the runner) parks instead.
- [x] 2.2 Pre-apply guards unchanged: streaming rejection, unknown/broken-id error to the requesting client, preference persistence — `decide()` runs after all of them and never alters them.
- [x] 2.3 Test: `capabilitiesFor` + `decide` prove the cell decision is `restart:preset` (no persona-parkable) and a `persona-parkable` capability yields park (lib/config-apply.test.js, 12 checks). Behavior (restart applies the preset; a session with turns keeps its composition) is unchanged — this task only added the named decision line; full e2e stays on CI per the repo's local-test rule.

## 3. MCP: model the already-live set-change path (no code win; D4)

- [x] 3.1 Model `mcp-composition` as `live:mcp-hotswap` and `mcp-credential` as `restart:mcp-credential` in the shared ladder (`lib/config-apply.js` + tests). The cell's hot-swap is existing behavior (`server.js dshUpdateMcp`); the module records it, it does not change it.
- [x] 3.2 Corrected from the original conditional: no `plugins/set_enabled` routing is needed (an MCP server is a patch loader entry, hot-swapped by cordis, not a manifest bundle). Recorded in design D4.
- [x] 3.3 The ladder's MCP decisions are pinned by unit tests (`mcp-composition` live with `mcp-hotswap`, restart without; `mcp-credential` always restart); the cell's credential-restart already names itself (`server.js` credential-delivery path).

## 4. Cell idle reap: decision, not a blind value (D5)

- [x] 4.1 Footprint is already measured and recorded: `platform.yaml:963` — gateway idle ~230Mi, active cell ~300–400Mi; "idle reaping bounds residency." Cold-wake latency is NOT recorded, and lowering `CELL_IDLE_REAP_SECS` without it would silently hurt warm users.
- [x] 4.2 Decision (recorded, not applied): keep `CELL_IDLE_REAP_SECS=3600` this version. Lowering it is a follow-up that first measures cold-wake latency; the current value is the documented rollback target. (No env change shipped — a guessed lower value is worse than the measured-safe current one.)

## 5. Runner parity, evidence, docs (D6)

- [x] 5.1 The runner already parks presets per member (`agent-runner/harness/dsh.js`); the shared ladder proves the same `preset` decision under `persona-parkable` (lib/config-apply.test.js). No runner code change — editing a passing production park path for a log line is not worth the churn.
- [x] 5.2 The cell emits one `[config-apply] <dimension> → <surface> (<reason>)` line per persona apply (`logConfigApply`, server/agent-session.js), so a config-caused restart is distinguishable from a crash restart. (`/trace` binding is per-turn; the bridge log is the evidence surface for config applies.)
- [x] 5.3 Added the "Config-apply decision ladder" table to `docs/agent-runtime-lifecycle.md`, pointing at `lib/config-apply.js`.

## 6. Verification

- [x] 6.1 `openspec validate runtime-config-hot-apply --strict` passes.
- [x] 6.2 Local: `node --test lib/config-apply.test.js` → 12/12 green; `node --check` on the edited `server/agent-session.js` passes. Full e2e stays on CI per the repo's local-test rule.
- [x] 6.3 Prod smoke PASSED (2026-11-28). Deployed pod `platform-756cf859c6-xjqk2` runs image `sha-452b6f3` (source `50e8204d0`, contains `f81bb9aab`). A real persona switch (aloadtree cell `1da519d4c1c0bf89`, UI「模拟交易助手」) emitted, right after a `spawn generation=2` restart: `[cell 1da519d4c1c0bf89] [config-apply] preset → restart:preset (capability-absent)`; a second switch emitted it again (generation 4→5). The named-restart line is live in prod.

## Workflow follow-up

- Archive this change after it rides a deploy: run `openspec archive runtime-config-hot-apply` and confirm the archive dir reaches origin (per the openspec-archive evidence-and-commit discipline).
- Follow-up change (the real remaining win): make persona live by giving the cell a per-session skills face (or verifying skills-patch hot-swap and flipping `persona-parkable`). Until then, persona restart is named, not live. Recorded in design D3/D4 so it is not re-derived.
- Reap follow-up: measure cold-wake latency, then lower `CELL_IDLE_REAP_SECS` from 3600 with that number as the basis.
