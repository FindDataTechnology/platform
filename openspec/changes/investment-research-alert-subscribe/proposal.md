---
stories:
  - us-inv-alert-subscribe
---

# investment-research 告警订阅故事：按系列建订阅 → 异常触发即推送（带系列标识）→ 读回各系列当前告警状态

## Stories

- us-inv-alert-subscribe

## Why

`us-inv-alert-subscribe`（按系列订阅告警，异常先行到达）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

仓内 `investment-research` 已有只读系列检索（`investment-research-series-lookup-evidence`、`investment-research-agent-wiring-evidence`）与告警规则历史回放（`investment-alert-backtest.js`，明确不产生通知），但 `alerts_subscribe` / 告警订阅与触发推送 / 订阅状态读取此前不存在可执行载体：

- `web/public/domains.json:1293` 只有 solves 散文「alerts_subscribe 实测可建订阅」，缺带日期的结构化订阅回执（订阅 id + 触发记录）；
- `web/public/domains.json:1215-1216` 声明「agent 经 MCP 查询系列与告警状态」，但仓内没有任何带日期的告警状态读取回执；
- 2026-12-29 用 operator MCP key 实测 `fd-daas-mcp` 的 `tools/list`：只暴露只读告警工具 `alerts_list_series` / `alerts_get_series_latest` / `alerts_list_alert_rules` / `alerts_list_channels` / `alerts_list_events`，**当前没有 `alerts_subscribe` 工具**（回执里如实记录 `alerts_subscribe_tool_exposed: false`），无法据此拿到上游订阅写回执。

## What Changes

1. `lib/investment-alert-subscribe.js`：按系列告警订阅服务 `createAlertSubscriptionService`（`subscribe` / `evaluate` / `status` / `list` / `get`）：
   - `subscribe({ series: { indicator, source }, rule, channels?, recipient? })`：校验系列/规则/渠道，返回 `subscription_id`（`sub_*`）与订阅快照；缺省规则为「最新日期超过 `max_age_days=7` 天未更新」的新鲜度异常，也支持 `operator + threshold` 阈值规则。
   - `evaluate({ series, latest_date / point.date+value, as_of? })`：评估该系列全部活跃订阅；规则命中生成触发记录 `trigger`（`trg_*`，含 `subscription_id`、`series {indicator, source}`、`series_key`、`triggered_at`、`observed`、`detail`、`summary`），先走 `recordNotifyInLedger` 账本，再经统一 `deliver` 投递；推送消息 `event=investment.series.anomaly`，`payload` 带 `series {indicator, source}` / `series_key` / `indicator` / `source` / `subscription_id` / `trigger_id`，标题与摘要含系列标识与订阅标识；同一异常观测（同指纹）重复评估抑制重复推送；非异常观测把该订阅当前告警状态清回 `normal` 但保留历史 `trigger_count`/`last_triggered_at`。
   - `status(query?)`：按订阅系列聚合，只读返回每个订阅系列的当前告警状态 `alert_status`（`alerting`/`normal`）、`subscription_ids`、`trigger_count`、`last_triggered_at` 与逐订阅明细（`status`、`last_trigger_id`、`last_observation`、`rule`）；可按 `indicator`/`source` 过滤。
2. `server/routes/investment-alert-subscribe.js` + `server.js` 注册：
   - `POST /api/investment-research/alert-subscriptions` 建订阅返回 `subscription_id`；
   - `GET /api/investment-research/alert-subscriptions` 列出订阅；
   - `GET /api/investment-research/alert-subscriptions/status` 读回每个订阅系列的当前告警状态；
   - `POST /api/investment-research/alert-subscriptions/evaluate` 评估观测并触发推送；
   - 非法入参映射 HTTP 400 具名 `error.code`（`INVALID_SERIES` / `INVALID_RULE` / `INVALID_CHANNELS` / `INVALID_OBSERVATION`）。
3. 测试与带日期回执：
   - `lib/investment-alert-subscribe.test.mjs`（订阅校验、阈值/新鲜度触发、账本先行→投递顺序、重复观测抑制、非异常清状态、多系列状态读回、真实 SQLite 站内信落库带系列标识）；`server/routes/investment-alert-subscribe.test.js`（REST 建订阅→触发→状态读回、400 具名错误）。
   - `scripts/capture-investment-research-alert-subscribe.mjs`：经真实 agent 接线 `buildWorkMcpPlan` 连 `fd-daas-mcp`，用活的 `alerts_list_series` 选出目标系列 `astock:000001_close`（latest_date=2026-11-18）；再起真实 loopback HTTP 路由 + 真实通知渠道运行时 + 真实 SQLite 站内信库，实跑建订阅→触发前状态读→新鲜度异常评估触发→触发后状态读，写出 `receipts/alert-subscribe-2026-12-29.json`（订阅 id + 触发记录 + 推送 payload + 账本 envelope + 站内信行 + 前后状态读取；key 不落盘）。
   - `scripts/test-investment-research-stories.mjs` 新增 `us-inv-alert-subscribe.acc-inv-alert-1` / `.acc-inv-alert-2` 判据（回执结构断言 + 真实现路由复跑 + 负例自证）。
   - 不改写 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`：当前基线两份生成物已因前序并行包漂移（`rbac-host-wire-gen.mjs --check` 报 STALE，含多条与投研无关的新路由）；按近期投研包（dashboard/readonly-guard/series-registry/caliber-diff）同样口径只做 `server.js` 最小注册，新增宿主路由动作由 `rbac-host-wire-gen` 后续统一收编，避免修改生成物引入并行冲突。
   - `acceptance.yaml` 声明 2 条场景；蓝图 `us-inv-alert-subscribe` 登记 `links.changes: [investment-research-alert-subscribe]` 并追加 history（故事正文/验收/`status: draft` 不变，不手改 verified）。

## 判据口径

- `acc-inv-alert-1`：Given 回执 `source.alerts_list_series` 是 2026-12-29 真实调用（386 个系列 / observations 320 个，`target={indicator:"000001_close", source:"astock", latest_date:"2026-11-18"}`），订阅请求系列与目标系列一致；When `POST /api/investment-research/alert-subscriptions` 建订阅（stale >7 天），再以其 latest_date 评估；Then 回执带日期 `receipt_date=2026-12-29`，订阅返回 `subscription_id`，触发记录 `trg_*` 关联同一订阅与系列，推送给站内信/账本均带 `series_key=astock:000001_close` + `indicator`/`source` + `subscription_id`（账本先行、`ledger.ok=true`、`delivery.overall_success=true` 且 inbox `persisted=true`、SQLite 站内信行标题/正文含系列标识与订阅 id）；同一判据在真实现 lib+REST 路由复跑（`ledger→deliver` 顺序）且 5 类回执篡改负例均判红。
- `acc-inv-alert-2`：Given 已建订阅；When 触发前 `GET .../alert-subscriptions/status` 与触发后 `GET .../alert-subscriptions/status`；Then 触发前订阅系列 `astock:000001_close` 读回 `alert_status=normal`；触发后读回 `alert_status=alerting`、`subscription_ids` 含订阅 id、`trigger_count>=1`、`last_triggered_at`/`last_trigger_id` 与触发记录一致；真实现复跑双订阅系列（一触发 alerting、一正常 normal），喂新鲜数据后订阅系列当前状态回到 normal 且历史触发计数保留；5 类负例（缺系列/状态改错/缺订阅 id/缺时点/HTTP 500）均判红。

## 非目标与证据边界

- 不修改外部 `fd-daas-mcp` 服务：2026-12-29 实测其 `tools/list` 只有只读告警工具、没有 `alerts_subscribe`，故订阅/触发/状态读取的载体落在本仓平台侧（`lib/investment-alert-subscribe.js` + REST 路由），回执是这条真实载体的带日期真跑（真实 loopback HTTP + 真实 SQLite 站内信 + 真实账本 bridge；账本存储用记录接缝替代 PG 实例），不是 `fd-daas-mcp` 服务端写回执；回执里如实记 `alerts_subscribe_tool_exposed: false`。
- 诊断触发用的是从 `fd-daas-mcp alerts_list_series` 读到的真实 `latest_date=2026-11-18`（as_of=2026-12-29，距今 41 天 > 7 天阈值），不是编造数据点；不伪造外部服务订阅回执。
- 不改 `product-blueprints/*.yaml` 的故事正文与验收场景；不改历史归档；不把故事状态手改成 verified（由 Tide gate/verdict 按证据判定），`status` 保持 `draft`。