---
stories:
  - us-inv-agent-wiring
---

# investment-research agent 接线故事证据：1 条 draft 故事补回执 · 2 场景

## Stories

- us-inv-agent-wiring

## Why

`us-inv-agent-wiring`（把数据系列经 fd-daas-mcp 接进自己的 agent）在蓝图里是 draft：`market-catalog.json` 已有 fd-daas-mcp 在册与 Bearer token 的 `configTemplate`（`configTemplate.url=https://mcp.finddatatech.cloud/fd-daas-mcp/mcp`、`Authorization: Bearer <your_token>`），agent 接线实现也已在 `facet/cli/work-mcp.mjs` 的 `buildWorkMcpPlan`（capability-set/1 选中 MCP 能力 → ACP `mcpServers` 行，取 `configTemplate.url` 并注入操作者自己的 Bearer key，绝不拷贝占位符），但两条验收场景都要求「带日期回执」：

- acc-inv-wire-1 缺 agent 直连 MCP 的带日期回执（既有回执全是 workspace 人工演示链路，web/public/domains.json:1538-1640 的 2026-11-30 记录）；
- acc-inv-wire-2 缺同一系列连续两次调用 `alerts_list_series` 的 latest_date 单调不回退一致性回执。

本 change 用真实接线（不是手写 URL）于 2026-12-27 直连 `https://mcp.finddatatech.cloud/fd-daas-mcp/mcp`：`buildWorkMcpPlan` 解析出 fd-daas-mcp 的 http 行（url 取自 `configTemplate.url`，Authorization 为操作者 Bearer key，回执不含密钥），按 Streamable-HTTP MCP 走完 `initialize` → `notifications/initialized` → `tools/list` → 连续两次 `tools/call alerts_list_series`，把两次原始系列数组存成带日期回执。实测两次各 386 个系列（observations 320 个，较 2026-11-30 的 310 个有增长；另 66 个 scraw_* 表无 indicator/latest_date），三示例系列 000001_close/000001_ma10/000300_close 的 source、row_count、latest_date 与 `demo.expected` 逐项一致（同口径），320 个带日期系列两次调用 latest_date 逐系列相同（不回退）。

## What Changes

1. `openspec/changes/investment-research-agent-wiring-evidence/receipts/agent-direct-alerts-list-series-2026-12-27.json`：2026-12-27 的 agent 直连 MCP 带日期回执（含 call-1 / call-2 两次 `alerts_list_series` 的完整系列数组、wiring 元数据、server/tool 元数据；不含 Bearer 密钥值）。
2. `scripts/capture-investment-research-agent-wiring.mjs`：可复跑的回执采集脚本——真实调用 `buildWorkMcpPlan` 得到行后再走 MCP 协议两次调用；缺 `FACET_MCP_KEY` / `~/.facet/credentials.json` 时退出码 2，不伪造回执。
3. `scripts/test-investment-research-stories.mjs`：追加 `us-inv-agent-wiring` 两条场景判据（结构断言 + 负例自证），原 `us-inv-demo-first-run` 与 `us-inv-series-lookup` 四条判据保持不变：
   - `acc-inv-wire-1`：fd-daas-mcp 在册且 configTemplate 提供 Bearer token 模板 → `buildWorkMcpPlan` 为 claude（http 行）与 doubao（stdio 桥参数）解析出的 url === `configTemplate.url`、Authorization 注入 Bearer key、行里没有 `<your_token>` 占位符且摘要不泄漏 key → 2026-12-27 回执 endpoint/wiring/server/tool 齐全、只读无参、observations 系列 ≥310 且逐条带 indicator/source/latest_date/row_count、三示例系列与 `demo.expected` 逐字段一致（同口径）；6 条负例（endpoint 漂移 / placeholder_replaced=false / 缺 latest_date / 示例行数改错 / 缺第二次调用 / tool 名错）必须判红。
   - `acc-inv-wire-2`：回执两次调用时间递增、series_count 不减、320 个带日期系列逐系列 `latest_date` 不回退（相等或前进）；负例自证：日期改早 / 丢日期 / 缺系列都必须判红。
4. `acceptance.yaml`：2 条 dotted 场景声明（`us-inv-agent-wiring.acc-inv-wire-1/2`）。
5. 蓝图 `product-blueprints/investment-research.yaml` 双侧登记：`us-inv-agent-wiring` 挂 `links.changes: [investment-research-agent-wiring-evidence]`，version 6→7 追加 history；有带日期回执后 status draft→ready（verified 仍由 Tide 证据链判定，不手改 verified）。

## 判据口径

- `acc-inv-wire-1`：`market-catalog.json` 的 fd-daas-mcp `configTemplate.url === https://mcp.finddatatech.cloud/fd-daas-mcp/mcp`、`headers.Authorization === "Bearer <your_token>"`；`buildWorkMcpPlan`（真实接线函数，非复刻）在 claude/doubao 两种 harness 下都从 market-catalog 解析出该 url 且注入 Bearer key、不拷贝占位符；`receipts/...2026-12-27.json` 的 `receipt_date=2026-12-27`、`wiring.source=market-catalog`、`placeholder_replaced=true`、server 含 fd-daas-mcp、tool `alerts_list_series` `readOnlyHint=true` 无参；calls[0].series 中 observations 系列 ≥310 个且逐条字段齐全；三示例系列与 domains.json `demo.expected.zh` 逐字段比对通过（同 us-inv-series-lookup 口径）。
- `acc-inv-wire-2`：回执两调用 `call-1` → `call-2` 时间递增、无 `isError`、第二次系列数不少于第一次；以 table|source|function_name|indicator 为系列键逐系列比较 `latest_date`，`call-2` 不得早于 `call-1`（≥310 个带日期系列参与比较）；示例三系列两次 latest_date 相同；负例：把任一 latest_date 改早、删除 latest_date、删掉一条系列，比较函数必须判红。

## 证据边界

- 2026-12-27 的回执是真实网络调用结果（经真实 `buildWorkMcpPlan` 行连 `mcp.finddatatech.cloud`，MCP `initialize` → `tools/call alerts_list_series` ×2），不是从旧 workspace 演示回执改写来的；复跑需操作者凭据（`FACET_MCP_KEY` 或 `~/.facet/credentials.json`），回执只记 `credential: operator MCP invocation key (value redacted)`，不含密钥。
- 判据脚本离线运行：只读仓内 `market-catalog.json`、`web/public/domains.json` 与该带日期回执，不触网、不读本机凭据；回执日期/字段一旦偏离即红。

## 待办

- [x] 真实接线采集两次连续 `alerts_list_series` 回执（`node scripts/capture-investment-research-agent-wiring.mjs`）
- [x] 探针 2 场景真实锚（`node scripts/test-investment-research-stories.mjs --all`）
- [x] 蓝图双侧登记 + acceptance.yaml 声明