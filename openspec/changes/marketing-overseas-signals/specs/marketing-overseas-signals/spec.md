# marketing-overseas-signals Specification

## Purpose

补齐 `us-mkt-overseas-signals`（经出口层取回境外采购与招标信号）的最小实现与场景证据：按 quickstart「从营销信号里找出最近的境外采购信号，列出来源与时间」查询只读 `marketing-signals` 面（`signals_recent` / `signals_by_entity`），返回每条带来源与时间的境外采购/招标信号；出口层不可用、来源未验证或凭据缺失时显式提示不可用/凭据缺失，不伪造信号行。

## ADDED Requirements

### Requirement: 经只读 marketing-signals 面取回境外采购/招标信号，每条带来源与时间

`GET /api/solution/marketing/signals` 与 `queryMarketingSignals` / `buildSignalsPayload` SHALL 调用只读 `marketing-signals` MCP 面（`signals_recent` / `signals_by_entity`），把两种实测响应形状（`signals[]` 与 `entities[].signals[]`）归一化为带 `source`、`date`、`entity`、`event`、`signal` 的信号行；文本回答 SHALL 逐条列出来源与时间；完整 `ok` 结果 SHALL 产出带 `source` / `date` / `signal` 的完整线索候选。

#### Scenario: acc-mkt-signal-1

- **WHEN** 按 quickstart「从营销信号里找出最近的境外采购信号，列出来源与时间」查询（`sources=worldbank-procnotices` 或默认源中的境外采购源）
- **THEN** 返回境外采购/招标信号，每条带来源（`worldbank-procnotices`）与时间（`date`，如 2026-12-16）；2026-12-29 带日期回执记录 `signals_recent` 5 条真实世行采购公告（Kenya / Tajikistan / Nigeria / Bosnia and Herzegovina / Mali）及 `signals_by_entity` 同形状 5 条；工具面只有 `signals_recent` / `signals_by_entity` 两只只读工具

### Requirement: 出口层不可用、来源失败或凭据缺失时显式提示，不伪造信号行

当出口层不可用（超时或连接拒绝）、境外来源失败或凭据缺失时，查询 SHALL 返回显式失败或降级状态：凭据缺失/未授权（HTTP 401/403、`MCP_CREDENTIALS_MISSING`）SHALL 标记 `credentials_missing=true`、`retryable=false` 并在文本回答中写明「凭据缺失」；出口层失败 SHALL 点名 `failed_hop="egress"` 并给重试时机；所有失败态的 `signals=[]`、`leads=[]`，不得伪造信号行；部分来源失败 SHALL 保持 `partial` 且不产出半截线索。

#### Scenario: acc-mkt-signal-2

- **WHEN** 出口层不可用或凭据缺失时请求境外信号
- **THEN** 显式提示境外信号不可用/凭据缺失（不是「没有信号」），`signals=[]`、`leads=[]`；2026-12-29 带日期回执记录无 token 实测 HTTP 401 → `failed@marketing-signals-mcp`（`MCP_UNAUTHORIZED`、`credentials_missing=true`、0 行 0 线索）；`ted` 未验证源 → `degraded partial` 无 ted 伪造行；出口层 `Connection refused` → `failed@egress`（`EGRESS_ERROR`、0 行 0 线索、重试 30 秒）；`marketing-signals` 定义为只读、无任何对外触达能力