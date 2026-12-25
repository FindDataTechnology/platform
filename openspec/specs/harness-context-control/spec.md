# harness-context-control Specification

## Purpose
用户指出 Facet #/chat 的「harness 的适配、展示和模型选择、上下文控制」必须加强。现状实测： opencode 在 catalog 里声明 adapter: "acp"，但 acpArgs 缺失；localAcpSpawnSpec 直接拉起 opencode TUI， initialize 永不返回——显示「已安装」却连不上。 claude-code / codex 的 session/new 已经返回真实 configOptions（模型、思考力度等），opencode acp 同样返回真实模型列表；

## Requirements

### Requirement: ACP Harness 启动参数与握手元数据

`lib/harness-catalog.json` 中需要子命令的 ACP harness MUST 声明 `execute.acpArgs`（`opencode` 为 `["acp"]`）；
`localAcpSpawnSpec` MUST 按 catalog 透传。会话握手 MUST 捕获并持久化 `agentInfo`（name/title/version）、
规范化后的 `configOptions`（兼容旧版 `models` 归一为 model 配置项）与 `modes`，并把最近一次成功握手的
agentInfo/configOptions 写入 `<storeDir>/harness-meta.json`。
`GET /api/acp-chat/harnesses` MUST 优先返回该缓存中的真实 `modelOptions`/`configOptions`/`agentInfo`，无缓存时回退静态提示，不得编造选项。

#### Scenario: opencode 正确拉起 ACP

- **WHEN** 调用 `localAcpSpawnSpec("opencode", ...)` 并用它完成 ACP initialize / session/new
- **THEN** argv 包含 `acp` 子命令，握手返回 sessionId 与 configOptions

#### Scenario: 握手后展示真实模型列表

- **WHEN** 某 harness 完成一次 session/new 并返回 configOptions
- **THEN** 会话详情与 `GET /api/acp-chat/harnesses` 都带真实选项（value/name/description）和 agentInfo.version；模型下拉显示这些选项

### Requirement: 会话内实时切换模型与思考力度

当会话的 `configOptions` 包含 `category=model` 或 `category=thought_level` 的 select 配置项时，
`POST /api/acp-chat/sessions/:id/config` MUST 调用 ACP `session/set_config_option`（sessionId/configId/value）
并把返回/更新后的 configOptions、model、effort 持久化。前端切换 MUST NOT 新建会话或清空当前 turns。
不支持或非法值 MUST 返回具名错误（`CONFIG_OPTION_UNSUPPORTED` / `CONFIG_VALUE_INVALID`）且保留会话。

#### Scenario: 活动会话切换模型

- **WHEN** 用户在已有消息的会话中选择另一模型
- **THEN** 接口调用 session/set_config_option 成功，会话 id 与已有消息不变，session.model 与 configOptions.currentValue 更新；刷新后仍为新模型

#### Scenario: 不支持 config 的会话

- **WHEN** Agent 未返回 configOptions，用户尝试切换模型
- **THEN** 返回 `CONFIG_OPTION_UNSUPPORTED`，前端显示提示且不清空当前会话

### Requirement: 草稿选择的模型/思考在会话启动时生效

首轮握手 `session/new` 后，若记录中的 model/effort 与 Agent 当前值不同且值在 options 内，后端 MUST 调用
`session/set_config_option` 应用；记录中无 model 时 MUST 采用 Agent 当前值并写回 `record.model`。

#### Scenario: 草稿预选模型首轮生效

- **WHEN** 用户在草稿态选择某模型后发送第一条消息
- **THEN** Agent 收到 set_config_option 切到该模型；若 Agent 不支持则本轮返回明确错误而非假装使用

### Requirement: Harness 版本、模型与回合归属展示

头部状态徽标 MUST 在有 agentInfo.version 时显示 `<Harness> v<version> · 已连接`；
会话列表 MUST 显示 Harness 名与模型值；每轮 MUST 记录当时模型/思考到 turn，并在回合元信息展示。
旧会话/旧轮次缺字段时 MUST 正常渲染且不伪造数据。

#### Scenario: 多轮切换模型后回合可区分

- **WHEN** 同一会话第一轮用模型 A、切换后用模型 B 发第二轮
- **THEN** 第一轮记录/展示 A，第二轮记录/展示 B；会话列表展示当前模型 B

### Requirement: 上下文用量透明与阈值告警

前端 MUST 在会话有 used/size 时显示 `上下文 used / size · 百分比%` 与进度条，≥75% 警告色、≥90% 危险色；
只有 cost 时显示成本；完全未上报时显示「上下文未上报」。

#### Scenario: 上下文高占比告警

- **WHEN** usage_update 上报 used=9200, size=10000
- **THEN** 头部上下文 pill 显示 92% 且带危险状态样式；打开面板可看到 used/size/percentage/cost/updatedAt

### Requirement: 上下文控制：规则注入开关、压缩与新开上下文

`POST /api/acp-chat/sessions/:id/context` MUST 按会话持久化 `injectPublishedRules`（默认 true）；
关闭后 `runTurn` MUST NOT 注入已发布规则，重新开启恢复。前端上下文面板 MUST 提供开关；
仅当 activeCommands 声明 compact（或 /compact）且当前非运行中时「压缩上下文」可用，点击 MUST 发送 `/compact` 回合；
「新开上下文」MUST 保留当前 Harness/模型/思考/目录进入草稿。每个回合 MUST 记录并在 transcript 展示注入摘要（规则条数/@引用/附件）。

#### Scenario: 关闭规则注入

- **WHEN** 用户关闭某会话的「自动注入已发布规则」后发送消息
- **THEN** 发给 ACP 的 prompt 不包含【已发布规则】块，turn.contextMeta.publishedRules=0；重新开启后下一回合恢复注入

#### Scenario: 压缩上下文命令

- **WHEN** Agent 声明了 compact 命令且会话空闲，用户点击「压缩上下文」
- **THEN** 发送 `/compact` 命令回合并得到该 Harness 的响应；未声明 compact 时按钮禁用并给出说明
