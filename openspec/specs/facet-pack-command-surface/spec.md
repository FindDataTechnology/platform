# facet-pack-command-surface Specification

## Purpose
TBD - created by archiving change facet-cli-machine-surface. Update Purpose after archive.

## Requirements

### Requirement: 安装台账携带精简 manifest，装完离线可读

`facet install` SHALL 在 `~/.facet/installed.json` 的安装行上落该 pack 的**精简 manifest 投影**（name/version/skills/agents/commands/mcpServers 等离线读所需字段），使已装 pack 的岗位、命令、MCP 引用在**离线**时可由 `facet packs` 读取。MUST NOT 为同一信息新增第三个状态文件（applied.json 管写入字节，installed.json 管已装包）；MUST NOT 落整份历史/i18n 全量。

#### Scenario: 装完离线列得出来

- **WHEN** 断网下对一个已装的 pack 跑 `facet packs --json`
- **THEN** 输出含该 pack 的 `agents`、`commands`（名称与一句话描述）、`mcpServers`，且不发起网络请求

#### Scenario: 旧台账行无 manifest 时如实回落

- **WHEN** 某安装行是旧版写入的、没有 manifest 字段
- **THEN** `facet packs` 标明该行 `manifestSource`（在线回取或 null），MUST NOT 伪造内容或静默省略该 pack

### Requirement: 已装 pack 的命令可经 facet 执行

CLI SHALL 提供 `facet cmd <packRef> <command> [--prompt "…"] [--json]`：解析已装 pack（台账 manifest 优先，离线可用；未装则接受市场 id），取 manifest 中命令的 `prompt`，以与 `facet chat --pack` **同一执行底座**（本地会话 + persona/skills 物化）执行一轮。MUST NOT 新造第二套执行器或会话协议。

#### Scenario: 命令经 facet 跑一轮

- **WHEN** 对一个已装、声明了命令 `x` 的 pack 跑 `facet cmd <pack> x --json`
- **THEN** 起一轮本地会话、prompt 为该命令的 prompt，返回 `{ok, text, stopReason, packId, command}` 形状的结构化结果

#### Scenario: 命令不存在如实点名

- **WHEN** 指定的命令名不在 pack 的 `commands` 里
- **THEN** 报错并列出该 pack 现有命令名，MUST NOT 跑一个近似的命令或空跑

#### Scenario: 命令所需能力缺失如实报告

- **WHEN** 命令的 prompt 依赖某个未连接的 MCP 工具，而该工具在会话中不可用
- **THEN** 如实报告「命令已执行、MCP `X` 未连接」或等价事实，MUST NOT 把缺工具的回合当作正常完成

### Requirement: 命令总览与单包详情可读

CLI SHALL 提供 `facet packs [--json]`（列所有已装 pack 及其命令总览）与 `facet packs <packId> [--json]`（单包详情：agents/commands/mcpServers/落点）。`--json` 输出稳定可解析结构。

#### Scenario: 单包详情含命令与落点

- **WHEN** 跑 `facet packs <packId> --json`
- **THEN** 输出含该 pack 的 agent 列表、command 列表（name/description）、mcpServers、以及本次安装在磁盘上的落点路径
