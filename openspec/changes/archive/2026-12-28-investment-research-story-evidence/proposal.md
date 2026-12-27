---
stories:
  - us-inv-demo-first-run
---

# investment-research 首跑演示故事证据：1 条 ready 故事 · 2 场景

## Stories

- us-inv-demo-first-run

## Why

`us-inv-demo-first-run`（登录演示工作区，三步跑通首个取数请求）已是 ready，但没有挂任何 change，也没有可执行的场景证据生产者——蓝图无法把它判成 verified。

现有实现已经有对应载体：domains.json 的 `investment-research` 条目带 `demo.entry`（workspace 登录链接）、`demo.steps`（登录 → 粘贴请求 → 对照结果三步）、`demo.cold_start.typical_sec=120`、`demo.expected`（三个示例系列的真实结果 + 出处 `fd-daas-mcp · alerts_list_series` / `as_of=2026-11-30`）与 `demo.channel_evidence.workspace`（2026-11-30 回执）。缺的是把这些判据写成可复跑的探针并走完 Tide 证据链；另外发现登录链接预填的 `prompt=` 仍是 quickstart 文案（「并指出其中一个当前带告警的系列」），与 `demo.prompt`「取其中三个说明指标、行数与最新日期」不一致，点登录入口预填的请求跑不出「你应该看到」的字段——本 change 一并修正 web/facet 两份 domains.json 的 `demo.entry.url` 与 `faces[workspace].url`。

## What Changes

1. `scripts/test-investment-research-stories.mjs`：2 条场景判据（真实载荷结构断言 + 字段逐项比对与负例自证，非静态 grep）。
2. `acceptance.yaml`：2 条 dotted 场景声明（acc-inv-first-1/2）。
3. `web/public/domains.json` + `facet/web/public/domains.json`：investment-research 登录链接（`demo.entry.url`、`faces[workspace].url`）预填 prompt 对齐 `demo.prompt`。
4. 蓝图 `product-blueprints/investment-research.yaml` 故事双侧登记（`links.changes` 挂本 change，v5；status 保持 ready，不手改 verified）。

## 判据口径

- `us-inv-demo-first-run.acc-inv-first-1`：`evidence.public_ok=false` 且 `click_ok=false`（匿名不可达）→ `demo.entry` 为 `platform.finddatatech.cloud/login?domain=investment-research` 的 workspace 登录链接且预填 prompt === `demo.prompt`；3 步步骤、`cold_start.typical_sec=120`（1–3 分钟）；`demo.expected` zh/en 是同一份 3 系列 JSON（000001_close 8476 行 2026-11-18、000001_ma10 8459 行 2026-11-06、000300_close 5304 行 2026-11-06，source=astock），出处 `fd-daas-mcp · alerts_list_series`、`as_of=2026-11-30`；`channel_evidence.workspace` verified_at=2026-11-30 且含 alerts_list_series/310；fd-daas-mcp 在册；facet 副本同源。
- `us-inv-demo-first-run.acc-inv-first-2`：解析 `demo.expected.zh` 逐字段核对 indicator/source/rows/latest，3 系列 × 4 字段 = 12 项逐项一致即判通过；负例自证：把任一字段改错或缺一个系列，比对必须判未通。

## 证据边界

工作区登录与首跑发生在外部产品 platform.finddatatech.cloud（本仓不做登录），故本仓判据落在 domains.json 的真实入口/步骤/冷启动/预期字段/回执载荷与字段比对逻辑；真实取数回执沿用 2026-11-30 的 `channel_evidence.workspace` 与 `demo.expected`，不伪造新的执行结果。

## 待办

- [x] 探针 2 场景真实锚（`node scripts/test-investment-research-stories.mjs --all`）
- [x] 登录链接预填 prompt 对齐 demo.prompt（web + facet 两份）
- [x] 蓝图双侧登记