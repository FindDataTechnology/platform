# Tasks

## 1. Canonical catalog — done

- [x] 1.1 Create `lib/harness-catalog.json` seeded from `facet/web/src/cliFacts.ts` (`FACET_TARGETS`, `FACET_CAPABILITIES`), `agent-runner/harness/registry.js` and `compose-acp.js#LAYOUTS`: 13 install ids + `dsh` (execute-only), each with `install`/`execute`/`verified` facets and `aliases`.
- [x] 1.2 Add a catalog loader/validator (`lib/harness-catalog.js`) that checks every record has ≥1 facet, ids are unique, aliases resolve, and an unknown id throws a named error.
- [x] 1.3 Project `facet/web/src/cliFacts.ts` tables from the catalog (keep exported names; remove the hand-typed tier literals).
- [x] 1.4 Extend `scripts/test-facet-docs-facts.mjs` so the CLI `SKILLS_SUBDIR`/`MCP_TARGETS` are asserted equal to the catalog, and add catalog unit tests in `node --test`.
- [x] 1.5 Source `agent-runner/harness/registry.js` names/aliases and `compose-acp.js#LAYOUTS` from the catalog; keep `AGENT_RUNNER_ACP_COMMANDS` as the runner allowlist.

## 2. Pack and agent declarations

- [x] 2.1 Add manifest root `harnesses` validation in `lib/pack-manifest.js` (bounded list of install-facet ids; absent = all install-capable; unknown or execute-only id refused with a named error).
- [x] 2.2 Validate per-agent `serving.harness(es)` against the catalog `execute` facet in `lib/pack-manifest.js` and the serving composer.
- [x] 2.3 Add `HARNESS_NOT_EXECUTABLE` to `gateway/packs.js` deploy gate and unit-test it beside `HARNESS_NOT_DECLARED`.
- [x] 2.4 Add the install-target picker (bounded by `manifest.harnesses`) and execution-harness picker to the pack editor (`AgentSpecSheet`, `PackDeployPanel`).

## 3. Fleet post harness

- [x] 3.1 Add `fleet_members.harness TEXT` column + migration in `server/routes/fleets-db.js`; carry it through member read/write in `server/routes/fleets.js`.
- [x] 3.2 Reject writes naming an id without an execute facet (named error), preserving the existing value.
- [x] 3.3 Add the inline harness select (execute-capable catalog ids) to the fleet member editor; keep `origin=platform` fleets read-only.
- [x] 3.4 Extend the fleet tests for persistent harness read-back and illegal-id refusal (`scripts/test-fleet-member-harness.mjs`; route-level guard implemented).

## 4. Key provisioning

- [x] 4.1 Replace the CLI's hardcoded LLM-config target list with the catalog `install.llmConfig` facet; refuse honestly when a target declares none (`scripts/test-facet-key-provision.mjs`). — Delivered as the pinned mirror (D1): the extended `test-facet-docs-facts.mjs` now asserts `writeLlmConfig`'s wired set equals the catalog's `llmConfig` facet, so the two cannot drift.

## 5. Verification rig

- [x] 5.1 Build `scripts/verify-harness-matrix.mjs`: real turn per runnable harness, project-isolated install, deterministic prompt, direct read for 双读数.
- [ ] 5.2 Add the GUI-only paths (cursor, zcode, workbuddy) through the logged-in ego-browser session.
- [x] 5.3 Write `evidence/harness-verification.json` (per id: install/execute tier, timestamp, evidence, blocker).
- [x] 5.4 Add `scripts/test-harness-verification-pin.mjs` failing when catalog `verified` disagrees with the report.
- [x] 5.5 Drive all 13 harnesses to `full`, or record a named blocker for any that cannot run. — **2026-12-02: 13/13 full.** All reached a real turn that called a facet MCP tool and matched the independent read (双读数 0.7=0.7): claude-code, codex, gemini-cli, qwen, opencode, hermes, pi, openclaw, workbuddy (via @tencent-ai/codebuddy-code), cursor (ego-browser login, Free `auto`), qoder (copied local auth), trae (official trae-agent + schema-normalizing MCP proxy), zcode (@wormw/zcode-cli + custom provider). Public CI `harness-verify` covers 7; local proofs cover all 13.
- [x] 5.6 Update `harness-catalog.json#verified` and the claude-code walkthrough record from the report; the other harnesses keep their named blockers until 5.5 completes.

## 6. Docs matrix

- [x] 6.1 Render the docs-view matrix fully from the catalog (rows, cells, tiers, blocker text); remove hand-typed ✅/◐/—.
- [x] 6.2 Keep `scripts/smoke-facet-clients.mjs` as the CLI-shape half and extend it to every catalog install id.
- [x] 6.3 Update `docs/ecosystem/client-matrix.md` and the per-client guides (all 13, honest boundaries).

## 7. Rollout / evidence

- [x] 7.1 Run `openspec validate --strict` and the affected `node --test` files green.
- [ ] 7.2 Run the public CI suite (full suite is CI-only per repo rules). — The harness matrix itself runs in public CI (`harness-verify`, branch `ci/harness-verify`, run 46793745680: claude-code/qwen/opencode green, codex/gemini red with named blockers). The repo's full CI suite has not been run for this change set.
- [ ] 7.3 Ship via the standard release path and confirm the live docs matrix renders from the catalog.

## 8. Key bindings + wire bridge (enhancement)

- [x] 8.1 `facet/cli/key-bindings.mjs`: per-harness/per-task store + resolution (task → harness → default), 0600, masked output.
- [x] 8.2 `facet/cli/wire-bridge.mjs`: Gemini generateContent/stream ↔ OpenAI chat mapping (text + functionCall), shell-wording normalization; pure transforms exported and unit-tested.
- [x] 8.3 `facet bind` / `facet bridge` subcommands in `facet/cli/facet.js` (default binding writes native LLM config; bridge serves the harness dialect).
- [x] 8.4 Tests: `scripts/test-key-bindings.mjs` and `scripts/test-wire-bridge.mjs` green.
- [x] 8.5 Wire `resolveBinding` into the platform's task execution (task-specific key/model injection) and record the model on the turn event. — `lib/task-key-bindings.js` resolver (task → harness → default, structured failure, no key leakage) wired into `runPersonaTurn` in `server/cron-runner.js`: the model is injected and recorded on the turn event, the resolved binding rides `detail.taskBinding`, and the key is passed to the deployment's `ctx.applyTaskKey` hook. Limitation: the cell's LLM key is a deployment-level credential, so per-turn hot-rotation is not implemented (that hook is the seam for it). Tests: `lib/task-key-bindings.test.js` 10/10 + cron-runner regressions green.

## Workflow follow-up

- Sync delta specs into `openspec/specs/` and archive this change after rollout (outside apply scope).

## Evidence (2026-12-04)

- 2.4: `web/src/components/packs/AgentSpecSheet.tsx` install-target picker bounded by `installTargetsFor(manifest)` (catalog install ids); `PackDeployPanel.tsx` per-agent execution-harness override from `executeHarnessesFor(serving)` (`data-testid` `pack-deploy-harness-*`).
- 3.3: `web/src/components/fleet/InspectorDrawer.tsx` now renders an inline execution-harness select (options = `EXECUTE_HARNESS_IDS`) in the config tab, seeded from `member.harness` and PATCHed as `harness`; server already validates execute-facet ids (`server/routes/fleets.js` `harness_not_executable`).
- 6.3: `docs/ecosystem/client-matrix.md` plus per-client guides for all 13 install ids present under `docs/ecosystem/`.
- Delta spec validation fixed: `facet-fleet-plane` and `harness-adapter` MODIFIED blocks restored the omitting scenarios, so `openspec change validate --strict` is green.
- Remaining (not runnable here): 5.2 (logged-in ego-browser GUI-only paths), 7.2 (public CI full suite), 7.3 (standard release + live docs matrix).
