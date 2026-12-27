# investment-research-agent-wiring-evidence Specification

## Purpose

为 `us-inv-agent-wiring` 故事提供契约：把 fd-daas-mcp 接进 agent 的证据以
`market-catalog.json` 的 fd-daas-mcp 在册声明、真实接线函数 `buildWorkMcpPlan`
与 2026-12-27 的 agent 直连 MCP 带日期回执为验收对象，判据离线可复跑、带负例自证。

## ADDED Requirements

### Requirement: agent 直连 fd-daas-mcp 的系列清单以带日期回执与真实接线为证据源

investment-research 蓝图的 `us-inv-agent-wiring` SHALL 以 `market-catalog.json` 的 fd-daas-mcp 在册声明（`configTemplate.url=https://mcp.finddatatech.cloud/fd-daas-mcp/mcp`、`Authorization: Bearer <your_token>` 模板）、真实接线函数 `facet/cli/work-mcp.mjs` 的 `buildWorkMcpPlan`（capability-set/1 选中的 `fd-daas-mcp` → ACP `mcpServers` 行）与 `openspec/changes/archive/2026-12-28-investment-research-agent-wiring-evidence/receipts/` 下带日期的 agent 直连 MCP 回执为验收对象；判据 MUST 是离线可复跑的结构断言，并 MUST 含负例自证。

#### Scenario: agent 用 configTemplate 直连 MCP 调 alerts_list_series，拿到与 us-inv-series-lookup 同口径的系列清单
- **WHEN** 读取 `market-catalog.json` 的 fd-daas-mcp 条目并用 `buildWorkMcpPlan` 解析选中的 fd-daas-mcp 能力，再读取 2026-12-27 的 agent 直连 MCP 回执
- **THEN** `configTemplate.url` 等于 `https://mcp.finddatatech.cloud/fd-daas-mcp/mcp` 且 `headers.Authorization` 是 `Bearer <your_token>` 模板；claude 的 http 行与 doubao 的 stdio 桥参数都取该 url、注入 Bearer key、绝不拷贝 `<your_token>` 占位符且 plan 摘要不泄漏 key；回执 `receipt_date=2026-12-27`、`wiring.source=market-catalog`、`placeholder_replaced=true`、tool=`alerts_list_series` 只读无参；回执 series 中 observations 系列 ≥310 个且逐条带 indicator、source、latest_date（YYYY-MM-DD）、row_count；三示例系列（000001_close 8476 行 2026-11-18、000001_ma10 8459 行 2026-11-06、000300_close 5304 行 2026-11-06，source=astock）与 `demo.expected` 逐字段一致

#### Scenario: 同一系列连续两次调用 alerts_list_series，latest_date 逐系列单调不回退
- **WHEN** 读取回执中连续两次 `alerts_list_series` 调用（call-1 / call-2）的 series 数组，并按 table|source|function_name|indicator 逐系列比较 latest_date
- **THEN** 两次调用时间递增、均无 isError、第二次系列数不少于第一次，≥310 个带日期系列的 latest_date 在第二次不早于第一次（相等或前进），示例三系列两次 latest_date 相同；任一 latest_date 改早、丢失日期或缺少系列时必须判未通（负例自证）