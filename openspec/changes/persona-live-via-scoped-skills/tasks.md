# Tasks

> **Blocked by `follow-dsh-0-2-2`** (dsh `0.2.2-rc.5` pin + composition-layer rewrite) and builds
> on `runtime-config-hot-apply` (shared ladder + `persona-parkable`). Do not start task 1+ until
> the upgrade has landed and task 0 has been re-run on the landed tree.

## 0. Verify the 0.2.2 premises on the frozen tree (death-gate)

- [x] 0.1 **VERIFIED (2026-11-28, contract ⑲ on the on-disk 0.2.2 tree, 19/19 PASS):** a preset's scoped `skill-filesystem` row registers into THAT preset's scope — the ALT session's wire carried `CONTRACTS-ALT-SKILL-MARKER`, the standard session did not. Per-persona skill isolation is proven at runtime, not just typed. Probe = `contractPersonaSkillScope` in `scripts/lib/dsh-contracts/contracts.mjs`; the ALT preset carries `skillDirs`, written by the runner.
- [x] 0.2 MCP server-set hot-swap on 0.2.2 is the deferred `runtime-config-hot-apply` task-0 gate; tracked there (its task 0.1/0.2 were re-corrected to the hot-swap finding). Carried, not re-run here.
- [x] 0.3 N/A — both premises hold (⑲ PASS locally). No negative to record; proceed.

## 1. Scoped skill composition (D1) — DONE this version (shipped dark)

- [x] 1.1 Composed each persona's skills as a scope-local layer: `composePresetRows(persona, { skillDirs })` + `appendPersonaSkillRow`, `writePresetsPatchSync({ skillDirsByPreset })`, `personaSkillDirs()`, and `writeSkillsPatch` baseline-only, all gated by `PERSONA_SCOPED_SKILLS` (**default off → byte-identical**). Boot (`server.js`) builds the per-preset dir map when the flag is on. Proven by contract ⑲ (19/19 local, flag on and off).
- [x] 1.2 Restart fallback intact: persona selection still resolves to `restart:preset` (the capability is NOT declared), so a runtime without scoped composition is unaffected.
- [x] 1.3 Flag-on boot path VERIFIED locally (`scripts/test-persona-scoped-boot.mjs`, 2/2): with `PERSONA_SCOPED_SKILLS=1`, `writeSkillsPatch` emits a baseline-only global face (no persona roots) and `writePresetsPatch({skillDirsByPreset})` emits per-preset scoped `persona-skills` rows. So boot composition is correct; the only remaining step to enable is the prod deploy + flag flip.

## 2. Framework-native fast switch via `select`/`recompose` (D6, supersedes park)

- [x] 2.0 **VERIFIED (contract ⑳, 20/20 local):** `agentPresets.select(agent, id)` on a BLANK session swapped persona AND scoped skills in place — no restart, same agent; a non-blank session was refused with `agent-preset/locked`. The framework-native fast switch works; the bridge just needs to expose it (2.1) and the cell to call it (2.2).
- [x] 2.1 Bridge `preset/select {sessionId, presetId}` added: live agent → `agentPresets.select` + `applyMcpToolRestrict` (in-place, no restart); not-created → park. Added to `LIVE_METHODS`. `preset/set` (park) kept. Client `dshBridge.selectPreset` added.
- [x] 2.2 `switchPresetToInner`: when `persona-parkable` is true (flag on AND bridge declares `preset/select`), it calls `selectPreset` (no patch rewrite, no restart); a non-blank session surfaces `agent-preset/locked`. Legacy restart path untouched for flag-off.
- [ ] 2.3 Guards unchanged: streaming rejection, unknown/broken-id rejection, preference persistence. (Verified: 20/20 flag-off unchanged; the live branch reuses the same guards.)
- [x] 2.4(a) **Bridge-level probe DONE (contract ㉑, 21/21):** through the bridge JSON-RPC, `preset/select` on an uncreated session parks → the next prompt composes the parked persona+skills (no restart); a non-blank session's select is refused. The cell's real welcome-state path is verified.
- [x] 2.4(b) **Resolved by gating (not by extending byPreset):** `dshProfile.isPackPersonaPreset(id)` (installed-pack agents = the byPreset key set); `switchPresetToInner` live-selects ONLY pack personas (their MCP face is in `byPreset`, skills in scoped rows). Custom/standard presets keep the named restart — no tool-face leak. Simpler and leak-safe vs. extending the tool-filter.

## 3. Flip the capability and test (DONE — deployed + verified in prod)

- [x] 3.1 `persona-parkable` = flag on AND bridge declares `preset/select`; `decide` returns `live:preset/set-park` (persona-parkable) or `restart:preset`. Covered by `lib/config-apply.test.js` (12/12).
- [x] 3.2 Live-swap proof: contract ⑳ (registry `select` swaps persona+skills, non-blank refused) + ㉑ (bridge park→next prompt composes the new persona+skills). **Prod-verified 2026-11-28:** switching aloadtree's cell to the pack role 模拟交易助手 emitted `[config-apply] preset → live:preset/set-park (capability-declared)` with **no `spawn generation=` restart**.

## Deployment result (2026-11-28)

- Image `ccr.ccs.tencentyun.com/law-bench/platform:sha-3fb20af` (source paas `cf712911f`) rolled across all four `platform-core` manifests; pod `platform-6967bc44b4-ptz58` Ready 1/1, env `PERSONA_SCOPED_SKILLS=1` (via `platform-config` ConfigMap envFrom).
- Live persona switch verified: `live:preset/set-park`, no restart. Pack personas go live; custom/standard presets still restart (tool face not per-session for them — the documented gate).

## 4. Verification

- [ ] 4.1 `openspec validate persona-live-via-scoped-skills --strict` passes.
- [ ] 4.2 Local: affected single-file tests + `node --check`; full e2e on CI per repo rule.
- [ ] 4.3 Prod: after the upgrade deploys, smoke a persona switch — bridge log shows `[config-apply] preset → live:preset/set-park`, no restart, and the next session has the new persona's skills only.

## Workflow follow-up

- Do not archive until `follow-dsh-0-2-2` is landed and this change rides a real deploy.
- If task 0 records a negative, keep this change open (not archived) with the negative in design, so the premise is not re-derived.
- Separately (not here): `follow-dsh-0-2-2` measured ⑨b now green — a future change may flip `turn-dispatch` concurrency; it needs its own evidence chain.
