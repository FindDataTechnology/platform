---
stories:
  - us-human-attention-queue
  - us-story-panorama
  - us-agent-activity-timeline
  - us-human-intervention
  - us-board-reads-are-honest
---
# Proposal: add-human-tide-board

## Stories

- `us-human-attention-queue`
- `us-story-panorama`
- `us-agent-activity-timeline`
- `us-human-intervention`
- `us-board-reads-are-honest`

## Why

用户 18:30 定性（原文：`openspec/changes/tide-dashboard/notes/2026-12-12-human-board-requirements.md`）：
「coding 方案最大的问题是只有命令行和 skills，不适合人查看；以后的构建者是 agents，但人理解/管理系统开发是必要的。」
看板要从数据投影升级成**为人组织的界面**，回答四问：我现在该关心什么 / 产品做到哪了 / 系统最近在干什么 / 我该怎么介入。

现状（每条可复跑，不是印象）：

- **只有平表，没有人读的次序**：`facet/tide-overview-routes.js:199` 的 `/api/tide/overview` 只给波次+任务投影，`:233` 的 `/api/tide/tasks` 是全量平表（本机当前 263 行）；`facet/web/src/FleetsView.tsx:747` 把每个波次渲染成 `<li className="text-xs">` 单行——没有严重度排序、没有判词摘要、没有恢复路径。
- **事实已够富，只缺读面**：本机 `~/.facet/tide.db` 现网 task_ledger 为 9 blocked / 5 failed / 5 running / 31 ready / 17 queued / 20 offered（2026-12-12 18:2x 实测），另有 task_events（gate 判词、岗位、claim 轨迹）、wave_reviews（审核岗裁决）、session_budget。
- **故事全景没有入口**：`scripts/tide-blueprint.mjs:buildBoard` 已能算出全部故事（6 个产品、蓝图 v4 后 55 条）的 verdict/证据/关联 change，但只经 CLI `board` 一个人读口暴露。
- **介入只能回终端**：`tide ask`（`scripts/tide.mjs:1330`）与返工（`scripts/tide-rework.mjs:113` 写 `task.rework`）都要拼命令；且 `tide ask` 全程不落台账——全仓与远端 main 均无 `task.ask` 事件（`gh api search/code?q=repo:FindDataTechnology/platform+task.ask` → total_count 0），「系统最近在干什么」缺一段事实。
- **缺口在远端 main 同样成立**：远端 `main=e294591eb8865fa440fa1e52aea22d117a08e4fc`，`facet/tide-overview-routes.js` 只有 `/api/tide/overview`、`/api/tide/tasks` 两条 GET（`gh api repos/.../contents/facet/tide-overview-routes.js?ref=main` 原文核对）。

## What Changes

1. **数据面三读面**（只读；纯函数投影 + 薄路由）：`GET /api/tide/attention`（failed → blocked → 待裁决 → 在跑，每行带判词摘要与恢复路径）、`GET /api/tide/stories`（复用 `buildBoard` 的全量故事 + 领域分组 + change/证据/判词）、`GET /api/tide/activity`（task_events 时间倒序 + change 过滤 + ask 轮次）。
2. **ask 轮次入账**：`tide ask` 发起前落 `task.ask` 台账事件（taskId/sessionId/harness/cwd/句柄摘要；无会话也如实记 `missing_session`）。
3. **前端三视图 + 介入按钮**：attention 作首屏、故事热力网格可钻取、活动时间轴可过滤；failed/blocked 行提供「要求返工」与「追加指令」。
4. **介入写面仅 local**：`POST /api/tide/intervene` 只在 `localPosture.localMode` 下挂载（route-not-present，托管面 404）；先落台账事件再触发动作，返回 202 + 事件 id。
5. **诚实读面**：每条响应带 `sources`（读了哪张表）与 `sampledAt`；台账不可读 = 错误态，可读但无行 = 空态，两者都不回落成 0。

## Capabilities

### New Capabilities

- `tide-human-board`：人看板的三条只读投影 + local-only 介入写面 + 诚实读面契约（`specs/tide-human-board/spec.md`）。

## Impact

- 代码：`facet/tide-overview-routes.js`（+3 路由）、新增 `facet/tide-human-board.js`（纯投影）与 `facet/tide-intervention-routes.js`（写面）、`facet/index.js`（local-only 挂载）、`facet/web/src/`（HumanBoardView + FleetsView 接线）、`scripts/tide.mjs`（ask 落事件）。
- 数据：只读 `~/.facet/tide.db`（task_ledger / task_events / wave_reviews / session_budget）；新增事件 kind `task.ask`，既有 kind 与表结构不变。
- 兼容：现有 `/api/tide/overview|tasks` 响应形状不变（只增字段）；托管模式行为不变（写面不存在）。
- 风险：activity 事件体量（全量 task_events 可能上万行 → 必须 limit/since 上限）；prompt 文本入账的隐私（截断 200 字符）；写面误开（local-only 挂载 + hosted 404 用例）。
