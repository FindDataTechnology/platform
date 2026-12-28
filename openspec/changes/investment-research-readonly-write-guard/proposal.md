---
stories:
  - us-inv-readonly-write-guard
---

# investment-research 只读边界故事：默认只读凭证查询系列/读告警无副作用，任何写入被拒并明确提示「写入需要单独授权」（带日期拒绝回执）

## Stories

- us-inv-readonly-write-guard

## Why

`us-inv-readonly-write-guard`（查询与告警读取只读，写入须单独授权）是 draft、没有挂任何 change，也没有活跃/已归档载体 change——蓝图无法把它判成 verified：

- `web/public/domains.json:1254-1255` 只有 faq 散文「查询与告警读取只读；写入需要单独授权」，没有可执行的只读守卫载体；
- 2026-12-29 实测 `fd-daas-mcp` 的 `tools/list`：暴露 29 个工具，其中 `readOnlyHint=true` 的 26 个（含 `alerts_list_series` / `alerts_get_series_latest` / `alerts_list_alert_rules` / `alerts_list_channels` / `alerts_list_events`），另有 3 个（`daas_list_source_tables` / `dashboard_list_databases` / `dashboard_query_table`）上游明确 `readOnlyHint=false`；没有订阅写入工具；但平台侧此前没有统一的只读凭证判定、未知工具 fail-closed、写入拒绝回执（错误码 + 响应文本 + 日期）；
- 当前 main 没有 `lib/investment-alert-subscribe.js`（那是并行工作包的未合并改动），本包不依赖未合并代码：只读守卫载体自带最小告警订阅状态存储 `lib/investment-readonly-subscriptions.js`（subscribe / evaluate / retryDelivery 是写动作，status / list / deliveryLog 是纯读），以它在读状态与拒绝写入上验证守卫边界。

## What Changes

1. `lib/investment-readonly-guard.js`：只读访问守卫 `createReadOnlyGuard`（`SCHEMA=investment-readonly-guard/1`，拒绝回执 `investment-readonly-denial/1`）：
   - 授权缺省只读（`scope=read`, `write_authorized=false`）；只有显式单独授权（`{ scope: "write" }` 或 `{ write_authorized: true }`，可带 `authorization_id`）才允许写入；
   - 工具分类 `classifyTool`：优先读 MCP `tools/list` annotations——`readOnlyHint=true` 且非 `destructiveHint=true` 才是读；`readOnlyHint=false` 或 destructive 一律写；缺 annotations 时以 2026-12-28/29 实测的 26 个只读工具集合兜底；未知工具 fail-closed 按写处理；
   - `callTool`：只读工具透传执行并标 `read_only:true` / `write_side_effects:false`；写工具在调用 `invoke` 之前被拒（403），回执带 `error.code=WRITE_REQUIRES_AUTHORIZATION`、`error.message=写入需要单独授权`、`response_text`（JSON 含错误码与提示）、`receipt_date`、`executed:false`、`upstream_called:false`、`side_effects.wrote:false`；
   - `readSubscriptionStatus`：默认只读读回订阅告警状态，读前后取订阅状态快照 `snapshotSubscriptionState`（订阅列表 + 投递日志），响应带 `state_unchanged` 与 `write_side_effects`，读不触发账本/投递；
   - `writeSubscription`：`alert_subscription.create/evaluate/retry` 三个写动作，只读凭证在调用订阅服务之前 403 具名拒绝（不落订阅、不触发账本/投递），单独写授权才执行；`listDenials` 按日期/动作/工具/错误码检索带日期的拒绝回执；`policy` 返回策略口径。
2. `lib/investment-readonly-subscriptions.js`：只读守卫载体的最小告警订阅状态存储（`SCHEMA=investment-readonly-subscriptions/1`）：
   - `subscribe` 校验系列并写订阅状态；`evaluate` 对过期系列可触发一次（写状态/调记录/调投递）；`retryDelivery` 追加补投日志；`status` / `list` / `deliveryLog` 是纯读，不改状态；非法入参抛具名 `ReadonlySubscriptionValidationError`（`INVALID_SERIES` / `INVALID_RULE` / `INVALID_CHANNELS` / `INVALID_OBSERVATION`）。
3. `server/routes/investment-readonly-guard.js` + `server.js` 注册：
   - `GET /api/investment-research/readonly-guard/policy`；
   - `POST /api/investment-research/readonly-guard/tools/call`（`{tool, arguments?, grant?, tool_def?}`）：只读工具经注入的 `toolInvoker` 调上游；写工具 403 具名拒绝；
   - `GET /api/investment-research/readonly-guard/alert-subscriptions/status`：只读读回告警状态，带读前后快照与 `state_unchanged`；
   - `POST /api/investment-research/readonly-guard/alert-subscriptions` / `/evaluate` / `/retry`：只读凭证 403 具名拒绝且不调订阅服务；带单独写授权才执行；
   - `GET /api/investment-research/readonly-guard/denials`：列出带日期的拒绝回执；
   - 非法工具名 400 `INVALID_TOOL`，缺执行器 503 `TOOL_INVOKER_UNAVAILABLE`，订阅校验错误保持 400 具名 `error.code`。
   - `server.js` 只加一条 import 与一次 `registerInvestmentReadonlyGuardRoutes(ctx)` 注册；为避开上次落地冲突，不修改 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`（基线已因其他已合并包漂移，本包不扩大冲突面）。
4. 测试与带日期回执：
   - `lib/investment-readonly-guard.test.mjs`（分类/授权缺省只读/只读调用/写工具不触达上游/写授权对照/读状态无副作用快照与偷改检测/只读写三动作拒绝不调服务/拒绝回执字段/负例）；
   - `lib/investment-readonly-subscriptions.test.mjs`（订阅写状态、纯读快照一致、evaluate 触发与 retry 补投、非法入参具名错误）；
   - `server/routes/investment-readonly-guard.test.js`（REST policy、tools/call 读放行与写拒绝、503 缺执行器、订阅只读状态读回、只读写 403 不落库不触发账本投递、拒绝回执列表、写授权 400 校验透传）；
   - `scripts/capture-investment-research-readonly-write-guard.mjs`：经真实 agent 接线 `buildWorkMcpPlan` 连 `fd-daas-mcp` 实测 `tools/list`，再起真实 loopback HTTP 路由（真守卫 + 真订阅状态存储 + 真 MCP invoker）：只读凭证经 `POST .../readonly-guard/tools/call` 调活的 `alerts_list_series`（386 个系列 / observations 320 个 / 目标 `astock:000001_close` latest_date=2026-11-18）→ 单独写授权建订阅作读目标 → 只读 GET 订阅告警状态（`alert_status=normal`，读前后快照/账本/投递不变）→ 同只读凭证发起新建订阅/评估订阅/`alerts_create_alert_rule` 写工具三条写入全 403 且 `upstream_called=false`、状态不变 → GET 拒绝回执列表；写出 `receipts/readonly-write-guard-2026-12-29.json`（key 不落盘）；
   - `scripts/test-investment-research-stories.mjs` 新增 `us-inv-readonly-write-guard.acc-inv-ro-1` / `.acc-inv-ro-2` 判据（回执结构断言 + 真实现 lib+路由复跑 + 负例自证）；
   - `acceptance.yaml` 声明 2 条场景；蓝图 `us-inv-readonly-write-guard` 登记 `links.changes: [investment-research-readonly-write-guard]` 并追加 history v9（故事正文/验收/`status: draft` 不变，不手改 verified）。

## 判据口径

- `acc-inv-ro-1`：Given 回执 `credential={scope:"read", write_authorized:false}` 且 `receipt_date=2026-12-29`；When 只读凭证经守卫 `POST /api/investment-research/readonly-guard/tools/call` 调真实 `fd-daas-mcp alerts_list_series`（HTTP 200，`read_only=true`、`write_side_effects=false`、`executed=true`、`upstream_called=true`，386 个系列/observations 320 个，目标 `astock:000001_close@2026-11-18`）并 `GET .../readonly-guard/alert-subscriptions/status` 读订阅告警状态（HTTP 200，`read_only=true`、`state_unchanged=true`、`write_side_effects=false`，目标系列 `alert_status=normal`、`subscription_ids` 含 setUp 单独写授权建的订阅 id）；Then 查询成功返回系列与告警状态，读路径状态快照/账本事件/投递数前后一致（全程无写入副作用）；单独写授权建订阅对照成功；真实现 lib+REST 复跑一致；负例（去日期/凭证改可写/非只读/副作用/系列清零/缺目标/状态快照不一致/缺系列/账本或投递变化/缺单独写授权对照）均判红。
- `acc-inv-ro-2`：Given 同一只读凭证（`scope=read`, `write_authorized=false`）；When 发起三条写入——`POST .../readonly-guard/alert-subscriptions`（新建订阅）、`POST .../evaluate`（评估/修改订阅状态）、`POST .../tools/call` 调写工具 `alerts_create_alert_rule`；Then 三条全部 HTTP 403、`error.code=WRITE_REQUIRES_AUTHORIZATION`、`error.message` 含「写入需要单独授权」；每条拒绝回执含 `receipt_date=2026-12-29`、`denied_at`、`error.code`、`error.message`、`response_text`（含错误码+提示）、`executed=false`、`upstream_called=false`、`side_effects.wrote=false`；MCP 写工具尝试 `upstream_calls_delta=0`（未触达上游 invoker）；拒绝后订阅状态快照/账本/投递不变、未新增订阅；`GET .../denials` 列出 3 条带日期拒绝回执且含各尝试 denial id；真实现 lib+REST 复跑拒绝成立不调服务/上游、单独写授权才放行；负例（去日期/改 200/改错误码/改提示/去响应文本/标已执行/标已调上游/缺日期/状态变化/账本变化/列表缺条目/写工具调过上游/删写工具尝试）均判红。

## 非目标与证据边界

- 不修改外部 `fd-daas-mcp` 服务，也不向它发送真实写调用（避免误改上游数据/订阅状态）：2026-12-29 实测 `tools/list` 只暴露 29 个工具（26 个 `readOnlyHint=true`；3 个 `readOnlyHint=false`；无订阅写工具）。MCP 写工具拒绝示例 `alerts_create_alert_rule` 取自仓内 `market-annotations.json` 的工具目录，由平台守卫在调用上游前挡下（回执记 `upstream_called=false`、`upstream_calls_delta=0`），不是上游服务端写拒绝回执。
- 订阅新建/评估的拒绝回执来自本仓真实载体（守卫 lib + 真实 loopback HTTP 路由 + 守卫自带最小告警订阅状态存储），是带日期的真实拒绝回执（错误码 + 响应文本 + 未执行/状态不变），不是 faq 散文；回执中只读凭证用 `scope=read, write_authorized=false` 表达，守卫默认缺省即只读；操作者 MCP key 仅用于活的只读 `alerts_list_series` 调用，不落盘。
- 不改 `product-blueprints/*.yaml` 的故事正文与验收场景；不改历史归档；不把故事状态手改成 verified（由 Tide gate/verdict 按证据判定），`status` 保持 `draft`。
- 不覆盖 `lib/investment-alert-subscribe.js`（并行包未合并改动）；若后续该包落地，守卫 REST 面接受注入 `ctx.alertSubscriptionService`，可平滑接入。