# Design

## Context

See proposal.md — Why. Current state: hand-rolled ACP adapter (`paas/agent-runner/harness/acp.js`, 460 lines) with in-memory session map, 30s handshake-only timeout, manual spawnSpec, no cross-process resume. acpx 0.23.0 provides session/queue/resume/conformance/33 profiles but assumes single-machine single-user (`~/.acpx`). Our deployment: one cell per customer (gateway-spawned HOME), fleet across Mac/cheap cluster/xinru — session state must follow the task across hosts, scoped per tenant. Existing specs cover the behaviors we need: `work-claim-lease` (cross-host takeover + checkpoint resume), `acp-workspace-durability` (persona managed blocks), `acp-resume-mcp-freshness` (MCP generation freshness), `harness-delivery-matrix` (install/skill/toolface/capture/recall four faces).

## Goals / Non-Goals

**Goals:**
- Replace hand-rolled acp.js with flotilla layer wrapping pinned acpx (npm, version in manifest)
- Flotilla session store: tenant-scoped, addressable across hosts, session identity = (tenant/cell, task-address) not (machine, cwd)
- Bind ACP session lifecycle to `work-claim-lease`: lease heartbeat/expiry maps to session active/interrupted; takeover on another host resumes the ACP conversation there
- tide implementer harness becomes `flotilla` (or `flotilla:<acpx-profile>`), catalog execute face migrates to acpx agent registry + flotilla extension table (doubao etc.)
- Preserve existing permission/usage semantics (auto-allow policy, usage from prompt response) via acpx configuration
- Pin acpx version; isolate acpx surface behind a thin adapter so future acpx upgrades are controlled

**Non-Goals:**
- Rewrite work-claim-lease semantics (already complete at lease level; flotilla implements the session side)
- Redefine pack materialization / MCP freshness / delivery matrix (existing specs unchanged; flotilla must satisfy them)
- Build a distributed session store from scratch — per-cell SQLite/PostgreSQL is sufficient; cross-host is via shared DB (canonical `guangzhou-xinru` for prod, local for dev) or export/import handoff
- Replace acpx conformance — contribute our contracts upstream instead

## Decisions

### 1. Flotilla imports acpx via `acpx/runtime` (not CLI wrapper)
**Why**: `acpx/runtime` exports `createSharedAcpRuntime`, `sendSession`, `createSession`, `probeRuntime` — typed turn input, event iterator, control admission (cancel/set-mode mid-lifecycle), probe API. CLI wrapper would lose mid-turn observability (JSON NDJSON event stream) and force exit-code-only error mapping. Library import keeps the event stream as the "mid-turn observability" channel tide needs.
**Alternative considered**: CLI wrapper (`acpx --agent ... --format json`) — simpler but loses structured event handling, mid-turn cancel/set-mode, and requires polling for status.

### 2. Session store: per-cell SQLite (dev) / shared PostgreSQL (prod) with tenant/cell partition
**Why**: acpx uses `~/.acpx` local files; we need multi-host. Tenant isolation requires logical partition. SQLite per cell works for dev (each cell has its own volume); prod uses canonical `guangzhou-xinru` PostgreSQL (`fd_open_data` schema extension). Table: `flotilla_sessions` keyed by `(tenant_id, cell_id, task_address)` → `acpx_record_json`, `acp_session_id`, `lease_id`, `heartbeat_ts`, `status`, `event_log_pointer`.
**Alternative considered**: Keep acpx file store and sync via rsync — fragile, doesn't solve concurrent access from multiple hosts.

### 3. Session identity = `(tenant_id, cell_id, task_address)` — stable across hosts
**Why**: `task_address` from `work-claim-lease` (driver, carrier, run, turn four segments) is already the stable cross-host key. Tenant/cell adds isolation. This replaces acpx's `(agentCommand, cwd, name)` which is machine-local.

### 4. Cross-host resume triggered by lease takeover
**Why**: `work-claim-lease` Requirement "跨机接管必须先校验既有产出" — when a new host takes over a lease, it reads the session record from shared store, spawns new acpx queue owner, issues `session/resume` with saved `acpSessionId` (or `session/load` if resume not advertised), replays saved preferences (mode/model/config). If agent doesn't support resume, fail clearly (`SessionResumeRequiredError` from acpx) — never silently start fresh. This maps lease "interrupted" → session "paused", lease "taken over" → session "resumed on new host".

### 5. Stale-owner fencing via lease version
**Why**: Two hosts could race on the same session record. Each session write must include the lease version (from `work-claim-lease` monotonic version). Write rejected if version ≤ current record's version. This is the session-layer equivalent of the lease's monotonic version requirement.

### 6. acpx version pinning + adapter isolation
**Why**: acpx is pre-1.0, interfaces evolving. Flotilla defines a thin `FlotillaAcpxAdapter` with only the methods we use (`createSession`, `sendPrompt`, `cancel`, `setMode`, `setConfig`, `probe`, `subscribeEvents`). All acpx types stay behind this boundary. Version declared in `.openspec.yaml` or `flotilla-manifest.json`. Upgrade = change the pin, run conformance suite (acpx's + ours), update adapter if needed.

### 7. Permission & usage semantics preserved via acpx config
**Why**: acpx accepts `--approve-all` / `--permission-policy` file and emits usage in `session/prompt` response. Our current policy: auto-allow (`AGENT_RUNNER_ACP_PERMISSION=allow`), usage from prompt response totalTokens. We configure acpx the same way — no spec delta, just config parity.

### 8. Doubao registration via acpx `--agent` escape hatch
**Why**: acpx's `AGENT_DEFINITIONS` has 33 built-ins; doubao not included. acpx supports `--agent '<argv>'` string (becomes part of session scope key) and config `agents.<name>.argv`. We register doubao as a custom profile: `flotilla --agent 'doubao acp serve' -s <name> ...`. ACPX_AUTH_* env vars injected into child for BYOK. First real-machine validation = task "doubao real-machine gun" in tasks.md.

### 9. Catalog execute face migration
**Why**: `harness-catalog.json` execute section currently lists harnesses (claude-code, dsh, etc.) with `adapter: "acp"`. Flotilla becomes a single entry `flotilla` with `adapter: "flotilla"` that internally routes to acpx profiles. The profile-specific config (model, mcpServers, etc.) moves from catalog to flotilla session spec per task. The catalog retains install face (skills dir, mcp file) per harness for pack install parity.

## Risks / Trade-offs

| Risk | Mitigation |
|---|---|
| acpx pre-1.0 breaking changes | Pin version in manifest; adapter boundary isolates; run acpx conformance + our contracts on upgrade |
| Doubao `--agent` registration untested | Dedicated task: real-machine verification before flotilla goes live in tide |
| Cross-host session store latency (PG round-trip) | Session read/write is infrequent (start/resume/heartbeat); hot path (prompt/turn) is acpx local queue owner |
| Stale-owner fence false positive (clock skew) | Lease version is monotonic integer, not timestamp; no clock dependency |
| acpx queue owner process leak on host crash | acpx TTL (`--ttl`) reaps idle owners; our store marks session `orphaned` on heartbeat expiry; periodic reaper cleans |
| tide-v2 modifies tide-coding-fleet simultaneously | This change's delta spec applies on top of tide-v2's (tasks reference the modified spec after tide-v2) |

## Migration Plan

1. **Add flotilla module** (`paas/agent-runner/flotilla/`) with `FlotillaAcpxAdapter`, session store (SQLite/PG), lease binding.
2. **Wire tide worker pool** (`server/worker-slots.js`) to create flotilla sessions bound to `task_claims` lease_id.
3. **Add doubao profile** to flotilla extension table; run real-machine gun task.
4. **Run in parallel**: tide workers on flotilla for new waves; existing waves on acp.js.
5. **Cutover**: flip `tide-coding-fleet` harness to `flotilla` in pack manifests; retire acp.js.
6. **Rollback**: keep acp.js for one release; toggle via env `FLOTILLA_ENABLED=1`.

## Open Questions

- Exact session store schema (SQLite vs PG column types, indexes) — can be decided in implementation.
- Whether export/import is needed at launch or can be deferred — acpx has it, we expose via CLI.
- Exact acpx version to pin — decide when first integration test runs against latest acpx release.