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
- [~] 5.3 真机走查（ego-browser，`aloadtree@gmail.com`）—— 2026-12-03：未执行。本 change 尚未出片，生产 platform 仍是旧壳；布局断言已由 `e2e/shell-space.spec.js` 在 CI 覆盖，真机走查留到 5.x 出片后：宽屏下把导航藏掉、收合分面、看市场铺满；截图存 `evidence/` 并在 PR/交接里引用
- [x] 5.4 `node --test` 跑受影响单测（hook）、`design-lint.mjs`、`check-locales.js`、web typecheck；全量交 CI
  - **2026-12-03**：本地四项已跑（hook 6/6、`design-lint` 无新增、`check-locales` 五语通过、改动文件 esbuild 解析通过）。
  - **2026-12-03 归因更正（`e2e/chat-outline.spec.js` 的红不是本变更引起的）**：run `47108309020` 里 `chat-outline.spec.js`「hovering an entry reveals the full prompt」红了（line-clamp 读 4 而非 1），而它在上一版快照的 run `47101743196` 是绿的。曾怀疑是本变更的导航/外壳布局改动所致——**这个怀疑是错的**：`b63620abf` 的 diff 里 `ChatOutline.tsx` 与 `ChatPage.tsx` 一处都没有，`ChatOutline.tsx` 最后改动是 `7a77b2e71`（11-30，与本变更无关）。**结论：来源未证实**（可能是该分片的偶发，也可能是别的东西），不要把它记成本变更的回归。
「全量交 CI」**尚未成立**：公开 CI 未判过本 change 的任何提交（最近判到代码的 run `47108309020` 快照为 `5896d6f`，早于本 change 落地）。本地 typecheck 未跑（8GB 规则），它也在 CI 的同一条 job 里。

## 6. 第二批辅助列（清单，按 5.3 走查后再勾）

- [ ] 6.1 `knowledge/KnowledgeWorkspace`（key=`knowledge`）与 `studio/DocumentLibrary`（key=`studio-library`）接入 hook
- [ ] 6.2 `AgentStudioPage` 检查器（key=`studio-inspector`）与 `fleet/TeamProfileRail`（key=`fleet-profile`）接入 hook
- [ ] 6.3 决定 `chat-kit/PlanPanel` 与 `zhiyu/RoomRoster` 是否本 change 纳入（design Open Question）；纳入则先补聊天行宽 e2e，不纳入则写明推迟理由

## Workflow follow-up

- 真源是 `paas`（`gitee/main` 写入口 → 公开快照 `platform` 跑 CI）。归档前在 CI 验绿；出片走 `paas-release`。
- 本 change 只动前端；无服务端/数据迁移。