# securities-replay-evidence Specification

## Purpose

锁定 `us-sec-deterministic-replay` 故事的场景判据与双侧登记：同一组确定性行情输入两次重放同一策略成交序列逐笔全等（acc-sec-replay-1）；重放引用的行情已被清理时明确报 `REPLAY_DATA_MISSING` 并列出缺失区间、不产出缺数据的伪完整结果（acc-sec-replay-2）。

## Requirements

### Requirement: us-sec-deterministic-replay 的验收以同一输入两次重放逐笔全等与缺数据显式报缺失为证据源

securities-trading 蓝图的 `us-sec-deterministic-replay` SHALL 以 `lib/securities-replay.js`（`MarketDataArchive` / `normalizeStrategy` / `replayStrategy` / `ReplayDataMissingError`）、`server/routes/securities-replay.js` 的 REST 面以及 `scripts/test-securities-trading-stories.mjs` 的两条场景判据为验收对象；判据 MUST 是可执行断言，成交序列漂移或缺失行情被当成完整结果产出时 MUST 具名报红。

#### Scenario: 同一输入两次重放成交序列逐笔相同

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario acc-sec-replay-1`
- **THEN** 退出 0：2026-01-01..2026-01-09 日线（收盘 10/10/10/12/14/10/8/9/12）驱动 `sma_cross(fast=2, slow=3, quantity=100)` 两次重放产出 3 笔逐笔全等成交（`BUY 100@12 @ 2026-01-04T00:00:00.000Z`、`SELL 100@8 @ 2026-01-07T00:00:00.000Z`、`BUY 100@12 @ 2026-01-09T00:00:00.000Z`，seq/ts/price/quantity/symbol/side 全等）；`input_digest` 与 `result_digest` 相同；乱序写入的独立档案与 REST `POST /api/securities-trading/replay` 两次调用得到同一 fills 序列

#### Scenario: 行情被清理后重放明确报缺失区间且不产出伪完整结果

- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario acc-sec-replay-2`
- **THEN** 退出 0：`cleanup({before: 2026-01-04T00:00:00Z})` 清理 3 根后发起重放被拒，抛 `ReplayDataMissingError`（code `REPLAY_DATA_MISSING`，message 含「数据缺失」与区间端点），`missing=[{symbol 600519, timeframe 1d, from 2026-01-01T00:00:00.000Z, to 2026-01-03T00:00:00.000Z, missing_bars 3}]`，错误对象无 `fills`；REST 返回 409 `error.code=REPLAY_DATA_MISSING` 且 `error.missing` 与库错误一致，响应体不含 `fills` 及 `side`/`quantity`/`price` 字段

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-replay-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/securities-trading.yaml` 的 `us-sec-deterministic-replay` 的 `links.changes` 含 `securities-replay-evidence`，且 status 仍为 draft