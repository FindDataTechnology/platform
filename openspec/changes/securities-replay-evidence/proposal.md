---
stories:
  - us-sec-deterministic-replay
---

# securities-trading 确定性重放故事证据：同一输入重放同一结果

## Stories

- us-sec-deterministic-replay

## Why

`us-sec-deterministic-replay`（同一输入重放同一策略得到逐笔相同的成交序列；重放引用的行情已被清理时明确报数据缺失并列出缺失区间、不产出缺数据的伪完整结果）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）持续把该故事列为 story gap，蓝图无法把它判成 verified。

仓内已有实现载体与可复跑判据（2026-12-27 pkt-047 落地）：

- `lib/securities-replay.js`：`MarketDataArchive`（按 (symbol, timeframe, ts) 规范化写入；同 ts 同值幂等、异值 `BAR_CONFLICT` 不静默覆盖；`cleanup`/`removeRange` 模拟保留期清档；`missingIntervals` 把缺失槽位合并成连续区间）、`normalizeStrategy`（声明式 `sma_cross`，长-only 金叉买/死叉卖）、`replayStrategy`（1e8 定点 BigInt 价格运算、固定 (ts, symbol, timeframe) 消费顺序、输出 `input_digest`/`result_digest`；缺槽位抛 `ReplayDataMissingError`，不执行策略、不返回任何 fills）；
- `server/routes/securities-replay.js`：`POST /api/securities-trading/market-data`、`POST .../market-data/cleanup`、`GET .../archive`、`POST .../replay/coverage`、`POST .../replay`（缺数据 409 `REPLAY_DATA_MISSING` 带 `missing` 区间，响应不带 fills）；
- 测试：`lib/securities-replay.test.mjs`（9 条）与 `server/routes/securities-replay.test.js`（4 条，含真实 loopback HTTP）；`scripts/test-securities-trading-stories.mjs` 已有 `us-sec-deterministic-replay.acc-sec-replay-1` 与 `.acc-sec-replay-2` 两条场景判据。

缺的是走完 Tide 证据链：`openspec/changes/securities-replay-evidence/` 没有载体 change 与 `acceptance.yaml` 场景声明，`product-blueprints/securities-trading.yaml` 的 `us-sec-deterministic-replay` 没有 `links.changes`。本 change 只做验收收口：对照验收场景核验当前行为、声明可复跑判据、建立 story-evidence change 并登记 `links.changes`，不改重放实现与路由行为，不手改故事 `status: verified`。

## What Changes

1. 新增 `openspec/changes/securities-replay-evidence/acceptance.yaml`：2 条 dotted 场景声明（`us-sec-deterministic-replay.acc-sec-replay-1` / `.acc-sec-replay-2`），以 `command-succeeds` 绑定到 `node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario <id>`。
2. 新增 `specs/securities-replay-evidence/spec.md` 规格增量并同步 `openspec/specs/securities-replay-evidence/spec.md`：锁住两条场景的可执行判据口径（两次重放逐笔全等、乱序写入与 REST 两次调用一致；清档后 `REPLAY_DATA_MISSING` + 缺失区间且无 fills、REST 409 同形）。
3. 在 `product-blueprints/securities-trading.yaml`：
   - 为 `us-sec-deterministic-replay` 登记 `links.changes: [securities-replay-evidence]`（`status: draft` 保持不改，verified 由 Tide gate/verdict 按证据判定）；
   - 蓝图 `version: 6 → 7`，`updated: 2026-12-29`，追加 `history` v7。
4. 补全工作包文档交付物 `docs/tide/sprints/sprint-20261229-000715/pkt-024-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）。

## 判据口径

- `acc-sec-replay-1`：Given 一组确定性行情输入（2026-01-01..2026-01-09 日线，收盘 10/10/10/12/14/10/8/9/12）；When 用 `sma_cross(2,3,100)` 两次重放同一策略（库调用两次 + 乱序写入的独立档案 + REST `POST /api/securities-trading/replay` 两次）；Then 3 笔成交逐笔全等（`BUY 100@12 @ 2026-01-04T00:00:00.000Z → SELL 100@8 @ 2026-01-07T00:00:00.000Z → BUY 100@12 @ 2026-01-09T00:00:00.000Z`，seq/ts/price/quantity/symbol/side 全等），`input_digest`/`result_digest` 相同，fills 数组字节级一致。
- `acc-sec-replay-2`：Given 同一批行情经 `cleanup({before: 2026-01-04T00:00:00Z})` 清理 3 根后只余 6 根；When 发起重放；Then 抛 `ReplayDataMissingError`（code `REPLAY_DATA_MISSING`，message 含「数据缺失」），`missing=[{symbol 600519, timeframe 1d, from 2026-01-01T00:00:00.000Z, to 2026-01-03T00:00:00.000Z, missing_bars 3}]`，错误对象不带 `fills`；REST 返回 409 同形 `error.missing`，响应体无 `fills` 且不含 `side`/`quantity`/`price` 字段（不产出缺数据的伪完整结果）。

## 非目标与证据边界

- 不改 `lib/securities-replay.js`、`server/routes/securities-replay.js`、`server.js` 的运行时代码；复用 2026-12-27 已落地的实现与测试（`lib/securities-replay.test.mjs`、`server/routes/securities-replay.test.js`、`scripts/test-securities-trading-stories.mjs`）。
- 不接实时行情源，不把模拟盘产品本体搬进本仓，不伪造线上实测。
- 不改 `product-blueprints/securities-trading.yaml` 的故事状态（保持 draft），不改历史归档；故事是否 verified 由 Tide gate/verdict 按本 change 的 `acceptance.yaml` 与实测证据判定。