# acp-readonly-role-tool-face — Proposal

## Why

`acp-tool-permission-policy` 目前只裁 public-facing 的 deny 集合与 MCP `allowTools`；一个**非 public-facing** 的 reviewer/verifier 仍然可以 `Edit`/`Write`/`Bash`，所谓“只读”只写在 persona 里。潮汐的审核/验证岗如果真去改代码，证据链就断了；执行岗如果拿到 `git push`，也会绕过主理人合并门。需要把“岗位内置工具面”变成可声明、可物化、可判红的契约，而不是人格文字。

## What Changes

- agent 的 `resources` 增加可选 `toolFace`：`orchestrate` / `docs` / `code` / `review` / `verify` / `merge`。
- `compose-acp` 按档位物化 `.claude/settings.json` 的 `permissions.allow` / `permissions.deny`：`review`/`verify` 禁 `Edit`/`Write`/`NotebookEdit` 与 `git push`；`docs` 只允许写 `openspec/changes/**`；`orchestrate`/`merge` 禁 `Edit`/`Write`；`code` 保持完整。
- 声明了 `toolFace` 但目标 harness 不支持设置文件、或规则物化失败时 fail-loud；未声明时保持 legacy 行为，不静默改面。
- 读面呈现每个岗位的生效档位与拒绝记录。

## Capabilities

### Modified Capabilities

- `acp-tool-permission-policy`: 从“public-facing + MCP allowTools”扩展到“逐岗内置工具面档位”。

## Impact

- `paas/lib/pack-manifest.js`：`resources.toolFace` 枚举校验。
- `paas/agent-runner/compose-acp.js`：写 `.claude/settings.json`。
- 测试：六档各一正例一负例；缺档 legacy；不支持 harness fail-loud。
- tide roles pack 在 `resources.toolFace` 显式声明六岗（见 `tide-v2-task-lease-acp-workers` 5.5）。
