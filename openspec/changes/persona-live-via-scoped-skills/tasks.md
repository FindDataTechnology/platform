# Tasks

> **Blocked by `follow-dsh-0-2-2`** (dsh `0.2.2-rc.5` pin + composition-layer rewrite) and builds
> on `runtime-config-hot-apply` (shared ladder + `persona-parkable`). Do not start task 1+ until
> the upgrade has landed and task 0 has been re-run on the landed tree.

## 0. Verify the 0.2.2 premises on the frozen tree (death-gate)

- [ ] 0.1 On the frozen `0.2.2-rc.5` tree, verify a preset's **standing mount registers the persona's skills into that agent's scope** (a parked preset's session sees only its own skills; a second persona's session does not see them). **Status: mechanism source-confirmed + per-session preset mount proven locally (contracts ⑩/⑯, 18/18) — but the skills-specific isolation probe is still TODO.** Build it by cloning contract ⑩ (distinct MARK skill dir per preset, assert each session's `ctx.dummyLlm.requests` carries only its own MARK).
- [ ] 0.2 Re-run the MCP server-set hot-swap probe on `0.2.2-rc.5` (`server.js` `dshUpdateMcp` / cordis watch): does enabling/disabling/adding/removing a server still apply without restart? Record. (This carries `runtime-config-hot-apply`'s deferred task 0.)
- [ ] 0.3 If either premise fails, record the negative and STOP before flipping `persona-parkable`; persona stays `restart:preset` (named).

## 1. Scoped skill composition (D1)

- [ ] 1.1 Compose each persona's skills as a scope-local layer keyed to its preset standing mount, replacing the single process-level `customSkillDirs` face in `dsh-profile.js` / `dsh-profile-template/platform-preset-bridge.js` (as the landed 0.2.2 composition allows).
- [ ] 1.2 Keep the restart fallback intact for a runtime that cannot compose a per-session skill scope.

## 2. Persona applies by park on the scoped runtime (D2 / agent-preset-selection)

- [ ] 2.1 In `switchPresetToInner`, use the shared ladder (`decide({dimension:"preset"})`); when `persona-parkable` is declared, park via `preset/set` for the next blank session and broadcast `current_preset` — no respawn; else keep the named restart.
- [ ] 2.2 Keep guards unchanged: streaming rejection, unknown/broken-id rejection, preference persistence, and never recompose a session with turns.

## 3. Flip the capability and test

- [ ] 3.1 `capabilitiesFor` reports `persona-parkable` on a runtime verified in task 0; unit test: scoped runtime → `live:preset/set-park`; non-scoped → `restart:preset`.
- [ ] 3.2 Test no cross-persona skill leak: two parked personas, each session sees only its own skills (focused single-file or contract test; full e2e on CI).

## 4. Verification

- [ ] 4.1 `openspec validate persona-live-via-scoped-skills --strict` passes.
- [ ] 4.2 Local: affected single-file tests + `node --check`; full e2e on CI per repo rule.
- [ ] 4.3 Prod: after the upgrade deploys, smoke a persona switch — bridge log shows `[config-apply] preset → live:preset/set-park`, no restart, and the next session has the new persona's skills only.

## Workflow follow-up

- Do not archive until `follow-dsh-0-2-2` is landed and this change rides a real deploy.
- If task 0 records a negative, keep this change open (not archived) with the negative in design, so the premise is not re-derived.
- Separately (not here): `follow-dsh-0-2-2` measured ⑨b now green — a future change may flip `turn-dispatch` concurrency; it needs its own evidence chain.
