# investment-research-series-lookup-evidence Specification

## Purpose

为 investment-research 蓝图的 `us-inv-series-lookup` 故事提供可执行验收契约：以
`domains.json` 的 `investment-research` 条目（登录前置、fd-daas-mcp Bearer 配置、
2026-11-30 双回执、`demo.expected`）与 `market-catalog.json` 的 `fd-daas-mcp` 在册声明为
真实载荷证据源，用机器可读断言（含负例自证与回执文本互证）核对 `alerts_list_series`
返回的 310 个 observations 系列与三个示例系列的行数/最新日期，不伪造新的取数执行结果。

## ADDED Requirements

### Requirement: 系列清单故事的验收以 domains.json 与 market-catalog.json 的真实载荷为证据源

investment-research 蓝图的 `us-inv-series-lookup` SHALL 以 domains.json 的 `investment-research` 条目（`evidence.public_ok/click_ok`、`demo.entry`、`demo.channel_evidence.workspace`、`demo.expected`、`dossier.example_exchange`、`dossier.solves[0]`）与 market-catalog.json 的 `fd-daas-mcp` 在册声明为验收对象；证据 MUST 是机器可读断言，字段对照 MUST 含负例自证，不得伪造新的取数执行结果。

#### Scenario: 调用 alerts_list_series 返回 310 个 observations 系列（含 indicator、source、latest_date 字段口径）
- **WHEN** 读取 investment-research 条目的登录前置、fd-daas-mcp 配置与 2026-11-30 双回执
- **THEN** `evidence.public_ok=false` 且 `click_ok=false`；入口是 platform.finddatatech.cloud 的 workspace 登录链接；`market-catalog.json` 的 fd-daas-mcp 配置 URL 为 `https://mcp.finddatatech.cloud/fd-daas-mcp/mcp` 且带 Bearer 模板；`channel_evidence.workspace` 与 `dossier.example_exchange` 均为 2026-11-30 且写明 `alerts_list_series` 返回 310 个 observations 系列；`solves[0]` 写明 indicator、source、latest_date 字段口径；任一项缺失或漂移即判未通（负例自证）

#### Scenario: 三个系列的行数与最新日期与 demo.expected 一致
- **WHEN** 取 `000001_close`、`000001_ma10`、`000300_close` 核对行数与最新日期
- **THEN** 12 项（3 系列 × 4 字段）与 `demo.expected` 的 indicator/source/rows/latest 逐字段一致——000001_close 8476 行（2026-11-18）、000001_ma10 8459 行（2026-11-06）、000300_close 5304 行（2026-11-06），出处 `fd-daas-mcp · alerts_list_series`，as_of=2026-11-30；并与 `example_exchange` 的 agent 回执文本（zh/en）逐条互证；任一字段改错、缺系列或回执文本漂移即判未通