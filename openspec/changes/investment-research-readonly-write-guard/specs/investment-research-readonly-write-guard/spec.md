# investment-research-readonly-write-guard Specification

## ADDED Requirements

### Requirement: us-inv-readonly-write-guard 的验收以默认只读凭证查询系列/读订阅告警状态无写入副作用，以及任何写入被拒并明确提示「写入需要单独授权」的带日期拒绝回执为证据源

investment-research 蓝图的 `us-inv-readonly-write-guard` SHALL 以 `lib/investment-readonly-guard.js`（`createReadOnlyGuard`：缺省只读凭证、MCP annotations 优先的工具分类且未知工具 fail-closed、只读调用无写入副作用、写动作在触达服务/上游前 403 具名拒绝并留带日期回执）、`lib/investment-readonly-subscriptions.js`（守卫载体最小告警订阅状态存储：status/list/deliveryLog 纯读，subscribe/evaluate/retryDelivery 写入）与 `server/routes/investment-readonly-guard.js` 的 REST 面为验收对象；只读凭证 MUST 可经守卫调 `alerts_list_series` 与读订阅告警状态且读前后状态/账本/投递不变；任何写入（新建/评估/重试订阅、MCP 写工具）MUST 被 403 拒绝，错误码 `WRITE_REQUIRES_AUTHORIZATION`、提示「写入需要单独授权」，拒绝回执 MUST 带日期、错误码与响应文本，且未执行/未触达服务或上游。

#### Scenario: 只读凭证调 alerts_list_series 查询系列并读订阅告警状态，全程无写入副作用

- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-readonly-write-guard --scenario acc-inv-ro-1`
- **THEN** 退出 0：2026-12-29 带日期回执（`receipts/readonly-write-guard-2026-12-29.json`）记录只读凭证（`scope=read`, `write_authorized=false`）经 `POST /api/investment-research/readonly-guard/tools/call` 调真实 `fd-daas-mcp alerts_list_series`（HTTP 200，`read_only=true`、`write_side_effects=false`、386 个系列/observations 320 个，目标 `astock:000001_close@2026-11-18`）；`GET .../readonly-guard/alert-subscriptions/status` 读回目标系列 `alert_status=normal` 且 `subscription_ids` 含单独写授权建的订阅 id，`state_unchanged=true`、读前后订阅状态快照/账本事件/投递数一致；真实现 lib+REST 复跑一致；负例（去日期/凭证改可写/非只读/副作用/系列清零/缺目标/状态快照不一致/缺系列/alert_status 非法/账本或投递变化/缺单独写授权对照/缺 authorization_id/缺订阅标识）均判红

#### Scenario: 同一只读凭证发起任一写入被拒绝并明确提示「写入需要单独授权」，留下带日期的错误码与响应文本回执

- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-readonly-write-guard --scenario acc-inv-ro-2`
- **THEN** 退出 0：回执记录同一只读凭证发起三条写入——新建订阅（`POST .../readonly-guard/alert-subscriptions`）、评估订阅（`POST .../evaluate`）、MCP 写工具 `alerts_create_alert_rule`（`POST .../readonly-guard/tools/call`）——全部 HTTP 403、`error.code=WRITE_REQUIRES_AUTHORIZATION`、`error.message` 含「写入需要单独授权」；每条拒绝回执含 `receipt_date=2026-12-29`、`denied_at`、`error.code`、`error.message`、`response_text`（含错误码与提示）、`executed=false`、`upstream_called=false`、`side_effects.wrote=false`；写工具尝试 `upstream_calls_delta=0`（未调上游 invoker）；拒绝后订阅状态快照/账本/投递不变、未新增订阅；`GET .../denials` 列出 3 条带日期拒绝回执且含各尝试 denial id；真实现 lib+REST 复跑拒绝成立且不调服务/上游、单独写授权才放行；负例（去日期/改 200/改错误码/改提示/去响应文本/标已执行/标已调上游/缺日期/状态变化/state_unchanged 改 false/账本变化/列表缺条目/写工具标调过上游/删写工具尝试）均判红

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs investment-research-readonly-write-guard`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/investment-research.yaml` 的 `us-inv-readonly-write-guard` 的 `links.changes` 含 `investment-research-readonly-write-guard`，且 status 仍为 draft