# Proposal

## Why

dashboard 本该属于 pack：pack 在 manifest 里声明 `console.blocks`，宿主（壹座 `/fleets/:id/console`、谦面 `/t/<slug>` 与 pack 详情）按声明用 `ConsoleBody` 渲染。tide 是一个 fleet pack，它的 dashboard 就是它声明的 `wave` 块。

现状偏离了三处：

- **违规特例**：谦面 `facet/web/src/WorkbenchSection.tsx` 硬编码在市场列表页 `#/packs`，读 `/api/workbench` 跨舰队聚合，形状钉死 tide——绕开了 `console.blocks`，正是 `facet-console-block-declaration` 禁止的「与声明无关的硬编码块列表」。
- **真 bug**：共享组件 `fetchConsoleHandle` 调 `/api/fleets/by-source`（谦面独有）。壹座只有 `/console-handle`，所以 pack dashboard 在壹座永远读不到。统一走 `console-handle`，谦面补该路由。
- **投影残缺**：`wave` 块只投影簇+升级，缺 reviews / posts / completed / metrics；完整投影在 `server/workbench/index.js::buildWorkbenchView`（随本 change 删除）。下沉 `buildWaveView` 供 wave 块复用，`WaveBlock` 补齐。

另有两处随之消失的可见问题：

- `console.wave.*` locale 已带 `{{}}` 占位符，而 `workbench.*` 没有，导致「第几轮打回」不可见——`workbench.*` 随组件删除一并移除。
- 陈旧不可见：波次卡不显示最后活动时间，僵死 claim 仍显示「运行中」。波次卡补最后活动时间，超阈值标 stale。

## What Changes

- **删除**谦面 `WorkbenchSection`（挂在 `#/packs` 列表页的跨舰队 wave 聚合）与 `facet/workbench-routes.js`（`GET /api/workbench`）；dashboard 改由 pack 声明的 `wave` 块呈现。
- **下沉投影**：`server/workbench/index.js::buildWorkbenchView` 的完整投影（簇 / 升级 / 打回 reviews / 岗位 posts / 完成 completed / 打回分布 metrics）收敛为按舰队取数的 `buildWaveView({ fleetId, now })`，通用 console block builder `buildWave` 复用。
- **补齐 wave 块渲染**：`ConsoleBody` 的 `WaveBlock` 补渲染打回轮次与理由、岗位实时态、完成列表、打回分布；用既有的 `console.wave.*` locale。
- **修跨宿主路由契约（BREAKING）**：`fetchConsoleHandle` 统一走 `console-handle`；谦面补齐 `GET /api/fleets/console-handle`，不再调 `by-source`。
- **陈旧可见**：波次卡显示最后活动时间，超阈值无回合活动标 `stale`。
- **Non-goal**：谦面公共组件（chat 等）的其它宿主差异不在本 change 范围；跨舰队「全局谁在做什么」归壹座 `TeamsOverviewBoard`，另起。

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `fleet-work-visibility`: 「一级入口可见（`/workbench`）」改为「pack 声明的 `wave` 块在两端 console 呈现」；四栏/岗位/打回留痕/可追源/只读保留，落点在 console 的 wave 块。新增「陈旧可见」。
- `facet-console-block-declaration`: 新增「共享 dashboard 只用两端都有的 lookup」——共享组件 MUST 使用两端都存在的 `console-handle`，MUST NOT 依赖宿主独有路由。

## Impact

- **代码**：
  - 删 `paas-tide/facet/web/src/WorkbenchSection.tsx`、`paas-tide/facet/workbench-routes.js`；`facet/index.js` 去掉 `registerWorkbenchRoute`；`facet/web/src/App.tsx` 去掉 `<WorkbenchSection/>`。
  - 改 `paas-tide/server/workbench/index.js`（收敛为 `buildWaveView`）、`server/console-blocks/index.js::buildWave`（复用）、`web/src/components/console/ConsoleBody.tsx`（WaveBlock 补栏）、`web/src/components/console/console-types.ts`（wave data 形状）、`web/src/lib/fleet-owner-api.ts::fetchConsoleHandle`（改走 console-handle）。
  - 补 `facet/fleets-routes.js` 的 `GET /console-handle`（镜像壹座语义：按 owner + packId 找最新舰队）。
- **数据**：无新表；`wave_reviews`/`wave_claims`/`wave_escalations`/`member_turn_events` 均已存在。
- **locale**：`console.wave.*` 补 reviews/posts/completed/stale 几个键；`workbench.*` 随组件删除（5 语言）。
- **风险**：删一级 `/workbench` 是可见行为变更；共享 lookup 改端点需两端同时具备 `console-handle`。演练以 12-06 真跑波次（wave-2026-12-06-01，2 簇 / 2 轮打回 / 1 升级）回放。
