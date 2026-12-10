# Design

## Context

- `buildConsoleViewModel`（`server/console-blocks/index.js`）按 pack 的 `manifest.console.blocks` 逐块调用 builder；`wave` 块已注册（`buildWave({ fleet, now })`），但只投影「簇 + 升级」。
- `server/workbench/index.js::buildWorkbenchView(db, { now })` 投影完整形状（簇 / 升级 / reviews / posts / completed / metrics），但被 `facet/workbench-routes.js` 暴露成 `GET /api/workbench`，只喂谦面 `WorkbenchSection`。两处读同一批 wave 表却各自成形状。
- `WorkbenchSection` 硬编码在谦面 `#/packs` 列表页顶端，`listWaves()` 无 fleet 过滤取全局第一个 open 波次。
- 共享组件 `fetchConsoleHandle`（`web/src/lib/fleet-owner-api.ts`）调 `GET /api/fleets/by-source`；该路由只在谦面 `facet/fleets-routes.js` 存在。壹座 `server/routes/fleets.js` 只有 `/console-handle`。

## Goals / Non-Goals

- **Goal**：dashboard 属于 pack——一份 wave 投影，两 host 经 pack 声明的 `wave` 块用 `ConsoleBody` 渲染同一形状。
- **Goal**：共享 dashboard 只用两端都有的 lookup。
- **Non-Goal**：跨舰队的「全局在做什么」聚合面（归 `TeamsOverviewBoard`，另起）。
- **Non-Goal**：谦面其它公共组件（chat 等）的宿主差异；pack dashboard 的视觉重做。

## Decisions

### D1：投影下沉为 `buildWaveView({ fleetId, now })`，`buildWorkbenchView` 退役

`buildWaveView` 是 `buildWorkbenchView` 的按舰队投影（取该 fleet 的 open 波次；无 `fleetId` 时退回全局 open 以便将来复用）。`buildWave` 改为薄壳：解析 fleet → `buildWaveView({ fleetId: fleet.id, now })` → 转成 console block 的 `ready/absent` 包装。

- 备选：保留两套并行。否决——正是要消灭的「两套形状」。
- 备选：让 console 直接调 `/api/workbench`。否决——console builder 是纯投影，不 fetch。

### D2：`fetchConsoleHandle` 统一走 `console-handle`，谦面补该路由

两端都用 `/api/fleets/console-handle?packId=`。壹座已有；谦面补一条镜像实现（按 `resolveUser` + `listFleetsBySourcePack` 取最新，返回 `{fleetId,state,consoleSlug}|null`）。`PackDashboard` 其余分支不变。

- 备选：壹座补 `by-source`。否决——`by-source` 返回列表语义，dashboard 只需单个 handle；`console-handle` 已是壹座语义，补谦面更小。

### D3：WaveBlock 复用 `ConsoleBody`，新增 reviews/posts/completed/metrics 渲染

`WaveBlock` 收到的 `ConsoleWaveData` 扩展为含 `reviews`、`posts`、`completed`、`metrics`、`stale`。渲染沿用 `console.wave.*`（已带 `{{}}`），新增 `console.wave.posts/completed/staleLastActive` 等键。删除 `workbench.*` 五语言块——它无占位符，是「第几轮打回」不可见的根因。

- 备选：保留 `WorkbenchSection` 仅换数据源。否决——它仍挂在市场列表页并跨舰队取数，违反 `facet-console-block-declaration`。

### D4：陈旧判定用「最后回合活动时间」

`stale = (now - lastActivityMs) > STALE_MS`，`STALE_MS` 默认 2h，可由 env 覆盖。`lastActivityMs` 取该波次所有簇的最新 `member_turn_events.startedAt`（无则退回 `wave_ledger.started_at`）。只影响展示，不做写。

## Risks / Trade-offs

- [删除一级 `/workbench` 是可见行为变更] → 本环境为测试环境，无真实用户依赖；旧书签落到 `#/packs` 或 404，可接受。
- [两端同时具备 `console-handle` 前共享组件短暂不可用] → 同一发版批次同时改两端。
- [陈旧阈值误伤长跑会话] → 阈值可配，默认 2h 偏宽松；误标只是多一个提示，不阻断读。
- [metrics 打回分布依赖 reviews 与 change 集合去重] → 保留「reviewRoundsTotal == change 总数」的断言。

## Migration Plan

1. 先下沉 `buildWaveView` + 改造 `buildWave`，保留 `buildWorkbenchView` 为别名，旧 `/api/workbench` 暂留。
2. 补谦面 `console-handle`，切 `fetchConsoleHandle` 到 `console-handle`，两端验证 `PackDashboard` 命中。
3. 扩 `WaveBlock` 渲染 + locale。
4. 删 `WorkbenchSection` + `facet/workbench-routes.js` + `buildWorkbenchView` 别名 + `workbench.*` locale。
5. 回滚：任一步失败，保留旧 `/api/workbench` 直到第 4 步；第 4 步前无破坏性删除。

## Open Questions

- 陈旧阈值是否要按 fleet 配置——先全局 env 默认，后续按需要调。
