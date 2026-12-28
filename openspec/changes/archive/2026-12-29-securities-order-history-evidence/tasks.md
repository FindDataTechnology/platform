# Tasks

## 1. 故事证据载体（收口，不重复实现）

- [x] 1.1 核验既有实现与两条验收场景：`lib/securities-order-history.js`（`orderLifecycleFor` / `queryOrderHistory` / `OrderHistoryError`）与 `server/routes/securities-order-history.js`（`GET /api/securities-trading/paper/order-history`、`GET /api/securities-trading/paper/order-history/:orderId`）已基于限价单账本流水提供完整生命周期与跨多日分页回查
- [x] 1.2 新增 `openspec/changes/securities-order-history-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-sec-order-history` 的 `acc-sec-oh-1` / `acc-sec-oh-2` 绑定到 `node scripts/test-securities-trading-stories.mjs --story us-sec-order-history --scenario <id>`
- [x] 1.3 新增 `specs/securities-order-history-evidence/spec.md` 规格增量并同步 `openspec/specs/securities-order-history-evidence/spec.md`：锁住单笔生命周期（时间戳顺序、状态链、终态判定、未知订单 404）与时间范围分页（按订单聚合、总量可见、跨页订单 id 不重复、跨日订单完整生命周期）口径，以及「故事保持 draft、不手改 verified」的证据边界
- [x] 1.4 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`）
- [x] 1.5 在 `product-blueprints/securities-trading.yaml` 的 `us-sec-order-history` 故事登记 `links.changes: [securities-order-history-evidence]`（`status: draft` 保持不变），`version` 9→10 并追加 `history` v10
- [x] 1.6 补全 `docs/tide/sprints/sprint-20261229-061321/pkt-046-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）

## 2. 验证

- [x] 2.1 `node scripts/test-securities-trading-stories.mjs --story us-sec-order-history --scenario acc-sec-oh-1` → `pass`（限价单 `oh-story-1` 提交→挂单 PENDING→撤单 CANCELLED 已撤释放 955；生命周期 `[PLACE 提交 @2026-12-28T01:01:00Z → CANCEL 撤单 @2026-12-28T02:00:00Z]` 状态序列 PENDING→CANCELLED 时间戳严格递增、终态已撤销；范围回查同形，未知订单 404）
- [x] 2.2 `node scripts/test-securities-trading-stories.mjs --story us-sec-order-history --scenario acc-sec-oh-2` → `pass`（跨三日 7 笔订单 page_size=2 分 4 页取回 `[oh-d3-b, oh-span | oh-d3-a, oh-d2-b | oh-d2-a, oh-d1-b | oh-d1-a]`，每页 `total=7`/`total_pages=4`/`has_more` 正确，跨页订单 id 无重复且并集=7 笔；day3 单日回查 `total=3` 命中跨日订单 `oh-span` 并返回完整 `PLACE→CANCEL` 两步生命周期）
- [x] 2.3 `node --test lib/securities-order-history.test.mjs server/routes/securities-order-history.test.js` → `tests 10 / pass 10 / fail 0`（含真实 loopback HTTP）
- [x] 2.4 `node scripts/test-securities-trading-stories.mjs --all` → securities-trading 全部场景判据 `pass`（既有场景无回归）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs securities-order-history-evidence` → `2 scenario declaration(s) valid`
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml`、`openspec validate securities-order-history-evidence --strict`、`openspec validate securities-order-history-evidence --type spec --strict`、`node scripts/openspec-ensure-purpose.mjs --root . --change securities-order-history-evidence` 与 `git diff --check` 均通过
- [x] 2.7 Goal Loop 缺口扫描确认 `us-sec-order-history` 不再以 `no-carrier` 故事缺口出现（links.changes 指向本 change）

## Workflow follow-up

- 后续归档时确认 `specs/securities-order-history-evidence/spec.md` 已与 `openspec/specs/securities-order-history-evidence/spec.md` 同步（已同步落盘），归档后 Goal Loop 扫描不再产出 `us-sec-order-history` 故事缺口。
- 故事 `status` 保持 `draft`，由 Tide gate/verdict 按本 change 的 `acceptance.yaml` 与实测证据判定是否 `verified`；本包未手改。
- 后续改动 `lib/securities-order-history.js` 或 `server/routes/securities-order-history.js` 后，重跑两条场景判据与 10 条单测确认口径未漂移。