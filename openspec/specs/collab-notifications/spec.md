# collab-notifications Specification

## Purpose

长期协作通知中心（`collab-notifications/1`）：把 attention 待人拍板项与摘要按交互 profile 的渠道/节奏/静默规划成确定性通知意图，逐渠道记录投递回执与确认/反馈/噪音标记，并支撑通知确认率、确认延迟与噪音比指标。

## Requirements

### Requirement: 确定性通知意图与 profile 投递计划

系统 SHALL 提供 `collab-notification/1` 纯核心，按 `tenant|recipient|sourceType|sourceId` 生成确定性 `ntf:<24hex>`、按 `notificationId|channel` 生成确定性 `rcp:<24hex>`；`buildNotificationPlan` MUST 复用交互 profile 的渠道、节奏与静默时段：普通通知落在静默时段 MUST `scheduled` 到 `nextAllowedAt`，非 `instant` 节奏 MUST 对齐到下一个节奏边界；`urgent` MUST 绕过静默/节奏且不标噪音；显式 `immediate` 越过静默或非 instant 节奏时 MUST 在回执标记 `noiseFlag=true` 及 override 原因。

#### Scenario: 静默时段、urgent 与强制立即送达语义可核对
- **WHEN** 用静默时段 profile 分别规划普通通知、urgent 通知与 immediate 通知
- **THEN** 普通通知 in_app 回执为 `scheduled` 且 scheduledAt 等于 nextAllowedAt；urgent 回执为 `delivered` 且 noiseFlag=false；immediate 回执为 `delivered` 且 noiseFlag=true、noiseReason 含 `quiet_hours_override` 或 `cadence_override`

### Requirement: 逐渠道回执与显式 pending_adapter

`buildReceiptsForPlan` MUST 为 profile 配置的每个渠道生成唯一回执；`in_app` 在允许立即送达时 MUST 为 `delivered`（带 deliveredAt），否则 `scheduled`；尚未接入适配器的渠道（`zhiyu_topic`/`agent_message`）MUST 显式为 `pending_adapter`、deliveredAt 为 null 且 metadata 标记 `adapter:not_wired`，不得伪报送达。

#### Scenario: 默认 profile 仅 in_app 真实送达，其余渠道显式待适配
- **WHEN** 以 system-default profile 发射一条通知
- **THEN** 生成 in_app、zhiyu_topic、agent_message 三条回执，状态分别为 `delivered`、`pending_adapter`、`pending_adapter`；重复发射相同源不新增通知或回执行

### Requirement: PG 通知与回执账本、确认与反馈

系统 SHALL 在共享 PostgreSQL 5432 facet 库维护 `collab_notifications` 与 `collab_notification_receipts`（`UNIQUE (notification_id, channel)`）两表且不提供 SQLite 回退。确认已读 MUST 仅对已送达回执生效并幂等保留首次 ackedAt/ackActor，未送达 MUST 拒绝 `COLLAB_NOTIFICATION_NOT_DELIVERED`；反馈 MUST 校验 `useful|noisy|muted` 且同反馈幂等；所有读取、确认、反馈 MUST 强制校验 tenant 与 recipient，跨租户/非收件人 MUST 403。

#### Scenario: 确认幂等、未送达拒绝与跨租户隔离
- **WHEN** 对已送达回执连续确认两次、对 scheduled/pending_adapter 回执确认、对已送达回执提交 noisy 反馈，并以另一租户或另一 recipient 访问
- **THEN** 首次确认写入 ackedAt/ackActor，重复确认 changed=false 且时间不变；未送达确认抛 `COLLAB_NOTIFICATION_NOT_DELIVERED`（HTTP 409）；反馈写入 noise 原因且重复提交幂等；跨租户/非收件人返回 403；列表与详情只返回本租户本收件人记录

### Requirement: 到期投递、注意力与叙事已读联动

`deliverDue` MUST 将 `channel=in_app`、`status=scheduled` 且 `scheduled_at <= now` 的回执转为 `delivered`；attention 手动创建与 sync MUST 以 best-effort 发射通知（失败不阻断 attention 结果）；`POST /api/work-narratives/:id/read` MUST 按 tenant+narrative+recipient 批量确认 delivered in_app 回执且通知确认失败不阻断 read；`POST /api/collab/profiles/digest` 带 notify 时 MUST 发射摘要通知。

#### Scenario: 静默到期投递与叙事已读联动确认
- **WHEN** 在静默时段发射普通通知后推进时间到 nextAllowedAt 执行 deliverDue，再对关联叙事调用 read；并让通知存储抛错后重复调用 read
- **THEN** deliverDue 把 in_app 回执转为 delivered；read 返回 `notificationsAcked.acked>=1` 且回执 ackSource=narrative_read；通知存储抛错时 read 仍 200 成功且不伪报 notificationsAcked

### Requirement: HTTP / CLI 与通知中心看板

系统 SHALL 提供 `GET /api/collab/notifications`、`GET /api/collab/notifications/:id`、`POST /api/collab/notifications/emit`、`POST /api/collab/notifications/deliver-due`、`POST /api/collab/notifications/:id/ack`、`POST /api/collab/notifications/:id/feedback` 与 `facet collab-notifications <list|emit|deliver-due|ack|feedback>`；匿名 MUST 401、缺 PG 503、非法 400、不存在 404、跨租户/收件人不匹配 403、未送达 409。`/work-narratives` MUST 提供通知中心视图（`view=notifications`），展示 KPI、状态/未读筛选、列表、逐渠道回执详情与确认已读/有用/噪音/静音操作。

#### Scenario: 通知中心可查看回执并操作
- **WHEN** 打开 `/work-narratives?view=notifications&tenantId=default`
- **THEN** 页面显示通知 KPI 与列表，选中一条通知可看到各渠道状态/送达/确认/反馈/噪音标记，并可执行确认已读与有用/噪音/静音反馈后刷新状态

### Requirement: 通知三项指标真实计算与显式缺失

`lib/collab-metrics-store.js` MUST 读取窗口内 `collab_notification_receipts`；`notification_ack_rate` MUST 为已确认送达回执÷已送达回执，`notification_ack_latency_p50_minutes` MUST 为已送达且已确认回执的 `(ackedAt-deliveredAt)/60000` 中位数，`noise_ratio` MUST 为已送达回执中 noiseFlag 或 feedback=noisy|muted 的比例；均有回执源但无送达/无确认 MUST 返回 `value:null` 与显式原因，不得伪造 0；目录 version 6 且 `metric_schema_version` 保持 1。

#### Scenario: 回执计算三项指标且无送达显式 null
- **WHEN** 窗口内 5 条回执含 3 条已送达（2 条已确认间隔 2/4 分钟、其中 1 条 noisy，另 1 条 noiseFlag）、1 条 pending_adapter 与 1 条 scheduled，再构造仅含未送达回执的窗口
- **THEN** 首窗口 ack rate=2/3=0.666667、ack latency p50=3 分钟、noise ratio=2/3=0.666667 且 sourceCounts 含 pendingAdapter=1/scheduled=1；仅未送达窗口三项 value=null 且原因分别为 `no_delivered_notifications`/`no_delivered_notifications`（延迟为 no_acked_notifications），不输出 0
