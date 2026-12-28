---
stories:
  - us-inv-alert-delivery-log
---

# Change: investment-research-alert-delivery-log-evidence

## Why

`product-blueprints/investment-research.yaml` 的 `us-inv-alert-delivery-log`（订阅告警的投递有回执日志）已有实现落地记录（pkt-088 / pkt-044）：

- `lib/alert-delivery-log.js`：订阅告警投递回执日志库（`createAlertDeliveryLog`：`recordAlert` / `deliverAlert` / `retryAlert` / `getLog`；每条回执含 `triggeredAt` / `dispatchAt` / `deliveredAt` / `receipt{status,code,reason,...}` 与 `failureReason`；失败重试成功后同一 `alertId` 追加 `kind="redelivery"` 补投记录并保留原失败记录）；
- `server/routes/investment-alert-delivery-log.js` + `server.js` 接线：`POST /api/investment-research/alerts/trigger`、`POST /api/investment-research/alerts/:alertId/retry`、`GET /api/investment-research/alerts/delivery-log`；
- `lib/notification-channels/index.js` 的 webhook 渠道在不可达时保留底层错误原因（`network_error: fetch failed (ECONNREFUSED)`）；
- `test/investment-alert-delivery-log.test.mjs`（3 条单测）与 `scripts/test-investment-research-stories.mjs` 的 `acc-inv-ad-1` / `acc-inv-ad-2` 判据；
- 可见面：`web/src/components/domain/AlertDeliveryLogSection.tsx` 挂载到壹座 / 谦面投研详情页。

但蓝图里 `us-inv-alert-delivery-log` 仍是 `draft`、`links.changes` 为空、没有承载它的 change 与 `acceptance.yaml` 场景声明——实时缺口扫描仍把它判为 gap（`linked changes: (none)`、`acceptance 2 条` 无载体），故事无法沿证据链结算。本 change 只补齐故事证据载体（带日期回执 + 可复跑场景判据 + change 级场景声明 + 蓝图双侧登记），不改已经生效的投递日志实现，也不把故事状态手改成 `verified`（保持 `draft`，由 Tide gate/verdict 按证据判定）。

## What Changes

1. 新增 `scripts/capture-investment-research-alert-delivery-log.mjs`：起真实 loopback HTTP 路由（真实 `registerInvestmentAlertDeliveryLogRoutes` + 真实 `createAlertDeliveryLog`，JSON 文件真实落盘）并连真实 loopback webhook sink（真实 `lib/notification-channels` 投递）：
   - acc-inv-ad-1：同一订阅（`sub-delivery-story`）触发两条告警（`alt:delivery-story-1` / `alt:delivery-story-2`）→ webhook sink 实收 2 次 POST → `GET /api/investment-research/alerts/delivery-log?subscriptionId=sub-delivery-story` 返回 2 条，逐条含 `triggeredAt`、`deliveredAt`、`receipt.status=delivered`；
   - acc-inv-ad-2：webhook 指向无监听端口（渠道不可达）→ 触发 `alt:delivery-story-retry` → 失败记录保留 `failureReason=network_error: fetch failed (ECONNREFUSED)`、`deliveredAt=null`、`receipt.status=failed`；同端口起真实 sink 后 `POST /alerts/alt:delivery-story-retry/retry` 成功 → 同一告警追加 `kind="redelivery"`、`attempt=2`、`redeliveryOf=原失败 deliveryId` 的补投记录，原失败记录保留；再次重试 409 `NO_FAILED_DELIVERY`；
   - 写出带日期回执 `openspec/changes/investment-research-alert-delivery-log-evidence/receipts/alert-delivery-log-2026-12-29.json`。
2. 增强 `scripts/test-investment-research-stories.mjs` 的 `us-inv-alert-delivery-log.acc-inv-ad-1` / `.acc-inv-ad-2` 判据：
   - 读取带日期回执做结构断言（回执 schema/日期/story/transport、两条告警的日志字段、失败原因、补投记录字段与 `retry_again` 409）；
   - 对回执做负例自证（去日期/改日期、投递时间置空/回执状态改 failed/触发时间改错/删条目/webhook 数改 0；失败带投递时间/抹掉原因/查日志改 delivered/补投 kind 改 initial/`redeliveryOf` 改错/补投丢时间/原失败被覆盖/再次重试改 200 均判红）；
   - 用回执里的真实输入经**真实 loopback HTTP 路由**（真实 route handler + 真实 `createAlertDeliveryLog` + 真实 webhook sink）复跑两条场景，并与回执双路径一致；回执路径兼容 `openspec/changes/investment-research-alert-delivery-log-evidence/` 与归档路径。
3. 新增 change 级 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`specs/investment-research-alert-delivery-log-evidence/spec.md` 规格增量、`proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`。
4. 在 `product-blueprints/investment-research.yaml` 的 `us-inv-alert-delivery-log` 登记 `links.changes: [investment-research-alert-delivery-log-evidence]`，version 12→13，追加 history v13；故事正文、acceptance 文本与 `status: draft` 均保持不变。

## 判据口径

- `acc-inv-ad-1`：Given 某订阅已触发过的告警（`sub-delivery-story` 两条：`alt:delivery-story-1` triggeredAt `2026-12-28T22:00:00.000Z`、`alt:delivery-story-2` triggeredAt `2026-12-28T22:05:00.000Z`）；When 经真实 loopback HTTP `GET /api/investment-research/alerts/delivery-log?subscriptionId=sub-delivery-story` 查投递日志；Then HTTP 200 返回 2 条，每条含 `triggeredAt`、`deliveredAt`（有效时间）与 `receipt.status=delivered`，`channel=webhook`，真实 webhook sink 实收 2 次投递 POST。
- `acc-inv-ad-2`：Given 一次投递失败（webhook 指向无监听端口，渠道不可达）；When 查日志；Then 失败可见（`status=failed`、`deliveredAt=null`、`receipt.status=failed`）且含原因（`failureReason` 含 `network_error` + `ECONNREFUSED`）；同端口恢复真实 sink 后重试成功，同一告警 `alt:delivery-story-retry` 追加 `kind=redelivery`、`redeliveryOf=原失败 deliveryId`、`status=delivered` 的补投记录，原失败记录保留；再次重试 409 `NO_FAILED_DELIVERY`。
- 声明与双侧登记：`node scripts/check-story-acceptance-decl.mjs investment-research-alert-delivery-log-evidence` 2 条场景声明 valid；蓝图 `us-inv-alert-delivery-log.links.changes` 含本 change 且 `status` 仍为 `draft`。

## Non-goals

- 不改已有投递日志实现 `lib/alert-delivery-log.js` / `server/routes/investment-alert-delivery-log.js` / `server.js` 接线与前端可见面；
- 不改 `product-blueprints/investment-research.yaml` 的故事正文与 acceptance 文本，不把 `us-inv-alert-delivery-log.status` 手改成 `verified`（保持 `draft`）；
- 不修改历史归档或 `openspec/specs` 主规格（归档/合入由 Tide closeout 执行）；
- 不接外部通知服务或凭据，不触网（仅真实 loopback HTTP 与真实本地 webhook sink）。

## Impact

- 文档：`product-blueprints/investment-research.yaml`（仅 `links.changes` + history v13 + version 13）、`openspec/changes/investment-research-alert-delivery-log-evidence/*`、`docs/tide/sprints/sprint-20261229-061321/pkt-045-change-summary/instance.json`。
- 测试/脚本：`scripts/capture-investment-research-alert-delivery-log.mjs`（新增）、`scripts/test-investment-research-stories.mjs`（仅 delivery-log 判据段与回执路径常量）。无新增运行时依赖。
