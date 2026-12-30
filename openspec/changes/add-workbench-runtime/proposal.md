---
lane: deep
stories:
  - us-workbench-spec-schema
  - us-widget-kit
  - us-surface-renderer
  - us-dual-host-parity
---

# Change: add-workbench-runtime

## Why

`packages/facet-components` 已经把看板当声明：`DashboardGrid` 收 `DashboardWidget[]`（id / title /
component / span / refreshInterval / loading / error / empty / toolbar / testId），自带响应式列、
三态包装、周期选择与拖拽排序。缺口不在布局，而在三处：

1. widget 只能由**代码**声明（`component: ReactNode | (ctx) => ReactNode`），没有从数据加载的入口，
   所以 25 个看板各写一份 JSX 与取数；
2. widget 没有 `ability` 概念，取数与动作无法绑定能力、无法授权、无法计量；
3. 缺 workbench 表面（分组 + 动作区）与 6 类 widget（timeline / status-grid / log-viewer /
   graph / action-form / iframe）。

本 change 只补这三处，**不新建组件库、不重写 DashboardGrid**。

## Stories

- `us-workbench-spec-schema`：`workbench-spec/1` 成为可校验的声明格式（groups / widgets / actions / sources / freshness）
- `us-widget-kit`：6 类 widget 以 provider 形式注册，复用 ui-states 三态与既有 DataTable / FilterBar
- `us-surface-renderer`：`<Workbench>` 把 spec 映射到 DashboardGrid，页面不写布局
- `us-dual-host-parity`：同一份 spec 在 FACET 与壹座渲染一致，有结构级对比证据

## What changes

### 1. `workbench-spec/1`

`packages/facet-components/spec/workbench-spec-1.schema.json`（JSON Schema，`$id: workbench-spec/1`）：

```json
{
  "schema": "workbench-spec/1",
  "id": "serious-text-board",
  "surface": "dashboard",
  "domain": "serious-text",
  "title": { "zh": "识律 · 检索质量" },
  "groups": [{ "id": "quality", "title": { "zh": "检索质量" }, "widgets": [
    { "type": "metric", "id": "recall", "ability": "legal-retrieval", "op": "bench.recall", "args": {}, "gate": "dashboard.read" }
  ]}],
  "actions": [{ "id": "rerun", "ability": "legal-retrieval", "op": "bench.run", "gate": "dashboard.run", "confirm": true }],
  "sources": { "ops": "/api/solutions/serious-text/ops" },
  "freshness": { "ttlSec": 60 }
}
```

硬规则（校验器判，不靠人审）：

- 每个 widget MUST 有 `ability` + `op`；纯静态说明卡允许但必须 `static: true`（渲染带"静态"标记）；
- 每个 `actions[]` MUST 落到 ability 的 op 且有 `gate`；
- 禁止内联渲染字段（`render` / `html` / `script`），特殊渲染只能注册 provider；
- `surface` 决定允许的 widget 集合与布局字段（`dashboard` 不许 workbench 专属字段）。

### 2. provider 注册表

`packages/facet-components/src/spec/registry.ts`：`type → provider`，provider 收
`{ widget, data, state, callAbility }`，自己不发请求（数据由宿主注入）。一期 6 类：
`timeline` / `status-grid` / `log-viewer` / `graph` / `action-form` / `iframe`。
已存在的 KPI 与表格路径不改语义，通过 `metric` → KPIRow、`table` → DataTable 映射复用。

`iframe` 只允许 `sources` 中注册过的 url，未注册报 `SOURCE_NOT_DECLARED` 且不发请求。

### 3. `<Workbench>`

`packages/facet-components/src/workbench/index.tsx`：`groups` 逐组映射为一个 `DashboardGrid` 区块，
`actions` 渲染为动作区（每个按钮带 gate 与 confirm），注册表未知 type 渲染 `unsupported` 占位并上报，
ability 不存在时该 widget 渲染「未接线 + ability id」失败态，其余照常。

### 4. 双宿主一致证据

FACET（`facet/web`）与壹座（`web`）各挂一个 `/workbench/:specId` 路由读同一 spec 目录；
`scripts/workbench-parity.mjs` 抓两宿主的 widget 区 DOM 结构快照并 diff，差异只允许导航外壳与本地化文案，
其余每项必须显式登记理由，否则 exit 非零。

## Impact

- 新增：`packages/facet-components/spec/*`、`src/spec/*`、`src/workbench/*`、`packages/ds/scripts/workbench-check.mjs`、
  `scripts/workbench-parity.mjs`、两个宿主的 `/workbench/:specId` 路由。
- 不修改：`DashboardGrid` 的既有 props 与三态语义、后端路由（ability 由宿主客户端注入）。
- 依赖前一批：`add-surface-contract` 的 surface 契约与 `@ds`/facet-components 接线必须先落地。
- 验收：`ds workbench check`、provider 单测、`node scripts/workbench-parity.mjs`、三块样板截图。
