# Runtime profile tiers

Tiers are a data change in `lib/runtime-profiles.json`; materialization, the
publish gate and the read face all read it through the same helpers. The
`standard` tier is the pre-change baseline and must stay byte-identical (no
extra patch file, no extra config key, no narrowed default).

The `subagents` slot axis is the delivered runtime-shape lever this round. The
`composition` / `toolFace` / `mcpStartup` reduction axes were implemented and
measured on real hardware but are **measured-not-adopted**: the measured RSS
drop was below the 60MB gate and there was no ready-phase improvement (see
[Measured benefit](#measured-benefit)). Their tier rows remain in the data and
code behind the `standard` default; they are not promised as a delivered
reduction this round.

## Tier table

| Tier | `composition` | `toolFace` | `mcpStartup` | `subagents.max` | `subagents.models` |
|---|---|---|---|---|---|
| `standard` | `standard` | `full` | `all` | 8 | `[]` (follow parent) |
| `service-minimal` | `minimal` | `chat` | `core` | 0 | `[]` (follow parent) |
| `service-reception` | `minimal` | `chat` | `core` | 0 | `[]` (follow parent) |

> The `composition` / `toolFace` / `mcpStartup` columns on the two service
> tiers are measured-not-adopted (see above); only the `subagents` column is a
> delivered lever. Code and tier table are retained behind the `standard`
> default, which stays byte-identical.

Knob vocabulary:

- `composition` — disable the shell/fs/web/workflow/team/goal rows listed in the
  tier's `compositionDisabledRows`.
- `toolFace` — `full` keeps every built-in tool; `chat` strips the
  filesystem/command/web/subagent leak vectors.
- `mcpStartup` — `all` mounts every declared MCP server on boot; `core` mounts
  only the deployment-configured core set (`MCP_STARTUP_CORE` + builtin core).
- `subagents` — slot pool cap; `models: []` follows the parent model, a
  non-empty set whitelists dispatch models.

## Knobs supported per execute harness

The catalog (`lib/harness-catalog.json` → `execute.runtimeKnobs`) is the source
of truth; the table below mirrors it. A harness without a knob does not get a
silent default — the publish gate names the missing knob
(`RUNTIME_KNOB_UNAVAILABLE`).

| Harness | Supported knobs |
|---|---|
| `dsh` | `composition`, `toolFace`, `mcpStartup`, `subagents` |
| `claude-code` | `mcpStartup` |
| `cursor` | `mcpStartup` |
| `codex` | `mcpStartup` |
| `gemini-cli` | `mcpStartup` |
| `qwen` | `mcpStartup` |
| `opencode` | `mcpStartup` |
| `qoder` | `mcpStartup` |
| `pi` | `mcpStartup` |
| `hermes` | `mcpStartup` |
| `kimi` | `mcpStartup` |
| `doubao` | `mcpStartup` |
| `flotilla` |  |

Install-only harnesses (`zcode`, `workbuddy`, `openclaw`, `trae`) carry no
execute facet and therefore no runtime knobs.

## Resolution order

Effective tier resolves deploy override → agent declaration → pack default →
`standard`; the read face returns `{ effective, source, declared, override }`
where `source` is one of `deploy`, `agent`, `pack`, `standard`.

## Delivery semantics

A runtime-tier change recomposes the process-level tool face, MCP startup set
and subagent pool; there is no hot-swap surface. `lib/config-apply.js` routes
the `runtime-profile` dimension to `restart:runtime-profile` (see
[`agent-runtime-lifecycle.md`](./agent-runtime-lifecycle.md) config-apply ladder).

## Measured benefit

**Combination reduction axes — measured-not-adopted.** Real-machine
`standard` vs `service-minimal` on runner-c pod `agent-runner-c-5f5b478c77-rmzvc`
(image `sha-2962897`, source main `3ea3e6f6e`), same persona/model, no skills,
no declared MCP; probe `scripts/probe-runtime-profile-live.mjs`. dsh child RSS
read from `/proc/<pid>/status` `VmRSS` (PID1 supervisor recorded separately, not
counted as the tier signal):

- Only completed-reply steady state: std 239.4MB / min 216.3MB, drop **23.1MB**.
- Two later rounds failed upstream (502/503/429/3m turn budget, no reply);
  error-path samples peak delta 26.4MB, steady delta 28.8MB.

Every observed drop is below the 60MB gate. The runner A2A path does not go
through the cell bridge, so there is no associated `[wake] profile=/
spawn+handshake=` ready-phase line and no ready improvement signal; the probe
manifest declares no MCP, so the live roster delta was not observed (offline
patch fingerprint only: std 2 rows / min 1 row). Per the gate, the
composition/face/MCP axes are withdrawn and only the subagent axis keeps. Full
readings, fixture and re-test conditions:
`openspec/changes/runtime-profile-tiers-and-subagents/notes/runtime-profile-measurement.md`.

**Subagent axis / metering:** 未测 on a real fan-out; see
`notes/subagent-metering-evidence.md`. The runner A2A path has no subagent
metering hook yet; that gap is tracked under the `subagent-metering-runner-hook`
proposal.

**`service-reception` tier:** 未测; its real-machine acceptance is not
delivered this round (it depends on the withdrawn combination axes).
