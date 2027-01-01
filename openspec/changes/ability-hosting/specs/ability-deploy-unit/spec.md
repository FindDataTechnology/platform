# ability-deploy-unit (delta)

## ADDED Requirements

### Requirement: 宿主能力档案是部署选址的唯一依据

系统 SHALL 支持 `ability-host-profile/1`：宿主自报 `mountModes`、`isolation`、`egress`、`warmPool`、`redundancy`、`channelRouting`、`releaseLag`。字段集合 SHALL 封闭，未知键 MUST 被拒绝；缺失字段 SHALL 按「不支持」解释，MUST NOT 由其它字段推断。

#### Scenario: 缺声明即不支持
- **WHEN** 某宿主未声明 `redundancy`
- **THEN** 档案与部署面呈现 `redundancy: none`，且 SLA 判定不得据此承诺多机冗余

#### Scenario: 未知键拒绝
- **WHEN** 宿主档案含未定义字段 `gpuPool`
- **THEN** 校验拒绝并点名该字段

### Requirement: 部署单元携带 facet 校验戳

`ability-deployment/1` SHALL 至少包含 `tenant`、`abilityRef`、`hostProfile`、`mode`（`attached` / `standalone`）、`resources`、`policy`、`stamp`。`stamp` SHALL 含 `digest`、`kernelVersion`、`facetValidatedAt`。运行时 MUST 拒绝无戳或戳不符的单元，并具名不符项。

#### Scenario: 内核版本不符即拒跑
- **WHEN** 单元戳的 `kernelVersion` 与宿主实际内核版本不一致
- **THEN** 拒绝启动该单元，错误码 `ability_kernel_mismatch`

#### Scenario: 无戳单元被拒
- **WHEN** 运行面收到一个缺少 `facetValidatedAt` 的单元
- **THEN** 拒绝并指出缺失字段

### Requirement: 两层边界不因 Ability 部署而移动

Ability 的版本、通道、生命周期与 RBAC 真相 SHALL 只在 facet；运行面 SHALL 只持运行单元与计量记录，MUST NOT 持有策展与版本真相。运行面 MUST NOT 解析 `ability/1` 的业务字段。

#### Scenario: 版本真相单点
- **WHEN** 查询某 ability 的当前 stable 版本
- **THEN** 答案来自 facet 注册表，运行面只回带运行状态与用量

### Requirement: 两种部署模式语义分离

`attached` 模式 SHALL 让 ability 随客户 agent 同宿主运行；`standalone` 模式 SHALL 把 ability 作为共享服务供多租户 agent 调用。两种模式 MUST 复用同一解析内核与同一挂载语义，差异只在调用路径与鉴权/配额。

#### Scenario: 同能力同语义
- **WHEN** 同一 ability 分别以 attached 与 standalone 部署
- **THEN** 两者解析出的 `ability-mount/1` 语义项（digest、工具面、契约结论）一致

### Requirement: agent 侧语法与失败语义不变

部署面 SHALL 保持 `abilityRefs` 语法不变；`ability/1` MUST NOT 新增必填字段；旧 ability（无 `endpoint`）MUST 继续走既有兜底。契约不满足时 MUST 不打开会话并返回 `ABILITY_CONTRACT_VIOLATION`，云本地一致。

#### Scenario: 旧能力形态继续可用
- **WHEN** 一个只有 `registryName + allowTools`、无 `endpoint` 的 ability 被部署
- **THEN** 走市场目录端点兜底，行为与部署到本地一致

#### Scenario: 契约不满足不降级
- **WHEN** 单元声明的 required MCP 在宿主不可解析
- **THEN** 不打开会话，返回 `ABILITY_CONTRACT_VIOLATION` 并记录契约事件
