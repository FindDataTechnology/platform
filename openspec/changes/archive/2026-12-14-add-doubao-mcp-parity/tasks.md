# 任务：add-doubao-mcp-parity

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 纯函数传输选择模块 + 单测（`facet/cli/acp-mcp-rows.mjs`、`facet/cli/acp-mcp-rows.test.mjs`）— **verify**: `node --test facet/cli/acp-mcp-rows.test.mjs` 且结构性负向判据 `test -f facet/cli/acp-mcp-rows.mjs && ! grep -q resolvedEndpoint facet/cli/acp-mcp-rows.mjs`。契约：`mcpRowsForHarness({harness,rows,bridge,declared})` 只吃 `acpPackMcpServers` 的行（不写第二份端点解析）；负向对照 MUST 含 http 行与输入深等、stdio 行同 name/url/同一 bearer、key 缺失不硬失败、桥缺失或非绝对路径 → `unavailable`、零行 → `none`（全部不可解析时 `reason:"no-endpoints"` 且不猜 URL）
- [ ] 1.2 `facet chat` 接线 + wire e2e（`facet/cli/facet.js`、`facet/cli/acp-pack-context.test.mjs`，consumes 1.1）— **verify**: `node --test facet/cli/acp-pack-context.test.mjs`；e2e MUST 用 `FACET_ACP_BIN` fake agent 抓 `session/new` 真字节：doubao 分支 stdio 行（name/url 与 `acpPackMcpServers` 同源）、claude 分支 http 行不回归、`FACET_NPX_BIN=/nonexistent` 时 `ACP_STDIO_MCP_UNAVAILABLE` 且 `session/new` 根本没发出、全部不可解析时照常起会话且 prompt/banner 不写「会真接入」
- [ ] 2.1 review：对拍 delta 与实现，逐条负向对照 + 发布边界说明 — **verify**: 两组测试全绿 + `notes/review.md` 含「判据」
- [ ] 3.1 verify：strict 复跑 — **verify**: `npx openspec validate add-doubao-mcp-parity --strict`
