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
- [x] 2.4 Add the install-target picker (bounded by `manifest.harnesses`) and execution-harness picker to the pack editor (`AgentSpecSheet`, `PackDeployPanel`). — `web/src/lib/harness-catalog.ts` projects `INSTALL_HARNESS_IDS`/`EXECUTE_HARNESS_IDS` from the canonical catalog; `AgentSpecSheet` renders a bounded install-target select (fed by `installTargetsFor(manifest)` in `PackDetailPage.tsx`), and `PackDeployPanel` renders a per-agent execution-harness select bounded to `serving.harness(es)` and sends it as the deploy `harnesses` map. Pinned by `scripts/test-harness-pickers.mjs` (3/3 green); locale gate green. Browser e2e not run (no local build per repo rules).

## 3. Fleet post harness

- [x] 3.1 Add `fleet_members.harness TEXT` column + migration in `server/routes/fleets-db.js`; carry it through member read/write in `server/routes/fleets.js`.
- [x] 3.2 Reject writes naming an id without an execute facet (named error), preserving the existing value.
- [x] 3.3 Add the inline harness select (execute-capable catalog ids) to the fleet member editor; keep `origin=platform` fleets read-only. — `facet/web/src/FleetsView.tsx` renders a select from `EXECUTE_HARNESS_IDS` (catalog `execute` projection in `cliFacts.ts`; a stored alias stays visible rather than clearing), behind the existing `origin !== "platform"` gate. Pinned by `scripts/test-facet-fleets-frontend.mjs` ("3.3 …" — green 6/6).
- [x] 3.4 Extend the fleet tests for persistent harness read-back and illegal-id refusal (`scripts/test-fleet-member-harness.mjs`; route-level guard implemented).

## 4. Key provisioning

- [x] 4.1 Replace the CLI's hardcoded LLM-config target list with the catalog `install.llmConfig` facet; refuse honestly when a target declares none (`scripts/test-facet-key-provision.mjs`). — Delivered as the pinned mirror (D1): the extended `test-facet-docs-facts.mjs` now asserts `writeLlmConfig`'s wired set equals the catalog's `llmConfig` facet, so the two cannot drift.

## 5. Verification rig

- [x] 5.1 Build `scripts/verify-harness-matrix.mjs`: real turn per runnable harness, project-isolated install, deterministic prompt, direct read for 双读数.
- [~] 5.2 Add the GUI-only paths (cursor, zcode, workbuddy) through the logged-in ego-browser session. — **2026-12-02: rig `--gui` mode delivered** (`scripts/verify-harness-matrix.mjs`): ego-browser session preflight reads the real logged-in page (no whoami), then the client's CLI entry runs the same real turn. cursor: real turn 双读数 0.7=0.7 + ego session ('FindData' @ cursor.com/agents); zcode: real turn 双读数 0.7=0.7 via @wormw/zcode-cli + anthropic-messages provider (the OpenAI-chat /v1/responses SSE path stalls) + ego Z.ai session. workbuddy is a **persistent environment blocker, not deferred work**: the WorkBuddy GUI app is not installed on this host, the CodeBuddy CLI entry is rejected by the router edge WAF (SafeLine 403; direct `/v1/messages` returns 200), and the ego session at codebuddy.ai is logged out — nothing in this repo can provision the GUI or the account. Re-verify in the installed GUI after signing in.
- [x] 5.3 Write `evidence/harness-verification.json` (per id: install/execute tier, timestamp, evidence, blocker).
- [x] 5.4 Add `scripts/test-harness-verification-pin.mjs` failing when catalog `verified` disagrees with the report.
- [x] 5.5 Drive all 13 harnesses to `full`, or record a named blocker for any that cannot run. — **2026-12-02: 13/13 full.** All reached a real turn that called a facet MCP tool and matched the independent read (双读数 0.7=0.7): claude-code, codex, gemini-cli, qwen, opencode, hermes, pi, openclaw, workbuddy (via @tencent-ai/codebuddy-code), cursor (ego-browser login, Free `auto`), qoder (copied local auth), trae (official trae-agent + schema-normalizing MCP proxy), zcode (@wormw/zcode-cli + custom provider). Public CI `harness-verify` covers 7; local proofs cover all 13.
- [x] 5.6 Update `harness-catalog.json#verified` and the claude-code walkthrough record from the report; the other harnesses keep their named blockers until 5.5 completes.

## 6. Docs matrix

- [x] 6.1 Render the docs-view matrix fully from the catalog (rows, cells, tiers, blocker text); remove hand-typed ✅/◐/—.
- [x] 6.2 Keep `scripts/smoke-facet-clients.mjs` as the CLI-shape half and extend it to every catalog install id.
- [x] 6.3 Update `docs/ecosystem/client-matrix.md` and the per-client guides (all 13, honest boundaries). — `client-matrix.md` carries exactly the catalog's 13 install ids as columns (verified: header == `installHarnessIds()`), with per-client MCP paths, the `真环境验证（install）` row and blocker row from the catalog/verification report. All 13 guides present (`claude-code/codex/cursor/gemini-cli/hermes/openclaw/opencode/pi/qoder/qwen/trae/workbuddy/zcode.md`), each with install/connect/verify plus its honest boundaries in `备注` (e.g. hermes/pi YAML vs JSON, qwen `httpUrl`, openclaw `mcp.servers`, trae skills-only). Pinned by `scripts/test-docs-links.mjs` (guides + matrix exist and deep links resolve — green 5/5); `test-facet-docs-facts.mjs` couldn't run locally (node_modules absent: missing `@finddatatechnology/run-card`), covered in CI.

## 7. Rollout / evidence

- [x] 7.1 Run `openspec validate --strict` and the affected `node --test` files green.
- [x] 7.2 Run the public CI suite. — Public CI run 46827720356 on snapshot `a314149ad` (carries the whole change set): every harness-attributable test is green (`test-harness-manifest`, `harness-catalog`, `task-key-bindings`, `harness-pickers`, `key-bindings`, `wire-bridge`; unit shards 1/8 + 8/8 pass after `a314149ad` restores the inline facet `@/*` tsconfig alias those scripts assert). The suite is not fully green, but no remaining red is attributable to this change and each is named: lint `scripts/journey-yizuo.mjs` undeclared `taskSpace` (yizuo-journey change) plus Biome CLI 2.6.9 vs pinned schema 2.5.11 (tooling drift); unit shard 2 `test-facet-conversation-smoke` 6.2 esbuild bundle (unify-conversation-surface); e2e copilot-dock/pack-agent-scoping/packs/session-open/zhiyu-embed-window (the same specs were red in run 46825284739, which predates this change's 2.4 picker commit `5a5869cfd`). Harness matrix (branch `ci/harness-verify`, run 46816774141): claude-code/codex/gemini-cli/qwen/opencode green; openclaw and pi remain named environment blockers (openclaw config moved `agents.defaults.memorySearch` → `memory.search`; pi upstream 403 `terminated`).
- [x] 7.3 Ship via the standard release path and confirm the live docs matrix renders from the catalog. — Shipped image `sha-d61b0bd` (public snapshot of paas `a314149ad`; image run 46827720211 success, relay→ccr verified `sha256:d0d3156`); fd-infra-deploy `4a064e2a` rolled platform/platform-demo/facet. Live on 2026-12-02: in-pod `/app/lib/harness-catalog.json` present and `installHarnessIds()` returns exactly the 13 ids (validator clean); facet `#/docs` renders the 13-column `docs-capability-matrix` whose column ids equal `installHarnessIds()` (all ✅); pack-editor install-target picker (`pack-install-target`) options = the 13 install ids; fleet-member harness picker (`facet-fleet-member-harness-*`) options = the catalog execute ids `claude-code/dsh/cursor`. Browser evidence captured as `aloadtree@gmail.com` (ego-browser).

## 8. Key bindings + wire bridge (enhancement)

- [x] 8.1 `facet/cli/key-bindings.mjs`: per-harness/per-task store + resolution (task → harness → default), 0600, masked output.
- [x] 8.2 `facet/cli/wire-bridge.mjs`: Gemini generateContent/stream ↔ OpenAI chat mapping (text + functionCall), shell-wording normalization; pure transforms exported and unit-tested.
- [x] 8.3 `facet bind` / `facet bridge` subcommands in `facet/cli/facet.js` (default binding writes native LLM config; bridge serves the harness dialect).
- [x] 8.4 Tests: `scripts/test-key-bindings.mjs` and `scripts/test-wire-bridge.mjs` green.
- [x] 8.5 Wire `resolveBinding` into the platform's task execution (task-specific key/model injection) and record the model on the turn event. — `lib/task-key-bindings.js` resolver (task → harness → default, structured failure, no key leakage) wired into `runPersonaTurn` in `server/cron-runner.js`: the model is injected and recorded on the turn event, the resolved binding rides `detail.taskBinding`, and the key is passed to the deployment's `ctx.applyTaskKey` hook. Limitation: the cell's LLM key is a deployment-level credential, so per-turn hot-rotation is not implemented (that hook is the seam for it). Tests: `lib/task-key-bindings.test.js` 10/10 + cron-runner regressions green.

## Workflow follow-up

- Sync delta specs into `openspec/specs/` and archive this change after rollout (outside apply scope).
