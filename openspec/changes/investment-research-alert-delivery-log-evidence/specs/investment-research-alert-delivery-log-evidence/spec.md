# Delta for investment-research-alert-delivery-log-evidence

## Purpose

锁定 investment-research 故事 `us-inv-alert-delivery-log`（订阅告警的投递有回执日志）的两条验收场景口径与可复跑证据边界：以 `lib/alert-delivery-log.js` 的投递回执日志库、`server/routes/investment-alert-delivery-log.js` 的真实 REST 面与 `lib/notification-channels/index.js` 的真实 webhook 渠道为验收对象，以 2026-12-29 经真实 loopback HTTP 路由 + 真实 loopback webhook sink 生成的带日期回执（投递成功日志逐条含触发时间/投递时间/渠道回执状态；渠道不可达失败含原因，重试成功后同一告警追加补投记录且原失败保留）为判据；故事 `status` 保持 `draft`，不手改 `verified`。

## ADDED Requirements

### Requirement: 订阅已触发过的告警在投递日志中逐条含触发时间、投递时间与渠道回执状态

`POST /api/investment-research/alerts/trigger` SHALL 记录触发的告警并经真实渠道投递；`GET /api/investment-research/alerts/delivery-log`（支持 `subscriptionId` / `alertId` 过滤）MUST 对每条已投递记录返回 `triggeredAt`、`deliveredAt`（有效时间）与渠道回执 `receipt.status`（送达为 `delivered`）、`channel`；真实 webhook 渠道 MUST 实际收到对应 POST 请求。

#### Scenario: 同一订阅两条触发告警的投递日志逐条含触发时间、投递时间与渠道回执状态（acc-inv-ad-1）

- **GIVEN** 订阅 `sub-delivery-story` 已触发过两条告警：`alt:delivery-story-1`（`000001_close`，triggeredAt `2026-12-28T22:00:00.000Z`）与 `alt:delivery-story-2`（`000300_close`，triggeredAt `2026-12-28T22:05:00.000Z`），渠道均为 `webhook`
- **WHEN** 经真实 loopback HTTP `GET /api/investment-research/alerts/delivery-log?subscriptionId=sub-delivery-story` 查投递日志
- **THEN** 退出 0；HTTP 200 返回 2 条日志，逐条含 `triggeredAt`（与触发时传入一致）、`deliveredAt`（有效时间）、`receipt.status=delivered`、`channel=webhook`，真实 webhook sink 实收 2 次投递 POST 且载荷 id 为两条告警；回执与负例（去日期/改日期/投递时间置空/回执状态改 failed/触发时间改错/删条目/webhook 数改 0）均按判据校验（负例必判红）

### Requirement: 投递失败可见且含原因，重试成功后同一告警追加补投记录并保留原失败记录

渠道不可达时投递 MUST 记为失败：`status=failed`、`deliveredAt=null`、`receipt.status=failed`，且 `failureReason` MUST 含渠道不可达原因（`network_error` + `ECONNREFUSED`/`fetch failed`）；`POST /api/investment-research/alerts/:alertId/retry` 在渠道恢复后重试成功时 MUST 为同一 `alertId` 追加 `kind="redelivery"`、`attempt=2`、`redeliveryOf=原失败 deliveryId`、`status=delivered` 的补投记录，原失败记录 MUST 保留；没有失败可补时 MUST 返回 409 `NO_FAILED_DELIVERY`。

#### Scenario: 渠道不可达的失败记录含原因，恢复后重试成功同一告警出现补投记录（acc-inv-ad-2）

- **GIVEN** webhook 渠道指向无监听端口（127.0.0.1 该端口无监听，渠道不可达），告警 `alt:delivery-story-retry`（订阅 `sub-delivery-story`，`000300_close`，triggeredAt `2026-12-28T22:10:00.000Z`）触发
- **WHEN** 查投递日志；随后在同一端口启动真实 webhook sink 并 `POST /api/investment-research/alerts/alt:delivery-story-retry/retry` 重试；再查日志并再次重试
- **THEN** 退出 0；失败记录在日志可见：`status=failed`、`deliveredAt=null`、`receipt.status=failed`、`failureReason=network_error: fetch failed (ECONNREFUSED)`；重试成功后同一告警追加 `kind=redelivery`、`attempt=2`、`redeliveryOf=原失败 deliveryId`、`status=delivered` 且 `triggeredAt` 与原告警一致的补投记录，真实 sink 实收 1 次补投 POST，最终日志 2 条（原失败保留 + 补投记录同 `alertId`）；再次重试 409 `NO_FAILED_DELIVERY`；回执与负例（去日期/失败带投递时间/抹掉原因/查日志改 delivered/补投 kind 改 initial/`redeliveryOf` 改错/补投丢时间/原失败被覆盖/再次重试改 200）按判据校验（负例必判红）

### Requirement: 场景声明、带日期回执与蓝图双侧登记为唯一证据载体

`openspec/changes/investment-research-alert-delivery-log-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向 `scripts/test-investment-research-stories.mjs` 可复跑判据；回执 `receipts/alert-delivery-log-2026-12-29.json` MUST 带 2026-12-29 日期且来自真实 loopback HTTP 路由 + 真实 webhook sink；蓝图 `us-inv-alert-delivery-log.links.changes` MUST 登记本 change 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs investment-research-alert-delivery-log-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` 与 `openspec validate investment-research-alert-delivery-log-evidence --strict`
- **THEN** 退出 0：2 条场景声明 valid；蓝图 `us-inv-alert-delivery-log.links.changes` 含 `investment-research-alert-delivery-log-evidence` 且 `status` 仍为 `draft`；规格校验 valid