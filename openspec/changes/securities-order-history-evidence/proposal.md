lane: fix
stories:
  - us-sec-order-history
---

# Change: securities-order-history-evidence

## Why

`us-sec-order-history`（订单生命周期可回查——从提交到成交/撤销全链）的读侧实现与可复跑判据已经落地（sprint-20261229-032154 的 pkt-069）：

- `lib/securities-order-history.js`：`orderLifecycleFor(ledger, orderId)` 以限价单账本流水（`journal`，原始记录）为唯一事实源，按 `seq` 升序投影每笔订单的 `PLACE`/`FILL`/`AMEND`/`CANCEL` 生命周期事件（带 `ts`、`status_before`/`status`/`status_label`、明细与 `type_label`），终态由末条事件/订单快照判定（`FILLED`/`CANCELLED` 为 `terminal=true`）；`queryOrderHistory(ledger, {from,to,page,page_size})` 按 `from`/`to` 闭区间命中订单并**按订单聚合后稳定排序分页**（最近动态在前、同时间戳按 `order_id` 升序），返回 `total`/`total_pages`/`has_more` 与每笔订单完整生命周期 + `matched_events`；未知订单 `ORDER_NOT_FOUND`、非法时间范围 `INVALID_TIME_RANGE`、非法分页 `INVALID_QUERY` 均具名报错。
- `server/routes/securities-order-history.js`：`GET /api/securities-trading/paper/order-history?from=&to=&page=&page_size=`（时间范围分页回查）与 `GET /api/securities-trading/paper/order-history/:orderId`（单笔完整生命周期）；`ORDER_NOT_FOUND → 404`，`INVALID_TIME_RANGE`/`INVALID_QUERY → 400`，只读视图不改账本。
- 测试与探针：`lib/securities-order-history.test.mjs`（6 条）、`server/routes/securities-order-history.test.js`（4 条，含真实 loopback HTTP）、`scripts/test-securities-trading-stories.mjs` 的 `us-sec-order-history.acc-sec-oh-1` 与 `.acc-sec-oh-2` 场景判据。

但蓝图故事 `us-sec-order-history` 没有 `links.changes`，也没有承载它的 story-evidence change 与 `acceptance.yaml`，两条验收场景没有声明到任何可判的 change 上，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）因而持续把它列为 story gap，证据链无法闭合。

本 change 只做验收收口：对照验收场景核验当前行为、声明可复跑判据、建立 story-evidence change 并登记 `links.changes`；不重复大规模实现，不改订单生命周期实现与路由行为，不改故事正文与 `status: draft`（verified 由 Tide gate/verdict 按证据判定，不手改）。

## Stories

- `us-sec-order-history` — 作为交易者，我希望按时间回查订单的完整生命周期（提交、挂单、成交/撤单），以便复盘与审计有原始记录，不只最近一屏。

## What Changes

- 新增 `openspec/changes/securities-order-history-evidence/acceptance.yaml`：2 条 dotted 场景声明（`us-sec-order-history.acc-sec-oh-1` / `.acc-sec-oh-2`），以 `command-succeeds` 绑定到 `node scripts/test-securities-trading-stories.mjs --story us-sec-order-history --scenario <id>`（`expect: "pass"`）。
- 新增 `specs/securities-order-history-evidence/spec.md` 规格增量并同步 `openspec/specs/securities-order-history-evidence/spec.md`：锁住单笔生命周期口径（`PLACE→PENDING` / `FILL→PARTIAL|FILLED` / `AMEND` / `CANCEL→CANCELLED`、时间戳与状态链、终态判定、未知订单 404 `ORDER_NOT_FOUND`）、时间范围分页口径（闭区间、按订单聚合稳定排序分页、`total`/`total_pages`/`has_more`、跨页订单 id 不重复、跨日订单返回完整生命周期与 `matched_events`）与「以可复跑探针与单测为证据、故事保持 `draft`」边界。
- 在 `product-blueprints/securities-trading.yaml`：为 `us-sec-order-history` 登记 `links.changes: [securities-order-history-evidence]`（`status: draft` 保持不变）；蓝图 `version: 9 → 10`、`updated: 2026-12-29`，追加 `history` v10。
- 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`），并补全 `docs/tide/sprints/sprint-20261229-061321/pkt-046-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。

## 判据口径（复用既有实现与探针，不新增产品行为）

- `acc-sec-oh-1`：Given 模拟账户 `pt-oh`（起始现金 100000）与确定性行情 600519 @ 10.5×100（2026-12-28T01:00:00Z），限价单 `oh-story-1`（买 9.5×100，fee 5，ts 2026-12-28T01:01:00Z）提交后挂单 PENDING；When 经 `GET /api/securities-trading/paper/order-history/oh-story-1` 在挂单期间与撤单（2026-12-28T02:00:00Z）后回查；Then 挂单期间 `status=PENDING`、`terminal=false`、生命周期仅 `[PLACE 提交]`；撤单后 `status=CANCELLED`/`status_label=已撤`/`terminal=true`/`terminal_status=CANCELLED`，生命周期 `[PLACE 提交 @2026-12-28T01:01:00Z (null→PENDING 待成交), CANCEL 撤单 @2026-12-28T02:00:00Z (PENDING→CANCELLED 已撤)]` 时间戳严格递增、事件按账本流水 `seq` 升序；提交事件明细冻结现金 955，撤单事件释放 955/撤量 100；时间范围回查返回同一生命周期；未知订单 `ghost-oh` 返回 404 `ORDER_NOT_FOUND`。
- `acc-sec-oh-2`：Given 同一账户在 2026-12-26..2026-12-28 三日间提交 7 笔限价单（含跨日订单 `oh-span`：day1 提交、day3 撤单；以及 `oh-d1-b`/`oh-d2-b`/`oh-d3-b` 当日撤单）；When 经 `GET /api/securities-trading/paper/order-history?from=2026-12-26T00:00:00Z&to=2026-12-28T23:59:59Z&page_size=2&page=1..4` 跨多日分页回查；Then 每页 `total=7`/`total_pages=4`/`has_more` 正确，四页依次为 `[oh-d3-b, oh-span]`、`[oh-d3-a, oh-d2-b]`、`[oh-d2-a, oh-d1-b]`、`[oh-d1-a]`，跨页订单 id 无重复且并集覆盖全部 7 笔；越界页 `page=99` 返回空页且 `total=7`；day3 单日回查 `total=3` 命中跨日订单 `oh-span`（`matched_events=1`）并返回完整 `PLACE→CANCEL` 两步生命周期；day2 单日回查 `total=2`。

## Non-goals

- 不改 `lib/securities-order-history.js`、`server/routes/securities-order-history.js`、`server.js` 的运行时实现（本次只补证据载体与关系登记）；
- 不改 `product-blueprints/securities-trading.yaml` 的故事正文、acceptance 文本与 `status: draft`，不改历史归档或台账来制造完成；
- 不改 `scripts/test-securities-trading-stories.mjs` 的既有判据逻辑（`acc-sec-oh-1` / `acc-sec-oh-2` 已存在且实跑通过）；
- 不触碰 `lib/rbac-host-routes.js`、`rbac/services/facet-host.json` 等并行包常改的宿主路由生成文件。

## Impact

- 文档/规格：`openspec/changes/securities-order-history-evidence/*`、`openspec/specs/securities-order-history-evidence/spec.md`、`product-blueprints/securities-trading.yaml`（links + version 10 + history v10）、`docs/tide/sprints/sprint-20261229-061321/pkt-046-change-summary/instance.json`。
- 代码：无新增/修改运行时代码；验证复用既有 `lib/securities-order-history.test.mjs`（6 条）、`server/routes/securities-order-history.test.js`（4 条，含真实 loopback HTTP）与 `scripts/test-securities-trading-stories.mjs`（`us-sec-order-history.acc-sec-oh-1|acc-sec-oh-2`）。
- 无新增运行时依赖。