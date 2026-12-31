---
lane: deep
stories:
  - us-surface-contract
  - us-fd-components-adopted
  - us-ui-import-gate
---

# Change: add-surface-contract

## Why

交互面没有所有权层，是这一批所有问题的根：`facet/web/vite.config.ts` 把 alias 指进 `../../web/src`，
FACET 的 24 个 tsx 全部借壹座源码；`contract/surfaces.json` 只有 settings / list / detail 三类，
workbench / dashboard / entry / object 在规范上不存在；`@ds` 契约与闸门住在仓外的
`.ds-tooling/ds`（独立 git 仓、无远端），两个前端的 vite/tsconfig 都没有它的别名，主链路 0 采用。
结果：任何一次产品内容大改，交互面都无法独立演进，只能两边一起动。

本 change 只做地基，不做界面：把表面契约补齐、把 FD components 与契约层变成仓内可依赖的东西、
把「界面实现只有一个入口」变成构建期能判死的闸门。

## Stories

- `us-surface-contract`：workbench / dashboard / entry / object 四类表面进入契约，越界组件有错误码
- `us-fd-components-adopted`：两个前端直接依赖 `@finddatatechnology/facet-components` 与仓内契约，
  FACET 不再 alias 壹座源码
- `us-ui-import-gate`：`import antd`、跨包 alias 业务源码、新增组件副本三类写法在构建期被拒并给修复建议

## What changes

### 1. 契约层进仓（唯一来源）

把独立仓 `.ds-tooling/ds` 以 subtree 方式迁入 `packages/ds`（保留历史；无远端，只能本地迁移），
作为契约 + 闸门的唯一来源；`packages/facet-components` 继续作为运行时组件包，**不复制** ds 的
contract JSON。若 subtree 因工作树状态受阻，退路是：`packages/ds-contract` 只 vendor
`contract/*.json` + `styles/ds.css` + `scripts/lint-*`，并由 `scripts/check-ds-contract-drift.mjs`
用 digest 对齐 `.ds-tooling/ds`，漂移即红（不允许"两份都说是真源"）。

### 2. 表面契约补齐

`packages/ds/contract/surfaces.json` 增四类：

| surface | 用途 | 允许组件（摘要） | 约束 |
|---|---|---|---|
| `workbench` | 人做事的场所 | Card/Stack/Text/Table/FilterBar/DashboardGrid/FormDialog/Tag/Button/Empty/Spinner/Tabs | 必须有动作区，动作必须绑定 ability |
| `dashboard` | 读数面 | Card/Stack/Text/DashboardGrid/KPIRow/DataTable/Empty/Spinner/Tag | 只读，动作仅允许 trigger + confirm |
| `entry` | 入口 / 市场 | Card/Stack/Text/Tag/Button/Select/Tabs/Empty | 不允许内联表单提交 |
| `object` | 对象详情 | Card/Stack/Text/Divider/Tag/Button/Tabs/Table | 与现有 `detail` 并存，`detail` 标记为 deprecated alias |

`maxRung` 与反模式清单同步补；`ds lint` 对越界组件报 `SURFACE_COMPONENT_NOT_ALLOWED`，
未知 surface 报 `SURFACE_UNKNOWN`（fail-closed）。

### 3. 两个前端直接依赖组件与契约

- `web/package.json` 已有 `@finddatatechnology/facet-components ^1.1.0`（保留并锁版本）；
- `facet/web/package.json` 新增同一依赖，vite/tsconfig 加 `@ds`（契约产物）与
  `@finddatatechnology/facet-components` 别名；
- `web/src/components/ui/*.tsx`（18 件）改为一行 re-export 到 facet-components 或 `@ds/blocks`，
  实现体删除；`page-shell` / `states-kit` / `status-pill` / `toast` / `confirm-dialog` /
  `route-skeleton` 作为组合件进 `@ds/blocks`；
- `facet/web/vite.config.ts` 删除 `WEB_SRC` 别名，facet 前端只依赖 `@platform/core`（纯逻辑）
  与上述组件包。首屏与一个详情页必须能渲染（构建期证明，不靠口头）。

### 4. 导入闸门

新增 `packages/ds/scripts/lint-imports.mjs`（`ds lint:imports`）：

| 违规 | 错误码 | 修复建议 |
|---|---|---|
| `import ... from "antd"` | `IMPORT_THIRD_PARTY_UI` | 改用 `@ds/atoms` 或 facet-components |
| `from "../../web/src/..."` 或跨包 alias | `IMPORT_CROSS_APP_SOURCE` | 抽到 facet-components / @platform/core |
| `components/ui/<x>.tsx` 含实现体 | `COMPONENT_COPY` | 改为一行 re-export |

接入 `package.json` 的 `verify` 链与 CI；用两个前端的真实代码跑负对照，要求零误报。

## Impact

- 受影响代码：`facet/web/vite.config.ts`、`facet/web/package.json`、`web/vite.config.ts`、
  `web/src/components/ui/*`、新增 `packages/ds`（迁移）、`scripts/`、CI 工作流。
- 不影响：后端路由、ability 注册表、看板生成器（后两批处理）。
- 风险：subtree 迁移会带来一次大 diff；退路（vendor + digest）已在上面写明。
- 验收命令：`npx ds verify --full`、`npx ds lint:imports`、两个前端 `npm run build`。
