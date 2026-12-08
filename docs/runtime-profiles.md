# Runtime profile tiers

Declarative runtime reductions along four orthogonal knobs. A tier is a data
change in `lib/runtime-profiles.json`; materialization, the publish gate and the
read face all read it through the same helpers. The `standard` tier is the
pre-change baseline and must stay byte-identical (no extra patch file, no extra
config key, no narrowed default).

## Tier table

| Tier | `composition` | `toolFace` | `mcpStartup` | `subagents.max` | `subagents.models` |
|---|---|---|---|---|---|
| `standard` | `standard` | `full` | `all` | 8 | `[]` (follow parent) |
| `service-minimal` | `minimal` | `chat` | `core` | 0 | `[]` (follow parent) |
| `service-reception` | `minimal` | `chat` | `core` | 0 | `[]` (follow parent) |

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

**未测** (not measured). Real-machine RSS / ready-phase / MCP-count comparison
against `standard` is blocked on a provisioned runner with credentials; see
`openspec/changes/runtime-profile-tiers-and-subagents/notes/runtime-profile-measurement.md`.
Fill this section with two-plus rounds per tier once that environment is
available. If a minimal tier's RSS drop vs `standard` is under 60MB or ready
time does not improve, the composition/face/MCP axes are withdrawn and only the
subagent axis keeps.
