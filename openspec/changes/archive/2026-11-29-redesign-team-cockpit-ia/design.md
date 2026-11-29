# Design

## Context

见 `proposal.md` 的 Why。实现相关的现状约束：

- 驾驶舱唯一宿主是 `web/src/pages/FleetsPage.tsx`（约 2.4k 行），画布 `FleetCanvas` 懒载；右栏所需的面板组件全部已存在：`FleetCapabilityPanel`、`FleetCredentialPack`、`FleetGeneralView`、`FleetRoleTrail`、`MemoryDrawer`、`FleetConfigBar`、`RunTimeline`、`InspectorDrawer`、`OwnerBoardStrip`。
- `agent-fleet-cockpit` 既有条款不可破：画布为主位、岗位动作内嵌检查器、结构视图降级保留、单队深钻与跨团队看板并存不合并、驾驶舱不引入新写路径。
- 既有 e2e（`e2e/fleets.spec.js`、`fleet-hub.spec.js`、`fleet-ops-canvas.spec.js`、`fleet-console.spec.js`）以 testid 断言；重排不得删除或改名既有 testid。
- 两个在途 change 同改此文件：`loading-state-sweep`（加载骨架）与 `copilot-per-surface`（页头副驾入口、空态 AI 起草）。本设计**保留**二者的产物。
- 五语 locale 必须齐备（`web/src/locales/{zh-CN,en,es,fr,ja}`）。

## Goals / Non-Goals

**Goals:**

- 用固定网格把驾驶舱的 11 块面板收进三个语义区，位置稳定、不再随新面板追加而下移。
- 团队级动作与岗位级动作在视觉层与交互层都分开。
- 右栏三节可独立取数与降级，任何一节失败不连坐画布。
- 重排对既有测试可迁移（保留 testid），对窄屏可用（画布不丢）。

**Non-Goals:**

- 不改画布布局算法、节点样式、边动效。
- 不改任何 REST 端点、WS 事件、写路径与校验。
- 不改综合看板/管理/经营/目录四视图。
- 不把右栏做成可自由拖拽的仪表盘（不做用户自定义布局）。

## Decisions

### D1 固定三段式用 CSS Grid 的命名区域，不用 Tab 或手风琴

```text
cockpit (grid, rows: auto 1fr auto; cols: 1fr 320px)
+---------------------------------------------------------------+
| header        (row 1, col 1/-1)                                |
+-------------------------------------------+-------------------+
| main  (canvas + 内联横幅)                  | rail  (可折叠)     |
+-------------------------------------------+-------------------+
| footer        (回合/报数, 默认折叠)                             |
+---------------------------------------------------------------+
```

理由：Tab 会隐藏「共有资源」这一用户明确关心的内容；手风琴会回到"看不清全貌"。固定网格让三段在任意状态下都有位置。右栏宽度用 CSS 变量（`--team-rail-width`），窄屏时该列宽归零、rail 转为抽屉。

### D2 右栏 = 新壳 `TeamProfileRail` 组合既有面板，不重写面板

`TeamProfileRail` 只负责三节的标题、折叠、取数边界与降级 UI；每个节内部直接渲染既有组件：

- 结构：结构视图树（既有 `fleets-tree` 区）+ `FleetRoleTrail`；
- 协作：`FleetOrchestrationPanel`（从 `FleetsPage` 内联 JSX 抽出为组件，API 不变）+ `FleetConfigBar`；
- 共有资源：`FleetCapabilityPanel` + `FleetCredentialPack` + 团队记忆入口（打开既有 `MemoryDrawer`）；
- 表现：`AgentSpecSheet`（compact）+ 控制台入口。

理由：面板已各自实现"读不到 vs 空"的如实纪律，重写会复制第二套。抽出内联编导面板是唯一的结构性改动，行为不变。

**替代方案**：把三节做成新页面 —— 否决，违反「不设独立运维页面」且丢失画布与资源的同屏关系。

### D3 页头动作收进「更多」，用受控 DropdownMenu，保留 testid

常显：`建岗`、`开始/暂停`（沿用既有按钮与 testid `member-create` / `fleet-start`）。其余动作渲染在同一 DOM 树的菜单项里，**沿用原 testid**（`fleet-publish-card`、`fleet-console-open`、`fleet-call-approvals`、`fleet-export-template`、`fleet-promote-to-studio`、归档、解散）。菜单用现有 `ui/` 原语，不引入新依赖。

理由：e2e 通过 testid 点击，菜单项在打开后可见即可点，无需改测试的定位方式（只可能需要先点开菜单——见任务里的 e2e 调整）。

### D4 动作层级规则写成代码，不只写文档

- 团队级动作：只允许出现在 header 菜单与 rail 的节内；
- 岗位级动作：只允许出现在 `InspectorDrawer`。

落地为一条约束：`FleetsPage` 中 header 区不得出现 `memberAction(` 的直接调用，岗位动作只能经 inspector 回调。这条用 lint 级 grep 断言（见任务），防止下一个面板又把动作塞回页头。

### D5 窄屏：rail 折叠为抽屉，且不卸载

断点沿用项目既有 `lg`（1024px）。窄屏时 rail 列宽 0，`TeamProfileRail` 渲染为可召出的 panel/drawer，但内容**保持挂载**（通过 CSS 隐藏 + `aria-hidden`，或 drawer 始终渲染仅在收起时不可见），以守住 spec「不得卸载某节数据」。

理由：按需挂载会让每次展开重新取数，破坏"独立降级状态"与已加载态；保持挂载的成本是三块面板的 DOM，可接受。

### D6 表现节复用 `AgentSpecSheet`

不新画团队卡。已发布团队调用 `AgentSpecSheet` 的 compact 形态（与 `TeamDirectoryPage` 同一组件、同一数据投影）；未发布团队只渲染发布入口与说明。

### D7 底部区默认折叠为一行摘要

回合/报数默认只显示"最近一条 + 计数"，点击展开既有 `RunTimeline` 与 `fleet-stream`。理由：这两块是深钻内容，常显会把画布挤出首屏。折叠不改变它们的数据加载（懒载保持现状）。

### D8 i18n 五语同步

新增 key 归入 `common.json` 的 `fleets.cockpit.*` 与 `fleets.rail.*`；五语一次性补齐，禁止先只写 zh-CN（仓库既有 locale parity 门会红）。

### D9 与在途 change 的协作顺序

先等 `loading-state-sweep` 合入（它移动 `FleetsPage` 的加载分支），再做重排；`copilot-per-surface` 已在页头挂的副驾入口与本变更的 header 菜单共存，不覆盖。若并行冲突，以本变更的版式为准、保留对方的功能点。

## Risks / Trade-offs

- **画布变窄** → 右栏固定 320px 会压缩画布；缓解：rail 可收起（记住会话内状态），且画布本就支持缩放/平移。
- **滚动变长** → 底部默认折叠，页头与画布在首屏；缓解：三段式固定行高，只有 rail 内部滚动。
- **e2e 断言漂移** → 菜单化会让部分动作多一步点击；缓解：testid 全保留，测试只加"先打开菜单"，不改定位器。
- **抽出编导面板引入回归** → 纯 JSX 搬移、props 不变；缓解：先抽组件跑既有 `fleet-ops-canvas` e2e 做红绿对照。
- **窄屏保持挂载的 DOM 成本** → 三块面板均为轻量读面（一次取数、无轮询重绘）；缓解：折叠态暂停它们的轮询（若面板有），但不卸载数据。

## Migration Plan

纯前端、无数据迁移、无部署顺序要求。回滚 = 还原 `FleetsPage.tsx` 与新增组件（单提交可逆）。发布走既有 web 镜像出片通道，ArgoCD 滚 tag 后验收。

## Open Questions

无（断点取 `lg`；若真机验收发现 1024–1280 区间过窄，再调 `--team-rail-width`，不影响 spec）。
