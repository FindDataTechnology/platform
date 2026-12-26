---
stories: [us-collab-notification-center]
lane: deep
---

# Proposal: facet-collab-notification-center — 长期协作 O9：通知中心、逐渠道回执与降噪遥测

## Stories

- us-collab-notification-center

## Why

O8 `facet-collab-metrics-telemetry` 之后长期协作指标 35 项中 present 26 / missing 9，其中 `notification_ack_rate`、`notification_ack_latency_p50_minutes` 因 `notification_receipts_unavailable` 为空，`noise_ratio` 因 `notification_feedback_unavailable` 为空。与此同时 attention 队列与 profile 已有渠道/节奏/静默时段配置，却没有按 profile 生成确定性通知意图、逐渠道记录回执、支持确认已读与反馈的投递层，长期协作的“信息交流”环节缺少可核对闭环。按用户授权沿长协蓝图继续迭代，由 MainAgent 走 Tide 特殊流程（无 token）自实现、自验、同步运行树并归档。

## What Changes

1. **通知纯核心** `lib/collab-notifications.js`（`collab-notification/1`）：确定性 notificationId/receiptId、按 profile 生成投递计划（静默时段 scheduled、non-instant 节奏对齐边界、urgent 绕过且不算噪音、immediate 越过静默/节奏时标 noiseFlag）、逐渠道回执构建（in_app 真实 delivered|scheduled，zhiyu_topic/agent_message 显式 pending_adapter）、ack/feedback 幂等校验、rollup 与 attention/digest 通知输入构建。
2. **PG 存储与发射** `lib/collab-notifications-store.js`：共享 5432 facet 库 `collab_notifications` 与 `collab_notification_receipts` 两表；emit 幂等、deliverDue 到期投递、list/get 租户与收件人过滤、ack/feedback、叙事已读批量确认；`emitNotificationSafe` 与 `emitPendingAttentionNotifications` 永不阻断调用方。
3. **接线与消费面**：attention manual/sync 自动发射；narrative read 联动确认；profile digest notify 发射；新增 `facet/collab-notifications-routes.js` 六端点并在 `facet/index.js` 注册；新增 `facet/collab-notifications-commands.mjs` CLI 与 `facet cli` 分发；`/work-narratives` 新增通知中心 tab（KPI/筛选/列表/详情回执/确认已读/反馈操作）。
4. **指标与文档**：`lib/collab-metrics-store.js` 读取窗口内通知回执；`lib/collab-metrics.js` 真实计算三项通知/噪音指标（有源无送达/无确认显式 null）；蓝图 v9 新故事、指标目录 v6、docs 与 OpenSpec 更新；测试、运行树实测、截图、归档、写 `tide.changes` 并推送 `gitee main`。

## Out of scope

- 不接入新的外部消息渠道（智语话题与 agent_message 保持显式 `pending_adapter`，不伪报送达）；
- 不新建第二套消息/义务账本（通知基于 attention/narrative 权威对象派生，PG 仅共享 5432 facet 库逻辑表，无 SQLite）；
- 不伪造缺失遥测为 0 或 100%；不改既有 35 指标大纲与必填维度，不提升 metric_schema_version。

## 判据

- `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-notifications-core.test.mjs test/collab-notifications-pg.test.mjs facet/collab-notifications-routes.test.mjs test/collab-metrics-core.test.mjs test/collab-metrics-pg.test.mjs facet/work-narrative-routes.test.mjs facet/collab-attention-routes.test.mjs` 全绿；
- `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 与 `openspec validate facet-collab-notification-center --strict` 通过；
- 运行树真实 HTTP 通知 emit→list→ack→feedback→metrics 产生真实回执与指标值；看板通知中心真实截图；
- 归档 change、写入 `tide.changes`、推送 `gitee main`。
