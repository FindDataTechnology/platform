# ability-service-face (delta)

## ADDED Requirements

### Requirement: Ability 可声明第五类交付面 service

`ability/1` SHALL 支持可选 `service` 交付面，含 `resourceProfile`（`device` / `data` / `batch`）、`endpoints[]`（逻辑名 + url + 凭据引用）、`tools[]`（工具名 + `allow` + 单次 quota）、`residency`、`dataBoundary`、`metering[]`。字段集合 SHALL 封闭，未知键 MUST 被拒绝。缺失 `service` 的 ability MUST 逐字节保持既有行为。

#### Scenario: 缺 service 的老能力不变
- **WHEN** 一个只有 contract/toolkit 的 ability 被挂载
- **THEN** 生成的挂载快照与工具面与引入 `service` 之前逐字节一致

#### Scenario: 未知资源画像被拒
- **WHEN** `service.resourceProfile` 取未定义值 `gpu`
- **THEN** 校验拒绝并点名该字段

### Requirement: 远端能力以端点注册表消费，不下发凭据

平台 SHALL 把 `service.endpoints[]` 写入宿主的 `ability-endpoints/1` 注册表（逻辑名 → url + 凭据引用），会话装配时生成对应 MCP 行。凭据 MUST 以引用形式解析（`headers` / `token` / `tokenEnv` / `headerEnv` 既有形态）；端点与凭据值 MUST NOT 出现在任何审计摘要或日志中。

#### Scenario: 本地注册即可调用
- **WHEN** 一个 `data` 型 ability 的端点在宿主注册表就位
- **THEN** 该宿主会话的 `session/new` 计划里出现对应 MCP 行，工具名与本地形态一致

#### Scenario: 摘要不泄密
- **WHEN** 导出注册表审计摘要
- **THEN** 摘要只含 `ok` / `source` / names / invalid，不含任何 url 凭据或 token 字面量

### Requirement: 资源画像决定失败语义与降级面

`heavy`（`device` / `data` / `batch`）在端不可达时 MUST `fail-closed` 并返回具名错误（如 `ability_service_unreachable`），MUST NOT 返回空结果或静默降级。`hybrid` 若声明 `degrade.local-fallback`，SHALL 降级到本地实现，且 MUST 列出被降级掉的工具名（`degradedTools`）并在会话上下文与契约摘要中可见。

#### Scenario: 重件断网明确失败
- **WHEN** `data` 型 ability 的端点不可达且无本地实现
- **THEN** 工具调用返回 `ability_service_unreachable`，不返回空结果

#### Scenario: 混合能力降级可追溯
- **WHEN** `hybrid` ability 降级到本地实现
- **THEN** 契约摘要含 `degradedTools` 列表，被降级工具在工具面中标为不可用

### Requirement: 数据型能力默认只出结果，不同步整库

`resourceProfile: data` 的 ability MUST 以查询式工具面暴露数据（计算在数据旁），MUST NOT 要求宿主下载或托管整库副本。`dataBoundary.export` 缺省为 `none`；取 `results-only` 时 SHALL 只允许导出结果集与口径/血缘摘要，MUST NOT 导出原始行。

#### Scenario: 本地无整库副本
- **WHEN** 一个 tens-of-GB 级 `data` 能力被本地 agent 使用
- **THEN** 宿主机上不存在该库的完整副本，调用只产生查询请求与结果

#### Scenario: 原始行不导出
- **WHEN** 调用方请求导出原始行而 `export: none`
- **THEN** 请求被拒绝并返回 `ability_export_forbidden`

### Requirement: 设备型能力只暴露窄工具面

`resourceProfile: device` 的 ability SHALL 只暴露声明过的窄工具（例如 `lease` / `act` / `screenshot`），MUST NOT 暴露任意命令执行或 shell 直通。每次租用 SHALL 受单次 quota 约束。

#### Scenario: 无 shell 直通
- **WHEN** agent 试图在 device 能力上执行任意命令
- **THEN** 工具面不存在该工具，调用被拒并记录契约事件

### Requirement: 远端与本地语义同形，差异如实标注

同一 ability 的本地与远端两种形态 SHALL 产生相同的工具名、`allowTools` 集合与失败码；差异 SHALL 只出现在 `transport`、时延、配额与 `dataBoundary` 字段，并在 parity 报告与部署面展示。

#### Scenario: 工具面一致
- **WHEN** 同一 ability 以 local 与 remote 两种来源挂载
- **THEN** 两次挂载的工具名集合与 `allowTools` 并集相同，差异只体现在 `transport` 字段
