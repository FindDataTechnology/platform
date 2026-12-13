---
name: facet-components
description: Use when building or changing any list/detail/form/filter/dashboard surface in the FindData web family, or when an agent must generate a facet-components configuration without guessing its API. Covers reading `schemas/capability-index.json`, loading one component schema + guide, writing config, and validating it. Also covers theming through `--fc-*` variables and the rule that hosts never fork a paradigm component.
metadata:
  version: 1.0.0
---

# facet-components 使用手册（给 agent）

包：`@finddatatechnology/facet-components` v1.0.0。零运行时依赖，React 是 peer，
外观只走 CSS 变量。

**包根 `<pkg>` 在哪**：在 paas 仓里是 `packages/facet-components/`；装进业务仓后是
`node_modules/@finddatatechnology/facet-components/`。下面所有路径都以 `<pkg>/` 开头。

## 0. 先读契约，不要凭记忆写 props

任何生成配置的动作之前：

```bash
cat <pkg>/schemas/capability-index.json
cat <pkg>/schemas/<component>.schema.json
cat <pkg>/docs/for-agents/<component>.md
```

`capability-index.json` 有 9 条（7 个组件 + KPIRow + TanStack 适配器），每条给
`schemaPath` / `guidePath` / `version`。只加载你要用的那一条，不要一次读全套。

## 1. 选组件的判断

| 需求 | 组件 | 不要用 |
|---|---|---|
| 资源列表（密钥/模型/服务/审计） | DataTable | 卡片画廊、树 |
| 列表 + 点开看/改一条 | MasterDetail | 详情是独立整页时用路由 |
| 新建/编辑弹窗 | FormDialog | 单个搜索框、多步向导 |
| 列表上方筛选 | FilterBar | 只有搜索框时用原生 input |
| 概览指标 + 多块面板 | KPIRow + DashboardGrid | 单个图表直接渲染 |
| 空/加载/错误/确认/行菜单/批量条 | ui-states | 整页 404/500 |
| 取数/分页排序/URL 状态 | data-hooks | 实时流、跨标签缓存 |

## 2. 生成配置的四步

1. **读 schema**：`required` 是硬门槛（DataTable 必须 `columns`；FormDialog 必须
   `title` + `fields`；FilterBar 必须 `filters`）。
2. **抄 `examples[0]`**（最小可跑），再按 guide 的 `Full config` 加字段。
3. **只加 schema 里有的键**：`additionalProperties: false`，多一个键就校验失败。
4. **校验**：单条配置用任意 2020-12 校验器，或在包内跑
   `npm run verify-schema-version`（同一套约束会跑所有 examples）。

配置里**不能出现函数**。`accessor` 写行字段名；`render` 不在 schema 里；回调写
成宿主注册名（如 `visibleWhen: "hasTls"`）或干脆省略，由宿主代码补。

## 3. 三条最容易犯的错

1. **column 用了函数** —— schema 只接受 `{key,header,accessor?: "字段名"}`。
2. **把 filter 的 type 写进 form field** —— filter 有 `multi-select`，field 没有；
   field 的类型是 `text|textarea|select|number|date|boolean|file|array`。
3. **改了 URL 参数名** —— FilterBar 的 `key` 就是 URL 参数名，改名等于让旧链接失效。

## 4. 主题

外观差异**只改变量**，不改组件源码、不写 `.fc-*` 选择器：

```css
:root { --fc-color-primary: #7c3aed; --fc-radius: 4px; }
[data-fc-theme="compact"] { --fc-table-header-padding-y: 6px; }
```

变量全集在 `<pkg>/src/styles.css`（按组件分块）；语义与用法见 `<pkg>/THEMING.md`。
缺变量是包的 bug——补变量，不要包一层覆盖类。

## 5. 验收命令（在包目录）

```bash
npm run typecheck
npm run test:logic     # node --test，纯逻辑
npm run test:dom       # vitest + jsdom，组件行为
npm run verify-zero-deps
npm run verify-schema-version
npm run bundle-budget  # 需要先 build
```

## 6. 改包时的硬规则

- 纯逻辑抽到独立模块（`cache`/`query`/`filter-sync`/`validate`/`layout`/`period`），
  组件只做组合；新增逻辑必须带 `test/logic`。
- 新变量必须同时进 `src/styles.css`，否则 `test/logic/theming.test.ts` 会红。
- 新 schema 字段必须同时更新 guide 对应小节与 `capability-index.json` 的版本。
- 零依赖是硬约束：`verify-zero-deps` 只允许 `react`/`react-dom`/相对导入。
