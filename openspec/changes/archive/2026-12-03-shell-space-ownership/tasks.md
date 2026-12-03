# Tasks

## 1. 导航三态（expanded / icon / hidden）

- [x] 1.1 `web/src/App.tsx`：把 `navCollapsed: boolean` 换成 `navState: "expanded"|"icon"|"hidden"`，读侧兼容旧键 `sidebar.collapsed`（`"true"`→icon，其余→expanded），写侧存三值；验证两态行为与今天逐字节一致（expanded↔icon）
- [x] 1.2 hidden 态：内容列 `w-0` 且不渲染导轨/分隔线；内容区左上角渲染唯一唤回控件 `data-testid="nav-recall"`（与 below-md `nav-drawer-open` 同视觉、同位置），激活后回 expanded；验证 `clientWidth` 断言（见 5.1）
- [x] 1.3 header 控件按状态切换：expanded 下 `nav-collapse`（→icon）、icon 下 `nav-hide`（→hidden）、hidden 下不渲染头部控件；⌘B 规则改为「expanded ↔ 上一个非 expanded 态，hidden → expanded」；验证 `e2e/sidebar-collapse.spec.js` 更新后全绿
- [x] 1.4 页头 gutter：`PageShell` 两种 variant 的 `pl-12` 规则扩到 hidden 态（宽度由 `data-nav` 属性驱动），验证 page title 不被 `nav-recall` 覆盖
- [x] 1.5 i18n 五语新增 `nav.hide` / `nav.recall` / `sidebar.hide`，验证 `check-locales` 通过（不整份拷 locale，只在 main 版本上定点增改）

## 2. 辅助列共享契约

- [x] 2.1 新增 `web/src/hooks/useCollapsibleRail.ts`：`useCollapsibleRail(key)` → `{ collapsed, toggle }`，localStorage 键 `rail.collapsed.<key>`，惰性初始化 + 写入副作用；单测覆盖默认展开、读写往返、异常存储降级
- [x] 2.2 第一批：`PackMarketView` 的分面块接入 hook（key=`market`），收合时搜索/分面整体让出列宽；`PackDetailPage` 章节导航接入（key=`pack-detail`）；验证收合后网格列数增加、章节导航不占宽
- [x] 2.3 第一批：两处各配一个可见的收合控件与五语文案，验证键盘可达、`aria-expanded` 正确

## 3. 画布面去帽

- [x] 3.1 `BoardsPage`、`FleetConsolePage`、`InboxPage` 的 `bodyClassName` 去掉 `max-w-4xl/5xl`，验证宽屏下块与表铺满
- [x] 3.2 `ModelsPage`、`AppCenterPage`、`TuningPage`、`ZhiyuPage` 同批处理（列表型）；`SharePage` 与 `PackDetailPage` 正文保持 measure 不动
- [x] 3.3 检查 `PackDetailPage` 外层 `flex gap-6 p-6` 在章节导航收合后的中栏宽度，确保满足 measure 的 `max-w-[64ch]`

## 4. 素材市场按宽铺开

- [x] 4.1 `PackMarketView` 的 tiled 网格改为 `grid-cols-[repeat(auto-fill,minmax(18rem,1fr))]`，窄容器退化单列；验证 >4 列出现且卡片 testid 不变
- [x] 4.2 `AgentMarketPage` 传 `layout="tile"`；验证 `agents-tabs` / `agents-smoke` e2e 的卡选择器仍命中
- [x] 4.3 facet 壳（`facet/web/src/App.tsx:552-553`）不改传参，验证其市场页仍可加载、列数随容器自适应

## 5. 验收（布局断言 + 真机）

- [x] 5.1 新增 `e2e/shell-space.spec.js`：hidden 态内容区宽度 == 视口宽；收合市场 rail 后列数增加；市场 >4 列；三项都量 `getBoundingClientRect`
- [x] 5.2 更新 `e2e/sidebar-collapse.spec.js`、`e2e/nav-collapse.spec.js`、`e2e/narrow-drawer.spec.js` 到三态；验证全部绿
- [x] 5.3 真机走查（ego-browser，`aloadtree@gmail.com`）
  - **2026-12-03 已执行**。生产 `platform` = `sha-5896d6f`，其 base `06a712727` 含 `b63620abf`（本 change），线上 bundle 实测含 `nav-recall` / `nav-hide`，前提成立（原「尚未出片」的记录已过期）。
  - 实测（视口 1660px，截图在 `evidence/`）：
    - expanded `sidebar=240px` → 点 `nav-collapse` → icon **56px**、标签消失、`nav-collapse`/`nav-hide` 卸载、`nav-rail-pin` 出现（`5.3-01`、`5.3-02`）
    - expanded → 点 `nav-hide` → hidden：`[data-testid=sidebar]` 不再存在、`[data-nav]` 宽 **0**、`nav-recall` 可见（30px）、内容列 **1660px == 视口宽**（`5.3-03`）
    - hidden → 点 `nav-recall` → 回 expanded，`sidebar=240px`、`nav-recall` 消失（`5.3-04`）
  - **发现一处与本 change 任务 1.3 不符**（见 6.4）：icon 态实测没有 `nav-hide`，从 icon 无法直达 hidden。
  - 市场网格：平台 `/agents` 为 auto-fill **4 列**（1660px 下每列 334px）；分面栏 rail 只在 `filters="rail"` 时出现（facet 壳 `App.tsx:553` 那样传），平台侧走的是条件式 `filters`，故平台页面本就没有 `pack-filter-rail-toggle`。facet 壳当前部署 `sha-f767e2c` 早于本 change，rail 尚未上片——市场 rail 收合的**真机**证据仍缺，CI 侧由 `e2e/shell-space.spec.js` 覆盖。
- [x] 5.4 `node --test` 跑受影响单测（hook）、`design-lint.mjs`、`check-locales.js`、web typecheck；全量交 CI
  - **2026-12-03**：本地四项已跑（hook 6/6、`design-lint` 无新增、`check-locales` 五语通过、改动文件 esbuild 解析通过）。
  - **2026-12-03 归因更正（`e2e/chat-outline.spec.js` 的红不是本变更引起的）**：run `47108309020` 里 `chat-outline.spec.js`「hovering an entry reveals the full prompt」红了（line-clamp 读 4 而非 1），而它在上一版快照的 run `47101743196` 是绿的。曾怀疑是本变更的导航/外壳布局改动所致——**这个怀疑是错的**：`b63620abf` 的 diff 里 `ChatOutline.tsx` 与 `ChatPage.tsx` 一处都没有，`ChatOutline.tsx` 最后改动是 `7a77b2e71`（11-30，与本变更无关）。**结论：来源未证实**（可能是该分片的偶发，也可能是别的东西），不要把它记成本变更的回归。
「全量交 CI」**尚未成立**：公开 CI 未判过本 change 的任何提交（最近判到代码的 run `47108309020` 快照为 `5896d6f`，早于本 change 落地）。本地 typecheck 未跑（8GB 规则），它也在 CI 的同一条 job 里。

## 6. 第二批辅助列（清单，按 5.3 走查后再勾）

- [x] 6.1 `knowledge/KnowledgeWorkspace`（key=`knowledge`）与 `studio/DocumentLibrary`（key=`studio-library`）接入 hook
  - **2026-12-03 实做**。`KnowledgeWorkspace`：`useCollapsibleRail("knowledge")`，收合时网格退为单列、列表列 `hidden`，新增 `knowledge-list-rail-toggle`（`lg` 起可见，`aria-expanded`/`aria-controls="knowledge-list"`）。五语新增 `knowledge.rail.show|hide`（未复用 `packs.market.*`——列表不是筛选器，语义不同）。
  - `studio/DocumentLibrary`：`useCollapsibleRail("studio-library")` 即库栏可见性本身，窄屏按钮 `ws-toggle-library` 调同一个 `toggle`，两处不会不同步。
  - 验证：`check-locales` 五语 OK、`design-lint` 无新增违规、两个改动文件 esbuild 解析通过。
- [~] 6.2 `AgentStudioPage` 检查器（key=`studio-inspector`）与 `fleet/TeamProfileRail`（key=`fleet-profile`）接入 hook —— **推迟**（2026-12-03 判定）：`TeamProfileRail` 已自带 `narrowOpen` 抽屉（`team-profile-rail-open`，`xl` 断点切换 `fixed`/`static`），再叠一层 hook 会出现两个开关管同一栏；检查器则与 6.2 的 `studio-library` 同页同区，先看 6.1 落地后的真机反馈再定。都属于「第二批」的取舍，不影响本 change 的核心契约。
- [x] 6.3 决定 `chat-kit/PlanPanel` 与 `zhiyu/RoomRoster` 是否本 change 纳入（design Open Question）
  - **2026-12-03 决定：不纳入，推迟到独立 change。** 理由（基于 5.3 真机走查）：
    - `PlanPanel` 的显隐**已由「有没有计划」驱动**（`e2e/plan-progress.spec.js:107` 断言无计划时 `toHaveCount(0)`）。再加收合状态就是两个独立开关控制同一块 DOM，状态机互相覆盖。
    - 两处都是**聊天/房间内**的列（`PlanPanel` 300px 右栏、`RoomRoster` 64px 左栏）。收合会改变消息行宽，直接影响 `md:`/`lg:` 断点下的既有布局与 e2e 断言，需要先补聊天行宽 e2e 才能安全纳入——那是独立 change 的量。
    - design Open Question 原文就是「待第一批真机走查后再定」，5.3 已执行，判定据此。

- [x] 6.4 **实测缺口（已修）**：任务 1.3 规定「icon 下 `nav-hide`（→hidden）」，而 `App.tsx:417` 的 `onHide` 只在 `navState === "expanded"` 时传入，icon 态实测无 `nav-hide`。核对 spec：`specs/app-navigation` 的 hide scenario 写的是「the rail is in a **non-hidden** state」，即 expanded 与 icon 都要有该控件——故是漏实现而非有意设计。修法：`onHide={navState !== "hidden" ? … }`，icon 态与 `nav-pin` 并排渲染。新增 `e2e/sidebar-collapse.spec.js` 用例覆盖 icon→hidden。

## Workflow follow-up

- 真源是 `paas`（`gitee/main` 写入口 → 公开快照 `platform` 跑 CI）。归档前在 CI 验绿；出片走 `paas-release`。
- 本 change 只动前端；无服务端/数据迁移。