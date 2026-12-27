---
stories:
  - us-inv-series-lookup
---

# investment-research 系列清单故事证据：一句话列出投研数据系列，取三个说明指标、行数与最新日期

## Stories

- us-inv-series-lookup

## Why

`us-inv-series-lookup`（发一句「列出最近的投研数据系列」，拿回每个系列的 indicator、source、latest_date 与行数）已是 ready，但没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

本仓已有对应载体与 2026-11-30 真实回执在档：

- `web/public/domains.json` 的 `investment-research` 条目：`dossier.example_exchange`（fd-daas-mcp `alerts_list_series` 返回 310 个 observations 系列，as_of=2026-11-30）、`demo.channel_evidence.workspace`（verified_at=2026-11-30，310 个系列）、`demo.expected`（三个示例系列的行数与最新日期 + 出处 `fd-daas-mcp · alerts_list_series` / `as_of=2026-11-30`）、`dossier.solves[0].evidence`（每个系列含 indicator、source、latest_date）；
- `evidence.public_ok=false` / `click_ok=false`（匿名不可达，进 workspace 需登录）与 `demo.entry`（workspace 登录链接）；
- `market-catalog.json` 的 `fd-daas-mcp` 在册声明（`configTemplate.url=https://mcp.finddatatech.cloud/fd-daas-mcp/mcp`，`Authorization: Bearer <your_token>`）。

缺的是把两条 Given/When/Then 场景写成可复跑的结构断言探针并走完 Tide 证据链。

## What Changes

1. `scripts/test-investment-research-stories.mjs`：新增 `us-inv-series-lookup` 的 2 条场景判据（真实载荷结构断言 + 三系列字段逐项比对 + 回执互证与负例自证），既有 `us-inv-demo-first-run` 2 条判据保持不变。
2. `acceptance.yaml`：2 条 dotted 场景声明（`us-inv-series-lookup.acc-inv-series-1` / `us-inv-series-lookup.acc-inv-series-2`）。
3. 蓝图 `product-blueprints/investment-research.yaml` 的 ready 故事 `us-inv-series-lookup` 双侧登记（`links.changes` 挂本 change，版本 5→6；status 保持 ready，不手改 verified）。

## 判据口径

- `us-inv-series-lookup.acc-inv-series-1`：登录前置（`evidence.public_ok=false` / `click_ok=false`，`demo.entry` 为 `platform.finddatatech.cloud/login?domain=investment-research` 的 workspace 登录链接且预填 prompt === `demo.prompt`，`demo.channels` 含 workspace）+ fd-daas-mcp 在册（`configTemplate.url` 精确等于 `https://mcp.finddatatech.cloud/fd-daas-mcp/mcp`、`Authorization` 是 Bearer 模板、`dossier.included.mcp` 含 `fd-daas-mcp`、`entry.url` 同源）+ 双回执（`channel_evidence.workspace` verified_at=2026-11-30 且含 `alerts_list_series`/`310`；`dossier.example_exchange` as_of=2026-11-30、user turn 是同一现场请求、agent turn zh/en 写明 310 个 observations 系列；`solves[0]` zh/en 写明 indicator、source、latest_date 字段口径）+ web/facet 两份 domains.json 同源；7 条负例自证（匿名前置改写、入口类型错、缺 Bearer、310→309×2、as_of 漂移、缺字段口径）必须判未通。
- `us-inv-series-lookup.acc-inv-series-2`：解析 `demo.expected.zh/en`，三个系列（`000001_close` 8476 行 2026-11-18、`000001_ma10` 8459 行 2026-11-06、`000300_close` 5304 行 2026-11-06）× indicator/source/rows/latest = 12 项逐项一致，且与 `example_exchange` agent 回执文本（zh/en）逐条互证；出处 `source=fd-daas-mcp · alerts_list_series`、`as_of=2026-11-30`；负例自证（行数/最新日期/来源/指标改错、缺系列、回执文本改写）必须判未通。

## 证据边界

工作区登录与 `alerts_list_series` 调用发生在外部产品 mcp.finddatatech.cloud / platform.finddatatech.cloud（本仓不做登录、也不重实现 fd-daas-mcp），故本仓判据落在 domains.json 与 market-catalog.json 的真实入口/配置/回执载荷与字段比对逻辑；真实取数回执沿用 2026-11-30 的 `channel_evidence.workspace`、`example_exchange` 与 `demo.expected`，不伪造新的执行结果。

## 待办

- [x] 探针 2 场景真实锚（`node scripts/test-investment-research-stories.mjs --all`）
- [x] 蓝图双侧登记