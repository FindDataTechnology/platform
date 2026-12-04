# Proposal

## Why

MCP 素材页不嵌入工具面，而 `llms.txt` 明确声称「工具已嵌入每页」——单页自足契约被证伪，且是可机器核对的假声明：

- spec `agent-materials-plaza`：「Each MCP server's material page SHALL embed its full public tool surface (names + descriptions + total count)」。
- 实际 `scripts/plaza-export.mjs:796` 的 MCP 页只输出 `- Public tools: ${m.toolCount}`，工具名/描述完全不渲染；`contentsSection`(`:764-779`) 只对 pack 生效。
- 真机 `materials/mcp-capability-catalog.md` 正文只有 `- Public tools: 4`，而 `catalog.json` 该条目 `tools` 含 `list_capabilities/serving_edges/has_serving_edge/resolve_for`（工具面真实存在却未上页）。
- `plaza-export.mjs:873` 却在 `llms.txt` 写死 `## MCP servers (31 — 555 public tools embedded per page)`——假声明。G3 lint 只查三个小标题、不查工具面，恒绿。

## What Changes

- `buildMaterialPages`/`contentsSection` 增加 MCP 分支：把 `m.tools` 逐条 `- name — description` 列出（catalog 已带全量 tools），保留计数/license/provider。
- 或删掉 `llms.txt` 的 "embedded per page" 措辞（二选一，建议前者对齐 spec）。
- G3/lint 增加负例断言：MCP 页缺工具名即红，防再退。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `agent-materials-plaza` 的 MCP 工具面嵌入要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `scripts/plaza-export.mjs`（contentsSection、llms.txt 文案、lint）。
- 影响人群：AI 读者/爬虫（单页回答「要不要连、能用哪些工具」）。

**Non-goals**：不改 tool 数据源；不改 pack 页内容。
