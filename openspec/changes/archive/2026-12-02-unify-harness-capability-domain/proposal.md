# Proposal

## Why

“AI harness” today is three hardcoded vocabularies for one concept: the docs
capability matrix declares 13 install targets by hand (`facet/web/src/cliFacts.ts`),
the serving plane names execution harnesses separately (`agent.serving.harness` +
the runner's `AGENT_RUNNER_ACP_COMMANDS` allowlist), and the fleet plane requires a
per-post harness declaration (`facet-fleet-plane`) that has no stored field. The
matrix consequently claims 13 clients while only 5 are proven end-to-end, and a pack
or agent cannot declare which harnesses it targets/executes on as one configurable
domain.

## What Changes

- **New single-source harness catalog** (`lib/harness-catalog.json`): one canonical
  record per harness id carrying an `install` facet (skills dir, native MCP file,
  project file, marketplace form, LLM-config write), an `execute` facet (adapter
  kind, runner harness names, materializer layout, capabilities), and a `verified`
  facet (install/execute tier, date, evidence, named blocker).
- **All consumers read the catalog** instead of maintaining duplicate tables: facet
  CLI install targets, docs capability matrix, agent-runner harness registry and
  materializer, gateway deploy gate, fleet plane. The existing drift guard is
  extended so a CLI table that disagrees with the catalog fails the unit suite.
- **Packs can declare an install harness set**: new manifest root `harnesses` is a
  bounded list of catalog ids; absent means every install-capable id. `install`
  refuses a target outside the declared set (the same selection-not-configuration
  rule as `serving.harnesses`).
- **Agents can declare an execution harness from the same vocabulary**: per-agent
  `serving.harness` / `serving.harnesses` are validated against the catalog's
  `execute` facet; a GUI-only editor id cannot be declared as an execution harness.
- **Fleet posts store their execution harness**: add the `harness` column, a route
  to read/update it, and an inline editor + picker in the fleet management UI
  (today only spec + a read in `FleetsView`; the DB has only `carrier`, which is
  placement, not harness).
- **Configurable UI**: pack editor gets an install-target picker and an
  execution-harness picker; fleet member edit gets a harness select.
- **Verification rig drives all 13 to `full`**: `scripts/verify-harness-matrix.mjs`
  installs a public pack per target, runs a real headless turn that must call a
  facet MCP tool, and compares the returned value against an independent direct
  read (双读数). GUI-only clients (cursor/zcode/workbuddy) run through the logged-in
  ego-browser. Results are written into a report the catalog's `verified` facet is
  pinned to by a test, so a tier is data, never a stale hand-edit.
- **Docs matrix is generated** from the catalog; no hand-typed ✅/◐/— cells.
- **Keys bind per harness and per task**: a customer can bind a different `sk-` key
  and model to each harness, and override it for a specific task
  (`facet bind --target <h> [--task <t>] --key sk-… --model …`). Resolution is
  task → harness → default; the default binding is also written into the
  harness's native LLM config.
- **A built-in wire bridge removes per-harness logins**: facet exposes a harness's
  native wire protocol and forwards to the bound upstream, so one key drives
  harnesses that speak different dialects (Gemini `generateContent` today;
  OpenAI chat / Anthropic messages / Responses pass through). The bridge also
  normalizes gateway-rejected shell-tool wording.

## Capabilities

### New Capabilities

- `harness-catalog`: the canonical harness registry and its two facets (install,
  execute) plus the verified-tier contract that every consumer and the docs matrix
  derive from.
- `harness-key-bindings`: per-harness/per-task key and model bindings, the
  built-in wire bridge that adapts native protocols, and the resolution rule the
  execution plane uses.

### Modified Capabilities

- `facet-platform`: “Client capabilities are stated as a verified matrix” and
  “Client walkthroughs are verified against real environments” now require the
  matrix to be generated from the catalog and every one of the 13 targets to carry
  a real-turn verification (or a named, visible blocker) rather than a hand-typed tier.
- `harness-adapter`: “Harness selection is declared per deployment and gated at
  deploy time” and “Pack content materializes into the target harness's native
  layout” now resolve harness ids through the catalog's `execute` facet.
- `facet-fleet-plane`: “谦面只组织，不执行” and the management-surface requirement
  now require the per-post harness declaration to be persisted, readable and
  editable (column + route + inline editor), not only specified.
- `facet-editor-cli`: “Skills install into editor targets” now draws the supported
  target set from the catalog and refuses a target outside a pack's declared
  install harness set.
- `facet-key-provisioning`: “写入 harness 的 LLM 配置使 agent 真能跑” now derives
  which harnesses have an LLM-config write path from the catalog's `install` facet.

## Impact

- **CLI**: `facet/cli/facet.js` tables become catalog views; published `files`
  list must include the catalog (or the drift guard keeps local tables as runtime
  source and proves equality — design decides).
- **Web**: `facet/web/src/cliFacts.ts`, `DocsView.tsx` (matrix generation); pack
  editor (`AgentSpecSheet`, `PackDeployPanel`) and fleet member UI gain pickers.
- **Manifest**: `lib/pack-manifest.js` root `harnesses` validation; serving-harness
  validation against the catalog.
- **Runner**: `agent-runner/harness/{registry,adapter,acp}.js`,
  `agent-runner/compose-acp.js` layout table sourced from the catalog.
- **Gateway**: `gateway/packs.js` deploy-gate harness check reads the catalog.
- **Fleet**: `server/routes/fleets-db.js` (+ migration), `server/routes/fleets.js`,
  `FleetsView.tsx` and member editor.
- **Scripts/tests**: extend `scripts/test-facet-docs-facts.mjs`; new
  `scripts/verify-harness-matrix.mjs` + pinning test.
- **Bindings and wire bridge**: `facet/cli/key-bindings.mjs` (store + resolution),
  `facet/cli/wire-bridge.mjs` (Gemini ↔ OpenAI mapping + sanitizing chat/responses proxy),
  `facet/cli/mcp-schema-proxy.mjs` (MCP schema normalizer), new `facet bind` /
  `facet bridge` subcommands in `facet/cli/facet.js`.
- **Non-goals**: no new plaza capability-domain entry; `carrier` (placement)
  semantics unchanged; no new harness adapters beyond the existing dsh + ACP kinds;
  no new credential provisioning beyond today's `facet key provision`.
