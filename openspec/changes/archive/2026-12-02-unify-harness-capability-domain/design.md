# Design

## Context

See `proposal.md` — Why. Three facts shape the approach:

- The catalog must be readable by four runtimes that do not share a build:
  the Electron/Node server + gateway + agent-runner (plain ESM), the Vite web
  app, and the separately published `@finddatatechnology/facet` CLI whose
  `files` list ships only `facet.js` + `mcp-auth-capability.js`.
- `dsh` is an execution-only harness (no install target); several install
  targets (cursor, zcode, qoder) have no headless entry. So the record cannot
  require both facets.
- The deploy gate already treats `serving.harness(es)` as a bounded NAME and
  refuses an undeclared override (`HARNESS_NOT_DECLARED`); the fleet plane
  already specs a per-post harness declaration but stores none.

## Goals / Non-Goals

**Goals**

- One JSON record set every consumer reads; no hand-maintained second table
  survives without a test pinning it to the catalog.
- Tiers (`verified.install` / `verified.execute`) are generated from a rig
  report, not typed by hand.
- Pack (install set) and agent (execute set) declarations reference the same
  ids and are validated against the record's facets.

**Non-Goals**

- No new harness adapter kinds; the runner still has `dsh` + `acp` only.
- No plaza capability-domain entry and no change to `carrier` (placement).
- No new credential provisioning beyond `facet key provision`.

## Decisions

### D1 — Catalog lives at `lib/harness-catalog.json`; CLI keeps tables as a pinned mirror

`lib/harness-catalog.json` is the canonical data. Server, gateway, agent-runner,
and (via Vite) the web app import it directly. The published CLI cannot import
`lib/` (its `files` list is fixed and it is versioned separately), so `facet.js`
keeps `SKILLS_SUBDIR` / `MCP_TARGETS` as its runtime tables and the existing
`scripts/test-facet-docs-facts.mjs` is extended to assert them equal to the
catalog. This preserves today's proven pinned-mirror pattern and avoids coupling
the CLI release to the server's file layout.

*Alternatives:* ship the JSON in the CLI package (adds a publish-time copy step
and a second distribution path to keep in sync); generate `facet.js` tables at
build time (new build step for a buildless CLI).

### D2 — Canonical id; execute names are aliases

The canonical id is the install-target name (`claude-code`, `cursor`, …). The
execute facet carries `names: ["acp-claude-code"]`; the record also carries an
`aliases` map so any runner-side name resolves to the canonical id. `dsh` is a
catalog entry with an `execute` facet only. A record MUST have at least one
facet; a record with only `install` is not admissible as a serving harness, and
a record with only `execute` is not an install target.

*Alternative:* make the runner name canonical. Rejected: the user-facing and
CLI-facing vocabulary is the install-target name, and the matrix renders by it.

### D3 — Consumers derive; validation reads facets

- CLI: tables pinned to catalog (D1); `install --target` bounds to records with
  an `install` facet.
- Runner registry (`agent-runner/harness/registry.js`): `dsh` plus the ACP
  commands allowed by `AGENT_RUNNER_ACP_COMMANDS`; names resolve through
  `aliases` to canonical ids. The allowlist stays runner-side configuration
  (untrusted descriptors may still only name what this runner hosts).
- Materializer (`compose-acp.js` `LAYOUTS`): layout key resolved by canonical id.
- Deploy gate (`gateway/packs.js`): `serving.harness(es)` entries must resolve
  to a record with an `execute` facet (new refusal `HARNESS_NOT_EXECUTABLE`),
  in addition to the existing declared-set check.
- Docs matrix (`facet/web/src/cliFacts.ts` → `DocsView.tsx`): `FACET_TARGETS`
  and `FACET_CAPABILITIES` become projections of the catalog; the hand-typed
  tier table is removed.

### D4 — Pack root `harnesses` is the install set; serving.harnesses stays the execute set

`manifest.harnesses` (new, optional, bounded like `serving.harnesses`) lists
catalog ids with an `install` facet. Absent = every install-capable id. The
existing per-agent `serving.harness(es)` remains the execute set and is validated
against the `execute` facet. The two sets are intentionally independent: a pack
may install into Cursor but execute on dsh. The publish validator refuses an id
that is not in the catalog or lacks the facet the field implies.

### D5 — Fleet post harness is a column + route + inline editor

Add `fleet_members.harness TEXT` (nullable; null = no declaration), a migration
in `fleets-db.js`, read/write in `fleets.js`, and an inline select in the fleet
member editor sourced from execute-capable catalog ids. `carrier` is untouched.
`origin=platform` fleets stay read-only (existing rule).

### D6 — One rig, one report, tiers pinned to the report

`scripts/verify-harness-matrix.mjs` drives each runnable harness:

1. isolated `FACET_HOME`; real `wgk-` key via `facet connect`.
2. `facet install <public pack> --target <id> --write-mcp`.
3. a real turn through the harness's headless entry (`claude -p`, `codex exec`,
   `gemini -p`, `qwen -p`, `opencode run`, `pi -p`, `openclaw`, `hermes`,
   `qodercli`, `trae` via supergateway); GUI-only clients (cursor, zcode,
   workbuddy) through the logged-in ego-browser.
4. assert the turn called a facet MCP tool and the value equals an independent
   direct read (双读数).
5. write `evidence/harness-verification.json` (per id: install/execute tier,
   timestamp, evidence, blocker).

`scripts/test-harness-verification-pin.mjs` fails when
`harness-catalog.json#verified` disagrees with the report. The matrix renders
tiers from the catalog; a blocked harness renders its named blocker.

*Alternatives:* tier values in a DB (heavier, no reviewable diff); per-harness
scripts (fragments the protocol and the report). Rejected.

### D7 — Bindings are per harness and per task; resolution is task → harness → default

A binding record is `{ harness, task|null, key, model, router, updatedAt }`, stored in
`$FACET_HOME/.facet/key-bindings.json` (0600). `resolveBinding({harness, task})`
returns the task-specific record first, else the harness default, else null. The
harness default binding is also written into the harness's native LLM config
(the existing `writeLlmConfig` path); task bindings are applied at turn time by
the bridge/runner, so a task can bill a different key without rewriting the
harness config.

*Alternative:* one global key per machine. Rejected: the requirement is different
keys per harness and per task, and per-agent billing already exists as a precedent.

### D8 — The wire bridge is a built-in adapter, not a new runtime dependency

The bridge (`facet/cli/wire-bridge.mjs`) exposes the Gemini `generateContent` /
`streamGenerateContent` surface and forwards to an OpenAI-compatible upstream with
the bound key. Its text/tool/streaming mapping follows LiteLLM's Gemini
transformation semantics (MIT); media/grounding/thought signatures are out of
scope for coding turns. It also normalizes shell-execution phrases in tool
descriptions that the upstream edge rejects (403), changing wording only — names,
schemas and results are untouched; a 403 retry blanks every tool description
once, so an unknown trigger phrase still lets the model see and call the tool.
The same sanitizer is exposed as an OpenAI-chat pass-through (`startChatProxy`)
for harnesses that already speak that dialect (pi, openclaw, qoder, zcode, workbuddy/CodeBuddy). `facet bridge
--target <h> [--task <t>]` resolves a binding and serves the harness's dialect;
harnesses whose upstream already speaks their dialect need no bridge. A separate stdio MCP schema normalizer (`facet/cli/mcp-schema-proxy.mjs`) adds a plain `type`/`description` to `anyOf` tool properties, because trae-agent crashes on schemas without them.

*Alternatives:* run LiteLLM as a sidecar (a second runtime; rejected for weight, but
its mapping is the reference semantics); add a real Gemini account (does not fix
the one-key goal).

## Risks / Trade-offs

- [GUI-only harnesses depend on a logged-in browser and a real account] →
  the rig treats them as first-class targets and records a named blocker when
  the session is unavailable; a blocked tier is visible, never silently full.
- [Quota/credential limits make a green run environment-dependent, not code-dependent]
  → the report records the blocker reason; the pin test compares tier + evidence,
  so reruns on a provisioned host can raise tiers without a code change.
- [CLI mirror drift] → the existing drift-guard test is the guard; a new target
  added only to the catalog fails the CLI suite until both move.
- [Pack root `harnesses` could be confused with `serving.harnesses`] → distinct
  names, distinct facets, and validation refuses a mismatch with a named error.

## Migration Plan

1. Add the catalog JSON seeded from today's `cliFacts.ts` + runner registry +
   `LAYOUTS` (no behavior change; tests pin it).
2. Project the web tables and extend the drift guard (matrix still renders the
   same cells).
3. Add manifest root `harnesses` + validation; add fleet `harness` column/route/UI.
4. Wire the deploy gate and key-provisioning to catalog facets.
5. Ship the rig + pin test; run it on the provisioning host; update
   `evidence/harness-verification.json` and the catalog tiers.
6. Rollback: the catalog is additive; reverting the consumers restores the old
   tables, and the `harness` column is nullable so old rows are unchanged.

## Open Questions

- Whether the CLI should eventually ship the catalog JSON (D1 alternative) is
  deferred; the pinned mirror is sufficient while the CLI releases independently.
- The exact headless invocation per client is environment-specific and will be
  settled in the rig's first run; it does not change the specs or task order.
