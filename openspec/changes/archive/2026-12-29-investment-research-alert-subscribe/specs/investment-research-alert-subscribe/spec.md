# investment-research-alert-subscribe Specification

## Purpose

us-inv-alert-subscribe（按系列订阅告警，异常先行到达）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

## ADDED Requirements

### Requirement: us-inv-alert-subscribe 的验收以按系列建订阅返回订阅标识、异常触发账本先行推送（带系列标识）与按订阅读回告警状态为证据源

investment-research 蓝图的 `us-inv-alert-subscribe` SHALL 以 `lib/investment-alert-subscribe.js`（`createAlertSubscriptionService`）与 `server/routes/investment-alert-subscribe.js` 的 REST 面为验收对象；订阅缺系列/规则/渠道非法 MUST 具名 400 报错且不落订阅；触发推送 MUST 带系列标识（`series {indicator, source}` / `series_key`）与订阅标识、账本先行再投递真实站内信；状态读取 MUST 读回每个订阅系列的当前告警状态且随异常/正常观测变化。

#### Scenario: 对指定系列建订阅返回订阅标识，系列异常触发推送且推送带系列标识

- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-alert-subscribe --scenario acc-inv-alert-1`
- **THEN** 退出 0：2026-12-29 带日期回执（`receipts/alert-subscribe-2026-12-29.json`）记录真实 `fd-daas-mcp alerts_list_series` 目标系列 `astock:000001_close`（latest_date=2026-11-18）、`POST /api/investment-research/alert-subscriptions` 返回 `subscription_id`、新鲜度异常评估触发 `trigger` 记录；推送 `event=investment.series.anomaly` 的 `payload` 与站内信标题/正文均含 `series_key=astock:000001_close` + `indicator`/`source` + `subscription_id`，账本 envelope 先落（`ledger.ok=true`）且 inbox 投递 `persisted=true`；真实现路由复跑同链路 `ledger→deliver`；回执去日期/去订阅 id/去触发记录/推送丢系列标识/投递失败负例均判红

#### Scenario: 已有按系列订阅时读回每个订阅系列的当前告警状态

- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-alert-subscribe --scenario acc-inv-alert-2`
- **THEN** 退出 0：触发前 `GET /api/investment-research/alert-subscriptions/status` 读回订阅系列 `astock:000001_close` 当前状态 `alert_status=normal`；触发后同一端点读回 `alert_status=alerting`、`subscription_ids` 含订阅 id、`trigger_count>=1`、`last_triggered_at` 与 `last_trigger_id` 与触发记录一致；真实现双订阅系列复跑读回 alerting/normal 并随新鲜数据回到 normal（历史计数保留）；缺系列/状态改错/缺订阅 id/缺触发时点/HTTP 500 负例均判红

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs investment-research-alert-subscribe`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/investment-research.yaml` 的 `us-inv-alert-subscribe` 的 `links.changes` 含 `investment-research-alert-subscribe`，且 status 仍为 draft