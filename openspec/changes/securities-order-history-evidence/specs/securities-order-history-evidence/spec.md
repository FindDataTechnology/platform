# Delta for securities-order-history-evidence

## Purpose

锁定 securities-trading 故事 `us-sec-order-history`（订单生命周期可回查——从提交到成交/撤销全链）的两条验收场景口径与可复跑证据边界：以既有 `lib/securities-order-history.js` 的读侧视图（`orderLifecycleFor` / `queryOrderHistory`）与 `server/routes/securities-order-history.js` REST 面，基于 `PaperLimitOrderLedger` 账本流水（`journal`，原始记录）回查单笔订单完整生命周期与跨多日时间范围分页；用 `scripts/test-securities-trading-stories.mjs` 的 `acc-sec-oh-1` / `acc-sec-oh-2` 产出真实读数，故事保持 `draft`。

## ADDED Requirements

### Requirement: 单笔订单生命周期回查覆盖提交→挂单→撤单全链，各状态带时间戳且终态可判定

订单生命周期回查 SHALL 以限价单账本流水（`journal`，原始记录）为唯一事实源，按订单号返回按账本顺序（`seq` 升序）排列的完整生命周期事件：`PLACE`（提交，状态 `PENDING` 待成交/挂单）、`FILL`（成交，状态 `PARTIAL`/`FILLED`）、`AMEND`（改单）、`CANCEL`（撤单，状态 `CANCELLED` 已撤）；每条事件 MUST 带时间戳 `ts` 与 `status_before`/`status`/`status_label` 状态链，终态 MUST 由末条事件/订单快照判定（`FILLED`/`CANCELLED` 为 `terminal=true`）；未知订单号 MUST 具名 `ORDER_NOT_FOUND`（REST 404），不得静默成功或返回空生命周期。

#### Scenario: 限价单提交→挂单→撤单后回查生命周期完整且终态为已撤销（acc-sec-oh-1）

- **GIVEN** 模拟账户 `pt-oh`（起始现金 100000）与确定性行情 600519 @ 10.5×100（2026-12-28T01:00:00Z）；一笔限价单 `oh-story-1`（买 9.5×100，fee 5，ts 2026-12-28T01:01:00Z）提交后挂单 PENDING，再于 2026-12-28T02:00:00Z 撤单
- **WHEN** 经 `GET /api/securities-trading/paper/order-history/oh-story-1` 回查该订单（挂单期间与撤单后）
- **THEN** 退出 0：挂单期间回查 `status=PENDING`、`terminal=false`、生命周期仅 `[PLACE 提交]`；撤单后回查 `status=CANCELLED`/`status_label=已撤`/`terminal=true`/`terminal_status=CANCELLED`，生命周期为 `[PLACE 提交 @2026-12-28T01:01:00Z (status_before=null → PENDING 待成交), CANCEL 撤单 @2026-12-28T02:00:00Z (PENDING → CANCELLED 已撤)]`，时间戳严格递增、事件按账本流水 `seq` 升序；提交事件明细冻结现金 955，撤单事件释放 955/撤量 100；时间范围回查返回同一生命周期，未知订单 `ghost-oh` 返回 404 `ORDER_NOT_FOUND`

### Requirement: 时间范围回查按订单聚合分页，总量可见且跨页订单 id 不重复

时间范围回查 SHALL 接受 `from`/`to` 闭区间（必填 ISO 时间，非法或倒序 MUST 具名 `INVALID_TIME_RANGE` 400）与 `page`/`page_size`（正整数，`page_size` 默认 20、上限 100，非法 MUST `INVALID_QUERY` 400）；命中任一生命周期事件落在范围内的订单 MUST 先按订单聚合再稳定排序（最近有动态在前，同时间戳按 `order_id` 升序）后分页，返回 `total`/`total_pages`/`has_more`，跨页订单 id MUST 不重复；每笔命中订单 MUST 返回完整生命周期（含范围外的早期事件）与 `matched_events`；越界页 MUST 返回空页但保留总量。

#### Scenario: 跨多日时间范围分页回查，总量可见且跨页订单 id 不重复（acc-sec-oh-2）

- **GIVEN** 模拟账户 `pt-oh` 在 2026-12-26..2026-12-28 三日间提交 7 笔限价单（含跨日订单 `oh-span`：day1 提交、day3 撤单；以及 `oh-d1-b`/`oh-d2-b`/`oh-d3-b` 当日撤单）
- **WHEN** 经 `GET /api/securities-trading/paper/order-history?from=2026-12-26T00:00:00Z&to=2026-12-28T23:59:59Z&page_size=2&page=1..4` 跨多日分页回查
- **THEN** 退出 0：每页 `total=7`/`total_pages=4`/`has_more` 正确，四页依次为 `[oh-d3-b, oh-span]`、`[oh-d3-a, oh-d2-b]`、`[oh-d2-a, oh-d1-b]`、`[oh-d1-a]`，跨页订单 id 无重复且并集覆盖全部 7 笔；越界页 `page=99` 返回空页且 `total=7`；day3 单日回查 `total=3` 命中跨日订单 `oh-span`（`matched_events=1`）并返回完整 `PLACE→CANCEL` 两步生命周期；day2 单日回查 `total=2`

### Requirement: 故事场景判据以可复跑探针与单测为证据，不手改故事状态

`us-sec-order-history` 的两条场景判据 SHALL 由 `node scripts/test-securities-trading-stories.mjs --story us-sec-order-history --scenario acc-sec-oh-1|acc-sec-oh-2` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；`lib/securities-order-history.test.mjs` 与 `server/routes/securities-order-history.test.js` 单测/路由测试（含真实 loopback HTTP）MUST 保持通过。故事 `status` MUST 保持 `draft`，不得手改 `verified`（由 Tide gate/verdict 按场景证据判定）。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-order-history-evidence` 并检视 `product-blueprints/securities-trading.yaml`
- **THEN** 2 条 dotted 场景声明 valid；`us-sec-order-history` 的 `links.changes` 含 `securities-order-history-evidence`；故事 `status` 仍为 `draft`（不手改 `verified`）