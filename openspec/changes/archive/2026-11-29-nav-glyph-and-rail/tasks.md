# Tasks

## 1. 字形契约与检查

- [x] 1.1 新增 `packages/core/src/lib/nav-glyphs.ts`，导出 `NAV_GLYPH_IDS`（slug → lucide id，含 `blueprints`），文件头注明它是字形标识而非面注册；验证：`node --test scripts/test-nav-glyphs.mjs` 能 import 到该导出。
- [x] 1.2 新增 `scripts/test-nav-glyphs.mjs`：对每个 `FACTORY_PRESETS` 预设（桌面与浏览器两种 facts）求可见 nav 集合，断言「人人有字形」「集合内不撞形」「不与 `sliders-horizontal`/`settings` 撞」；验证：在旧映射上运行该测试判红并指名撞车 slug（红证）。
- [x] 1.3 把 `web/src/components/Sidebar.tsx` 的 `NAV_ICONS` 改为「glyph id → lucide 组件」的本地表 + 按 core 的 `NAV_GLYPH_IDS` 取用；验证：`npm run --workspace @platform/web typecheck` 通过，且 1.2 的测试转绿。
- [x] 1.4 用设计文档的映射表替换字形（`agents→store`、`tuning→list-checks`、`fleets→users-round`、`machines→monitor-cog`、`fleet→laptop`、`channels→radio`、`zhiyu→headset`、`tasks→workflow`、`resources→folder-output`），确认每个 lucide 导出存在；验证：`node -e` 逐名检查 `lucide-react` 导出为真，typecheck 通过。

## 2. 折叠轨家族分段

- [x] 2.1 在折叠轨渲染循环中按 `NAV_FAMILIES` 在多成员家族之间插入 `role="separator"` 分隔线，带家族名的 `aria-label`/`title`，不拦截点击、不进焦点顺序；验证：折叠态截图/检查 DOM 出现四条分隔线，点击与悬停不改变折叠状态。
- [x] 2.2 补一条自动化断言（e2e 或既有 sidebar 测试）：折叠后分隔线数量等于多成员家族数，且单成员家族位置没有分隔线；验证：该断言在实现前红、实现后绿。
- [x] 2.3 更新 `docs/` 中若有的侧栏说明（无则跳过并记录），说明折叠态保留家族分组；验证：`grep -rl "图标轨\|icon rail" docs/*.md` 无侧栏说明，记为「无文档需要改」。

## 3. 验收

- [x] 3.1 本地跑受影响的单文件检查（`node --test scripts/test-nav-glyphs.mjs` 与修改过的 sidebar 测试）并附输出；全量交 CI，不在本机跑。
- [x] 3.2 在真机（egobrowser，demo.finddatatech.cloud，镜像 sha-c903bfd）展开与折叠各读一次：13 个可见条目字形依次为 inbox/message-square/book-open/folder-output/brain/store/list-checks/users-round/monitor-cog/square-kanban/workflow/layout-grid/radio/headset（两两不同，`channels=radio` ≠ `zhiyu=headset`，`tuning=list-checks` ≠ 工作台 `sliders-horizontal`）；折叠轨读出 4 条分隔线（Knowledge/Build/Run/Reach）。

## Workflow follow-up

- 依项目评审要求归档该变更。
- 归档后核对 `origin/main` 是否含该 archive 目录（OpenSpec archive 产物常忘记提交）。
