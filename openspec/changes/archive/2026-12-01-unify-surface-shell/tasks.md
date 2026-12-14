# Tasks

## 1. 壳层收编（向后兼容的加法）

- [x] 1.1 `page-shell.tsx` 增 `variant?: "default" | "full-bleed"`（默认不变）；`full-bleed` 为窄头（可选返回·标题·副标题/状态·右侧动作）+ 不建滚动的 `flex-1 min-h-0` 内容槽
- [x] 1.2 钉死标题刻度（标题 `text-xl leading-8 tracking-tight`）；壳只收内容不收字号
- [x] 1.3 壳透传 `data-testid`/`titleTestId`；17 个既有调用点不变

## 2. 真违规面上壳（列表/表单）

- [x] 2.1 `ModelsPage` 改 `PageShell`（标题 2xl→xl），空态改 `EmptyState`
- [x] 2.2 `DashboardPage` 改壳；错误态改 `ErrorState`、加载补 `SkeletonList`
- [x] 2.3 `TracePage`（列表 + `:turnId` 详情）改壳；三态改 `StatesKit`，表格加横向滚动容器
- [~] 2.4 `CustomPresetsPage` **不纳入**——它是嵌在 `AgentMarketPage` 里的面板（`h2`），非页；套壳会嵌套

## 3. 画布面（D7：证据表明非骨架违规，本轮不改）

- [~] 3.1 `ChatPage` 是无页头的对话画布（导航开关+状态条即 chrome）——保留
- [~] 3.2 `AgentStudioPage` 自带 back+可编辑名字的编辑器标题栏——保留
- [~] 3.3 `ZhiyuRoomPage` 已有 monogram+标题+状态+单菜单紧凑头——保留（与 `split-zhiyu-room-monolith` 协调）
- [~] 3.4 `FleetsPage` 已有标题+视图切换+动作连贯头——保留
- `full-bleed` 变体作为给未来画布面的能力保留，本轮不强行套用。

## 4. 三态齐备

- [x] 4.1 迁移的 3 个面：加载 Skeleton（同形）、空态（带下一步）、错误态（可重试）
- [x] 4.2 移除这些面里裸「无数据」/自定义错误 div
- [~] 4.3 画布面三态：本轮不改，按各自现状

## 5. 可选护栏（后置，不阻塞）

- [~] 5.1 `design-lint` 增「无游离页头」规则：扫 `web/src/pages/**` 非壳层来源的裸 `<h1 className="text-…">`，入基线、随迁移下降
  - 明确为可选后置护栏；未实现（`scripts/design-lint.mjs` 无此规则）。非阻塞：本轮 3 个真违规面已迁移。

## 6. 验证

- [x] 6.1 `tsc` 通过（走 CI）；`design-lint` 无新增红
  - 证据：公开仓 run `46715489815`（快照 `a9b86fa47`，含本 change 代码 `9a9a78f6d`）的 `lint → contracts → typecheck → locales → build` 全绿（含 `npm run typecheck` 与 `design:lint:changed`）。
- [~] 6.2 受影响单文件做红绿对照（本机不跑全量）
  - 本地红绿未留证；受影响的 `dashboard`/`trace` e2e 与单测随上述 CI run 全绿。
- [~] 6.3 ego 真机：3 个面暗/亮主题、页头一致、三态齐
  - 未见 ego 走查记录；CI e2e 覆盖行为不等同暗/亮主题与视觉对照。
