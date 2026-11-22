# Design

## Context

动机见 proposal.md「Why」。约束（2026-11-22 实测）：

- `PackDetailDialog`（`web/src/components/packs/PackDetailDialog.tsx`）已是**可复用组件**：
  入参含 `packId` / `installSurface` / `onRequireLogin` / `onUsePrompt` / `studioOrigin`，
  注释明写 facet 是它的宿主之一。`PackMarketView` 是它当前的唯一消费者。
- facet 的 pack 详情读面是匿名可读的（`anonymousRead: true`），目录页接详情**不需要新权限**。
- 目录页当前 pack 卡片链到 `#/packs`（`catalog-model.ts` 的 `toCatalogItem("pack")` 返回
  `href: "#/packs"`）。
- 五语里 `catalog.species.pack` 当前是「智能体 / Agents / Agentes / Agents / エージェント」。

## Goals / Non-Goals

**Goals:**

- 目录页里点 pack 就地看详情，不离开。
- 交易只在 `#/packs`。
- 「智能体」一词只指交易面与运行实例，不指浏览列表。

**Non-Goals:**

- 不合并两个视图（已被否：会把交易塞进目录页，重演"一个页面两种读者"）。
- 不动 `#/packs` 的任何行为。
- 不给目录页加订阅/安装按钮。

## Decisions

### D1 复用 `PackDetailDialog`，不新建

**决定**：`CatalogView` 直接渲染 `PackDetailDialog`，`installSurface={false}`。

**为什么**：它在 facet 上本来就该能跑（`PackMarketView` 在 facet 里就是这么用的），
新写一个只读详情会立刻与它漂移——包内容、版本历史的呈现有两份就一定会不一致。

**被否**：在目录页做一个简化版详情卡。省不了多少代码，却多一处要跟的呈现。

### D2 pack 卡片的 `href` 从 `#/packs` 改为「打开详情」

**决定**：`toCatalogItem("pack")` 不再返回 `href`，改由 `CatalogView` 对有详情的物种渲染
「查看」按钮打开弹窗。弹窗内部已有出口指向市场。

**为什么**：现在点一下就被甩到另一个页面，访客丢失浏览位置。就地打开保留上下文。

### D3 命名：目录页用「功能集」

**决定**：`catalog.species.pack` 五语改为 `功能集` / `Packs` / `Packs` / `Packs` / `機能セット`。

**为什么**：`智能体` 在两个地方指同一批东西却承担不同职责（找 vs 装）。
目录页沿用素材叙事里该物种已有的名字（`entryPlaza.materials.species.pack.title` = 功能集），
一致性是现成的，不需要新造词。

**被否**：把 `#/packs` 改名。那是交易面的公开名字，改它要动导航、文档与外部引用。

## Risks / Trade-offs

- **详情弹窗在 facet 上会发 `/api/packs/{id}`**：既有匿名可读面，无新权限。失败时弹窗报错、
  列表不受影响。
- **`#/packs` 与目录页仍然都列 141 个**：不追求"只列一次"，而是让**动作**不重复。
  两个列表承担不同任务，这是 App Store 与"搜索页"的关系。
- **命名改动会影响已发布 pack 的技能文本吗**：不会——那是 runtime 契约（工具名/路径），
  这次只动 UI 标签。

## Migration Plan

1. `CatalogView` 接 `PackDetailDialog`（`installSurface={false}`、`onRequireLogin` 走登录引导）。
2. `catalog-model.ts` 的 pack 项去掉 `href`，加 `detail: true` 标记。
3. 五语 `catalog.species.pack` 改「功能集」。
4. 出片 → 真机（截图 + 点开详情 + 确认无写请求）。

**回滚**：镜像回上一 tag。无数据变更。

## Open Questions

（无）
