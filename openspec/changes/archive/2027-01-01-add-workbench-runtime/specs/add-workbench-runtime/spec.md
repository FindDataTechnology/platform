# add-workbench-runtime Specification

## Purpose

让工作台与看板由一份可校验的 spec 描述，由 `<Workbench>` 映射到既有 `DashboardGrid` 渲染，widget 以
provider 注册并绑定 ability；同一份 spec 在 FACET 与壹座渲染一致。不新建组件库，不重写布局引擎。

## ADDED Requirements

### Requirement: workbench-spec/1 可校验

`packages/facet-components/spec/workbench-spec-1.schema.json` SHALL 定义 `workbench-spec/1`；
`ds workbench check <spec>` MUST 校验并给出结构化结果。每个 widget MUST 声明 `ability` + `op`；
`actions[]` MUST 声明 `gate`；内联渲染字段 MUST 被拒。

#### Scenario: 合法 spec 通过

- **WHEN** 运行 `npx ds workbench check examples/workbench/serious-text-board.json`
- **THEN** exit 0，输出解析出的 `surface`、group 数与 widget 数

#### Scenario: 缺 ability 或含内联渲染被拒

- **WHEN** 校验一份 widget 缺 `ability`／含 `render` 字段的 spec
- **THEN** exit 非零，错误码分别为 `WIDGET_ABILITY_REQUIRED` / `SPEC_INLINE_RENDER_FORBIDDEN`，消息含 widget id 与字段路径

#### Scenario: surface 专属字段越界

- **WHEN** 校验一份 `surface: dashboard` 却含 workbench 专属布局字段的 spec
- **THEN** 按 surface profile 拒绝，并说明该字段所属 surface

### Requirement: widget provider 注册表

`packages/facet-components` SHALL 提供 `timeline` / `status-grid` / `log-viewer` / `graph` /
`action-form` / `iframe` 六类 provider，每类复用 `ui-states` 三态；provider MUST NOT 自行发起请求。

#### Scenario: 六类 provider 有契约与三态用例

- **WHEN** 运行 facet-components 单测与 `npx ds verify --full`
- **THEN** exit 0；每个 provider 均有 loading/empty/error 三条用例，error 态带 `reason`

#### Scenario: 未注册来源的 iframe 被拒

- **WHEN** 渲染一个 url 未在 `spec.sources` 注册的 `iframe` widget
- **THEN** 报 `SOURCE_NOT_DECLARED` 且不发任何请求

### Requirement: Workbench 表面按 spec 装配

`<Workbench>` SHALL 按 `groups` 顺序渲染区块、按 `actions` 渲染动作区，并复用 `DashboardGrid` 的
布局与三态容器；未知 widget type MUST 渲染 `unsupported` 占位并上报，MUST NOT 静默丢弃。

#### Scenario: 结构与 spec 一致且无专属布局代码

- **WHEN** 在宿主渲染一份 spec
- **THEN** 产出 DOM 的分组/顺序与 spec 一致；页面代码 diff 中不出现该看板专属布局实现

#### Scenario: ability 缺失时局部失败、整页不崩

- **WHEN** spec 中某 widget 的 ability 在宿主不存在
- **THEN** 该 widget 显示「未接线 + ability id」，其余 widget 正常渲染，页面不抛错

### Requirement: 双宿主渲染一致

同一份 spec 在 FACET 与壹座 MUST 渲染出相同结构；差异仅允许导航外壳与本地化文案。

#### Scenario: 结构快照对比

- **WHEN** 运行 `node scripts/workbench-parity.mjs --spec serious-text-board`
- **THEN** exit 0；差异清单为空，或每项带登记理由；未实现的 widget 类型在两宿主均标 `unsupported` 并在报告中列出
