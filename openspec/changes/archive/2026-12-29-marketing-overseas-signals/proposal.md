---
stories:
  - us-mkt-overseas-signals
---

# Change: marketing-overseas-signals

## Why

故事 `us-mkt-overseas-signals` 要求营销运营按 quickstart「从营销信号里找出最近的境外采购信号，列出来源与时间」查询时，经只读 `marketing-signals` 面（`signals_recent` / `signals_by_entity`）取回真实境外采购/招标信号，每条带来源与时间；出口层不可用、来源未验证或凭据缺失时显式提示不可用/凭据缺失，不伪造信号行，且 `marketing-signals` 只读、无对外触达能力。

此前本仓只有 `web/public/domains.json` 的散文（18.9s / 9 信号）与注解，没有该境外抓取的带日期结构化回执，也没有 `us-mkt-overseas-signals` 的场景判据；`signals_by_entity` 的真实 grouping 形状也没有被归一化，无 token 时错误文案还把上游写成 `market-public`。

## 本次落地

- `lib/marketing-signals.js`：
  - 新增 `extractSignalRows`，同时归一化 `signals_recent`（`signals[]`）与 `signals_by_entity`（`entities[].signals[]`）两种实测形状，每条保留 `source` / `date` / `entity` / `event` / `signal`；`deriveLeadCandidates` 与文本回答同样逐条带来源与时间。
  - 凭据缺失/未授权（HTTP 401/403、`MCP_UNAUTHORIZED`、`MCP_CREDENTIALS_MISSING`）显式归类为 MCP 跳失败：`credentials_missing: true`、`retryable: false`，文本回答直写「凭据缺失或无效」且与「没有信号」区分，`signals=[]` / `leads=[]` 不伪造行。
  - 来源失败原因把 `Connection refused` / `urlopen` / `取数失败` / `failed to fetch` 归到出口层（`failed_hop="egress"`、`EGRESS_ERROR`），部分失败保持 `partial` 且不产出半截线索。
- `server/routes/marketing-signals.js`：未配置 `MARKETING_SIGNALS_MCP_TOKEN` 且无注入 client 时，直接返回 503 `MCP_CREDENTIALS_MISSING` 凭据缺失失败态（不请求、不伪造信号行）；401/403 仍返回 503 `MCP_UNAUTHORIZED`。
- `scripts/probe-marketing-signals.mjs`：新增 `--receipt <path>` 模式，只读抓取 `tools/list`、`signals_recent`（境外源/默认/含 ted）、`signals_by_entity`（境外源/默认）与无凭据失败探针，产出带 `captured_at` 的结构化回执（不写入 token）。
- `openspec/changes/marketing-overseas-signals/receipts/2026-12-29-marketing-signals.json`：2026-12-29 实测回执（`captured_at=2026-12-28T18:31:48.319Z`）。
- `openspec/changes/marketing-overseas-signals/receipts/2026-12-29-marketing-signals-egress-failure.json`：2026-12-29 实测出口层失败回执（`captured_at=2026-12-28T18:32:02.330Z`，`worldbank-procnotices` 全部取数失败 `Connection refused`）。
- `scripts/test-marketing-stories.mjs`：新增 `us-mkt-overseas-signals.acc-mkt-signal-1` / `acc-mkt-signal-2` 两条场景判据，锚定带日期回执 + 实现行为。
- `test/marketing-signals.test.mjs`：补充 `signals_by_entity` 归一化、凭据缺失（路由预检 503 + 上游 401）与出口层 connection refused 归类测试。

## 实测发现（2026-12-29 回执，以实际返回为准）

1. `marketing-signals` 工具面实测只有两只只读工具：`signals_recent` / `signals_by_entity`（`tool_names` 与 `market-catalog.json` 一致），无任何对外触达工具。
2. `signals_recent({sources:["worldbank-procnotices"],limit_per_source:10})` 返回 `status=ok`、5 条真实境外采购公告（世行采购），来源均为 `worldbank-procnotices`，日期均为 `2026-12-16`，实体覆盖 Kenya / Tajikistan / Nigeria / Bosnia and Herzegovina / Mali（每条带 `source`、`date`、`entity`、`event`、`capability`、`signal`）。
3. `signals_recent` 默认（不传 sources）返回 14 条：`worldbank-procnotices` 5 条 + `nfra-penalty` 9 条（默认非纯境外源，境外采购需按 `sources=worldbank-procnotices` 过滤）。
4. `signals_by_entity({sources:["worldbank-procnotices"],limit_per_source:10})` 原始形状为 `{status, entity_count:5, entities:[{entity, signals:[...]}]}`，归一化后同样是 5 条带来源与日期的信号；默认源 `signals_by_entity` 同样 14 条。
5. `sources=["ted","worldbank-procnotices"]` 实测 `ted` 返回 `source not in verified set`（`SOURCE_FAILURE`，境外数据源跳），整体降级为 `partial`（保留 5 条世行信号、不产出半截线索）。
6. 无 bearer token 请求同一 endpoint 实测 HTTP 401，归一化为 `failed@marketing-signals-mcp`（`MCP_UNAUTHORIZED`、`credentials_missing=true`、`signals=0`、`leads=0`），文本回答显式提示凭据缺失并声明不是「没有信号」。
7. 抓取期间出口层实测 `Connection refused`（`worldbank-procnotices: 全部取数失败 — URLError [Errno 111] Connection refused`），归一到 `failed_hop="egress"` / `EGRESS_ERROR`，零信号零线索、带 30 秒重试时机；与 boundaries「境外信号依赖出口层，可能延迟或失败」一致。

## 证据边界

- `product-blueprints/marketing.yaml` 只做 `links.changes` 双侧登记（版本 7→8），故事 `status` 保持 `draft`，不手改 verified（verified 由 Tide 证据链判定）。
- 回执不含 token / Authorization；路由配置只读环境变量 `MARKETING_SIGNALS_MCP_TOKEN`，不借用用户凭据。
- 线上默认源包含 `nfra-penalty`（国内金融处罚，非境外采购），本故事只陈述 `worldbank-procnotices` 的真实境外采购回执，不把它冒充成境外信号。
- 不修改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`（避免重复上次自动落地 main 的合并冲突）。