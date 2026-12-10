# Proposal

## Why

每个服务的后台页面（列表、增删改查、仪表盘）目前都**从零手写**：加载态、错误态、空态、筛选、分页、删除确认、乐观更新——这些「范式代码」在壹座 `paas/web` 里已重复 29 处加载状态、127 处 `fetch("/api` 调用，谦面市场和萬星也在重写同一套东西。没有共享的「页面级零件」，agent 每次都要从头写页面，慢、不一致、bug 易漏。

已有先例 `@finddatatechnology/chat-kit`（聊天窗口零件包）证明：**独立 npm 公共包 + CSS 变量注入外观 + 只 peer 依赖 React**，可以被多个不同技术栈服务（React 18/19、Tailwind 3/4、Astro）真实消费。把这个已验证模式从「聊天窗口」扩展到「工作界面」是下一步自然落点。

## What Changes

- **新建 `facet-components`**：一个独立 npm 公共包（`@finddatatechnology/facet-components`），发布到 npm，MIT 许可，仅 peer 依赖 React。
- **六件范式零件**（每件 = 源码 + 机器可读 JSON Schema + 给 agent 的说明书 + 行为测试）：
  1. `DataTable` —— 服务端分页/排序/筛选/行操作/批量操作/虚拟化可选
  2. `MasterDetail` —— 列表 + 详情抽屉/详情页（最常见 CRUD 形）
  3. `FormDialog` —— 声明式字段 → 增/改表单（Zod 校验 + 乐观提交）
  4. `FilterBar` —— 声明式筛选器，自动双向同步 URL query
  5. `KPIRow` + `DashboardGrid` —— 指标卡行 + 响应式仪表盘网格
  6. `States` + `ActionMenu` —— 空/加载/错误/确认 四态标准件 + 行内/批量操作菜单（危险操作强制二次确认）
- **三层数据钩子**（零依赖，不引入 TanStack Query）：`useResource`（取数/加载/错误/重取/乐观更新）、`useServerTable`（服务端分页排序）、`useFilterSync`（筛选↔URL 同步）。
- **外观模式**：语义 class + CSS 变量；各站点注入自己的色值/圆角/字体，组件本体**零视觉强制**，复用 `web-design-primitives` 规范。
- **Agent 契约层**：每件零件产出 `schema/*.schema.json`（机器可读输入契约）+ `docs/for-agents/*.md`（能做/禁止做/硬纪律），配套 `facet-components` skill 让任何 agent 读完即会用。
- **真实迁移验收**：壹座 `paas/web`、谦面 `fd-mcp-registry/frontend`、萬星 `fd-wanxing/wanxing-web` 各挑 1 个真实 CRUD 页面用零件箱重写，删掉旧代码行数作为硬证据。

## Capabilities

### New Capabilities

- `facet-components/data-table`: 服务端分页/排序/筛选/行操作/批量操作的标准表格零件
- `facet-components/master-detail`: 列表 + 详情抽屉/详情页的标准 CRUD 形零件
- `facet-components/form-dialog`: 声明式字段生成的增/改表单零件
- `facet-components/filter-bar`: 声明式筛选器、自动 URL 同步零件
- `facet-components/dashboard-grid`: 指标卡 + 响应式仪表盘网格零件
- `facet-components/ui-states`: 空/加载/错误/确认 四态 + 行内/批量操作菜单零件
- `facet-components/data-hooks`: 零依赖数据钩子
- `facet-components/agent-contracts`: 机器可读 Schema + agent 说明书
- `facet-components/package`: 独立 npm 包发布、版本、peer 依赖、CSS 变量外观注入契约

### Modified Capabilities

- `web-design-primitives`: 复用既有「原语引用不 fork / CSS 变量注入 / 双态同源」规范，作为外观层基准
- `web-shell-kit`: 复用「源码随宿主出货 / 不假定宿主路由」原则，作为分发模式基准

## Impact

- **代码新增**：`paas/packages/facet-components/` 完整包源码（按 `chat-kit` 结构）；`paas/web`、`fd-mcp-registry/frontend`、`fd-wanxing/wanxing-web` 各重写 1 个真实页面
- **发布流程**：`fd-coding-upload-pypi` 同类技能 → 新增 `fd-coding-upload-npm`（或复用现有 npm 发布通道）；版本按语义化，tag `v*` 触发 GitHub Actions 发布
- **依赖**：仅 `peerDependencies: { react: ">=18" }`；dev 依赖 TypeScript/Vite 测试工具链
- **消费方改动**：三个服务各加一行 `npm install @finddatatechnology/facet-components`，在入口 CSS 注入变量即可换皮
- **Agent 技能**：新增 `facet-components` skill（放在 `.claude/skills/`），agent 读取即知如何组装页面
- **规范闸**：`fd-build-channel` 增加包版本一致性检查；`web-design-primitives` 闸复用判「未 fork 原语」