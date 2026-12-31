---
lane: deep
stories:
  - us-component-registry
  - us-surface-budget
---

# Change: add-component-registry

## Why

`packages/facet-components` 的 pattern 层够用，但供给没有归口：图表只在壹座（`echarts ^6.1.0`），FACET 只有
手写 `dashboard-grid/sparkline.ts`；语法高亮壹座用 `shiki`、FACET 用 `prismjs`；`cva / clsx /
tailwind-merge / lucide-react` 两个 app 各装一份；`@base-ui/react` 在两 app 与 facet-components 三处。
没有任何机制阻止下一次"再装一个库"，也没有任何体积预算——`echarts` 全量单包约 373.6 KB gzip，
一旦被同步入口引入就是每个表面都背。

本 change 只做治理与预算：**登记表 + 单运行时闸门 + 四表面体积预算**。适配器本身在
`add-domain-adapters`，两个 change 共用同一张登记表。

## Stories

`us-component-registry`、`us-surface-budget`

## What changes

### 1. 登记表 `packages/facet-components/registry/components.json`

每条：`id / layer(L1-L3) / source{package,version} / license / gzipKB / measuredAt / wrapper / owner /
replaces[]`。落盘即真相：import 未登记包 = 违规。

L1 原语：`@base-ui/react`。L2 pattern：现有 5 个（DataTable / MasterDetail / FormDialog / FilterBar /
DashboardGrid）+ KPIRow + ui-states + data-hooks。L3 适配器：图表 / 图 / 编辑器 / 语法高亮 / Markdown /
拖拽 / 命令面板 / 日期 / 对话面。

### 2. 单运行时闸门 `scripts/check-component-registry.mjs`

- `UNREGISTERED_DEPENDENCY`：源文件 import 了不在登记表里的包（内置 allowlist：react / react-dom / 类型包）；
- `DUPLICATE_RUNTIME`：同一 `replaces` 组出现两个包，或同一包出现两个版本（读两份 lockfile 的 resolved 版本）；
- `MISSING_REGISTRY_FIELD`：登记项字段不全或 `measuredAt` 超过 180 天未复测；
- 支持 `--json`，可被 sprint 验收与 CI 直接调用。

### 3. 体积预算 `scripts/check-surface-budget.mjs`

读两个前端的 vite `build.manifest` 与 esbuild metafile，按表面聚合 gzip：
`entry ≤ 180KB`、`dashboard ≤ 260KB`、`workbench ≤ 320KB`、`chat ≤ 300KB`。
超预算 → `BUDGET_EXCEEDED` 并给 top-5 贡献模块；大件被同步 import → `HEAVY_DEP_SYNC_IMPORT`
（名单：echarts / @xyflow/react / codemirror / xterm / assistant-ui）。

### 4. 接入

两个前端的 `npm run build` 后追加预算检查；`packages/facet-components` 加 `npm run registry:check`；
Tide 的 `ci` 与 sprint 验收各挂一次。

## Impact

- 新增：`registry/components.json`、`scripts/check-component-registry.mjs`、`scripts/check-surface-budget.mjs`、
  两份单测（闸门与预算），两个前端 package.json 的脚本各加一行。
- 不改：组件 props、后端接口、既有页面结构。
- 后续：`add-domain-adapters` 的每个适配器必须先在登记表登记，否则闸门红。
- 验收：`node scripts/check-component-registry.mjs`、`node scripts/check-surface-budget.mjs`、两条负对照单测。
