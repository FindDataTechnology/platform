# Proposal

## Why

After `runtime-config-hot-apply`, the **only** frequent config change that still restarts a running runtime is persona/preset selection. On the pinned `0.2.0-rc.2` it could not be made live safely: `writeSkillsPatch` scopes a single `customSkillDirs` set for the whole process, so a persona parked for the next session would inherit the **boot** persona's skills — a capability leak. That was the structural blocker.

**dsh `0.2.2-rc.5` removes it.** The new skill registry is *layered and scoped*: `SkillViewOptions.scope?: ScopeKey` reads "the viewing agent's layers", and "a scoped context (an agent preset's standing mount) registers for that scope alone … the nearest layer's entry wins" (`@deepseek-ai/dsh-skill` types). So a parked preset's standing mount can register its **own** skills for its agent scope — per-session skills, no leak. Alongside, `preset/set` park semantics are unchanged and `AgentPresetRegistry.mount` still composes.

So persona can finally go live. **But the dsh upgrade is in flight** (`follow-dsh-0-2-2`, 22/27, on-disk tree already `0.2.2-rc.5`) and is rewriting exactly the composition files this change must touch (`platform-preset-bridge.js`, `dsh-profile.js` skills composition). Building on the old composition in parallel would guarantee merge conflict. **This change is therefore sequenced after the upgrade lands and re-verifies on the new tree.**

## What Changes

- **Persona applies by parking + scoped skills, not restart, on the cell.** When the runtime composes per-session skills (0.2.2 scoped registry), `switchPresetToInner` parks the preset for the next blank session (`preset/set`, unchanged contract) and composes each persona's skills as a **scoped layer** keyed to that preset's standing mount — replacing the process-level single-face `writeSkillsPatch` + restart. Restart remains the fallback on a runtime without scoped skills.
- **Cell declares `persona-parkable`** in the shared config-apply ladder (`runtime-config-hot-apply`), flipping the `preset` dimension from `restart:preset` to `live:preset/set-park` on 0.2.2.
- **Re-verify the deferred live surfaces on 0.2.2**: the MCP set-change hot-swap (`dshUpdateMcp`/cordis watch) and the `plugins/set_enabled` bundle `applied` semantics must be re-checked on the new matrix — `follow-dsh-0-2-2` records that "MCP dynamic add/remove & patch HMR" changed and requires the probe re-run.

**Non-goals (explicit, to avoid being read as omissions):**

- **Not flipping `turn-dispatch` concurrency.** `follow-dsh-0-2-2` measured that contract ⑨b ("cross-session turn-close interleaving") now PASSES on 0.2.2 — the 0.2.0 process-level turn-close serialization is upstream-solved. That unlocks a different change (per-session background turns / higher pod density); it is out of scope here and needs its own evidence chain.
- **Not re-deciding the MCP half.** That belongs to `runtime-config-hot-apply`'s deferred task 0; this change only carries the re-verification as a gate.
- **No new dependencies; no WS/event vocabulary change; no tenant-boundary change.**

## Capabilities

### New Capabilities

（none）

### Modified Capabilities

- `agent-preset-selection`: the requirement "Selecting a preset applies to the next session only" currently mandates applying a pick via the bridge restart path. It changes to apply via the live `preset/set` park with **per-session scoped skills** when the runtime composes them, with restart only as fallback.

## Impact

- **Sequencing / dependencies:** **blocked by `follow-dsh-0-2-2`** (the composition-layer rewrite and the `0.2.2-rc.5` pin). **Builds on `runtime-config-hot-apply`** (the shared ladder + `persona-parkable` token, currently in flight, not yet archived). Task 0 re-verifies on the landed 0.2.2 tree.
- **Code:** `server/agent-session.js` (`switchPresetToInner` — park vs restart through the ladder), `dsh-profile.js` (skills composition: per-preset scoped layers instead of one `customSkillDirs`), `dsh-profile-template/platform-preset-bridge.js` (preset standing mount registers its skills into the agent scope), `lib/config-apply.js` (`capabilitiesFor` reports `persona-parkable` on 0.2.2).
- **Specs:** `agent-preset-selection` requirement rewrite (with its scenarios).
- **Verification gate:** re-run the MCP hot-swap probe and the skills-scope probe on the frozen `0.2.2-rc.5` tree before flipping `persona-parkable`.
