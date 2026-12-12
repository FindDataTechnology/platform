# tide-acp-pack-context Specification

## Purpose
tide 经 ACP 派发任务时，把任务所属 pack 的 persona（systemPrompt 追加）与 MCP 连接（session/new mcpServers）接到 worker 会话；技能按 serving 同一物化纪律落地。让派出去的 agent 知道自己是谁、有哪些技能、能连哪些 MCP，而不是裸 harness。

## Requirements

### Requirement: 派发 worker 携带所属 pack 的 persona 与 MCP

当 tide（`--runner acp` 或 `--runner facet`）派发一个绑定了 pack 的任务时，系统 SHALL 把该 pack 的 persona/技能提示作为 ACP `session/new` 的 `_meta.systemPrompt.append` 注入，并把该 pack 声明的 MCP 服务器作为 `session/new` 的 `mcpServers` 接入；未绑定 pack 的任务不注入（与既有裸派发一致）。

#### Scenario: 绑定 pack 的任务带上 persona 和 MCP
- **WHEN** 派发一个 `packId` 指向某 pack、该 pack 声明了 persona 与两个 MCP 的任务
- **THEN** worker 会话的 `session/new` 携带 persona 的 `systemPrompt.append` 与那两个 MCP 的 `mcpServers` 行；worker 能用这些 MCP 工具

#### Scenario: 未绑定 pack 不注入
- **WHEN** 派发的任务没有 `packId`
- **THEN** spawnSpec 不带 `acpSystemPrompt`/`acpMcpServers`，会话按裸 harness 起（与今日一致，零回归）

### Requirement: 复用同一物化与拼装、令牌不进 pack

系统 SHALL 复用 serving 路径的 `acpMcpServers` 拼装与技能物化，不写第二份；MCP 的 Authorization 令牌 SHALL 来自 runner 的 registry 凭据，MUST NOT 落进 pack manifest、源码或 prompt 文本。

#### Scenario: MCP 令牌走 registry 凭据
- **WHEN** 一个 pack 声明的 MCP 被接入 worker 会话
- **THEN** 该 MCP 行的 Authorization 头来自 runner registry 凭据，pack manifest 内不含任何令牌

#### Scenario: MCP 不可达如实暴露
- **WHEN** pack 声明了 MCP 但令牌缺或服务不可达
- **THEN** worker 起得来，prompt 如实标注该 MCP 可能不可用，不假装工具可用、不伪造结果

### Requirement: facet chat 的 ACP 会话真注入已物化的上下文

`facet chat --harness acp --pack` SHALL 把已物化到磁盘的 system prompt 与 pack 声明的 MCP 作为 ACP 会话的注入（`systemPrompt.append` + `mcpServers`），而不是只落盘不接入；pack 声明 MCP 时不得再给出"本次本地会话未接入 MCP"的提示。

#### Scenario: chat 带 pack 真接到 MCP
- **WHEN** 用户 `facet chat --harness acp --pack <ref>` 且该 pack 声明了 MCP
- **THEN** ACP 会话的 `session/new` 携带该 pack 的 persona 追加与 MCP 行，session 内可使用这些 MCP 工具
