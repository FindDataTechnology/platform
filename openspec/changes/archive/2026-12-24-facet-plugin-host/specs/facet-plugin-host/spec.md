# Spec Delta

## Purpose

定义 facet 能力层插件宿主的完整契约：插件包格式（facetPlugin 段）、装载/启停/列表、路由命名空间隔离、执行适配器插件化、装/卸/启停审计——使「同一核心 + 插件清单」从架构图变成可执行结构。

## ADDED Requirements

### Requirement: 插件包格式

pack manifest SHALL 支持 `facetPlugin` 段：`{ id, provides: { routes?: string[], surfaces?: string[], exec?: string[] }, contributes: ("skill"|"ui"|"service")[], requires: { core: string } }`。校验 SHALL 复用 `lib/plugin-contribution-spec.js` 的贡献类纪律：`tool` 贡献 MUST 继续被拒（理由与既有一致：无具名工具闸）；`routes` 与 `surfaces` SHALL 使用 `/<pluginId>/` 前缀命名空间；`requires.core` SHALL 为 semver 范围。

#### Scenario: 合法插件声明

- **WHEN** manifest 声明 `facetPlugin: { id: "audit", provides: { routes: ["/audit/*"], surfaces: ["audit"] }, contributes: ["service"], requires: { core: ">=0.5" } }`
- **THEN** 校验通过；装载后路由挂 `/audit/*`

#### Scenario: 无前缀或越界声明即红

- **WHEN** 插件声明 `routes: ["/api/tide"]`（无自身前缀、与核心路由冲突）
- **THEN** 校验非零退出并指名冲突

#### Scenario: tool 贡献仍被拒

- **WHEN** 插件声明 `contributes: ["tool"]`
- **THEN** 校验拒绝（沿用既有 FORBIDDEN_CONTRIBUTIONS 理由）

### Requirement: 宿主装载与启停

facet-core SHALL 提供 `plugin add|remove|list|enable|disable` 命令与对应只读 API 面；装载流程 SHALL 为「校验声明 → 落盘（pack-store 既有纪律）→ 注册路由组 → 记录事件」；启停 SHALL 不要求进程重启的前提下热生效（路由组挂/摘）；`remove` SHALL 先 disable 再删资产；失败 SHALL 回滚到装载前状态（不留下半装插件）。

#### Scenario: 装载即生效

- **WHEN** `plugin add <packRef>` 一个未装插件
- **THEN** 其路由立即可达（无需重启），`plugin list` 含之

#### Scenario: 禁用即摘面

- **WHEN** `plugin disable audit`
- **THEN** `/audit/*` 及其 surface 立即不可达；`plugin list` 标 disabled；再次 enable 后恢复

#### Scenario: 半装回滚

- **WHEN** 装载在校验通过后的落盘阶段失败
- **THEN** 资产与注册表回滚，`plugin list` 无该插件，错误完整报出

### Requirement: 核心与插件的边界

核心内置路由 SHALL NOT 被插件覆盖；插件 MUST NOT 直接读核心私有存储（经宿主注入的窄接口）；核心 MUST NOT import 任何插件的实现代码（只经注册表持有的接口函数）；插件的卸载 MUST NOT 使核心崩溃（所有插件引用在宿主侧持有并可空）。

#### Scenario: 覆盖核心路由被拒

- **WHEN** 插件试图注册 `/api/packs`（核心路由）
- **THEN** 装载拒绝并指名

#### Scenario: 卸载后核心健康

- **WHEN** 卸载任意插件后访问核心全部路由
- **THEN** 核心路由行为不变（回归哨兵绿）

### Requirement: 执行适配器即插件

执行适配器（local-spawn、k8s）SHALL 各自作为插件注册（`provides.exec`），既挂在 facet-kernel 的 harness 路由下；核心 SHALL 只持适配器接口，MUST NOT 内置任一执行形态。单机与集群的执行差异 SHALL 借此表达，MUST NOT 表现为核心内的功能级分支。

#### Scenario: 两宿主同核心

- **WHEN** 本地装 `exec-local`、集群装 `exec-k8s`，核心同一 git tag
- **THEN** 两处核心产物一致（同 tag 同 sha）；执行行为差异经适配器插件体现

### Requirement: 装/卸/启停审计

插件的每一次 add/remove/enable/disable SHALL 记录事件（时间、操作者、插件 id、声明哈希）进既有台账模式；审计视图 SHALL 可列全量插件事件史；MUST NOT 存在无事件记录的装载路径。

#### Scenario: 事件可查

- **WHEN** 完成一次 add + 一次 disable
- **THEN** 审计记录两条事件，字段齐备

### Requirement: 首个实例——tide dashboard 插件化

tide dashboard（pack-native-dashboards 的首个 pack dashboard）SHALL 被提升为第一个插件（`id: tide-dashboard`，`provides.surfaces: ["tide-dashboard"]`），作为本能力的参考实现与验收对象：从 pack `dashboard` 段装载 → 出现在插件列表 → 经三通道（standalone/facet embedded/壹座 external-service）可达且行为不变。

#### Scenario: 参考实现全链

- **WHEN** 安装 tide-coding-fleet pack 后 `plugin list`
- **THEN** 含 tide-dashboard；三通道各打开一次功能一致
