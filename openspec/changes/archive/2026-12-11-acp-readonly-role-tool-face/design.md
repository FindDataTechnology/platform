# acp-readonly-role-tool-face — Design

## Context

- `acp-tool-permission-policy` 已有 public-facing deny 与 MCP `allowTools` 裁决；但非 public-facing 的内置工具没有逐岗档位。
- Claude Code ACP 读工作台的 `.claude/settings.json`，可用 `permissions.allow` / `permissions.deny` 表达 `Edit`/`Write`/`Bash(...)` 规则；不依赖 ACP 二进制是否发起权限请求。
- `resources` 目前只有 `skills`/`mcpServers`/`mcpTools`；`serving.toolFace=chat` 是 A2A 观众面的缩减，不是运行时内置工具面，不能复用同名。

## Decisions

### D1 字段放 `resources.toolFace`

`resources.toolFace` 与 `resources.skills`/`mcpTools` 同层，按岗位声明；`serving.toolFace` 保持原义（A2A chat 面）。两者同名但语义不同会混淆，故文档与校验都要求 `resources.toolFace` 的全名。

### D2 物化 `.claude/settings.json`，不靠权限请求

`compose-acp.js` 在 `<workspace>/.claude/settings.json` 写 `permissions.allow` / `permissions.deny`。规则表：
- `orchestrate`: deny `Edit`、`Write`、`NotebookEdit`、`Bash(git push *)`。
- `docs`: allow `Write(openspec/changes/**)`；deny `Edit`、`Write(src/**)`、`Write(paas/**)`、`Bash(git push *)`。
- `review`: deny `Edit`、`Write`、`NotebookEdit`、`Bash(git push *)`；浏览器只读由 MCP 面另行裁。
- `verify`: 同 `review`，但允许浏览器交互工具。
- `merge`: deny `Edit`、`Write`、`NotebookEdit`；允许 `Bash(git merge *)`、`Bash(git push *)`。
- `code`: 不额外 deny。

### D3 harness 能力声明

`harness-catalog.json` 增加 `execute.toolSettings`（或等价字段），标明该 harness 是否读 `.claude/settings.json`。声明了 `toolFace` 而 harness 不支持时 fail-loud；未声明时保持 legacy。

### D4 只读是“工作台 + 凭据 + 规则”三层

`.claude/settings.json` 只是第一层；reviewer/verifier 仍跑在无 push 凭据的 detached worktree 上，Bash 重定向写文件不能靠 settings 完全挡住。规格要求的是“可声明的规则 + 可观测的拒绝”，不是把 settings 当沙箱。

### D5 读面

`GET` 部署/岗位读面返回 `toolFace`、`toolSettingsPath`、`effectiveRules` 与最近拒绝记录；拒绝记录来自 harness 的 permission 事件或 settings 解析结果，未知时标 `unverified`，不标“已生效”。

## Risks / Trade-offs

- [Claude Code 权限语法版本差异] → 固定支持的规则子集（`Edit`/`Write`/`NotebookEdit`/`Bash(cmd:*)`），不写未验证的复杂 glob。
- [旧 pack 没有字段] → legacy 行为；tide pack 显式声明，发布门要求六岗非空。
- [false sense of security] → 读面明确“规则已写”与“规则已生效”两态；无权限事件时标未验证。
