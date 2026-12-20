# Tasks

## 1. 平台义务 MCP 行（acp-obligations + acp-mcp-rows）

- [x] 1.1 新增 `facet/cli/acp-obligations.mjs`（fd-memory http 行 + library 原生 stdio 行；令牌门 + `FACET_MCP_OBLIGATIONS=0` 关闸；脚本定位 4 级回退；env 白名单）
- [x] 1.2 `acp-mcp-rows.mjs`：`HTTP_MCP_HARNESSES` 加 `codex`；`mcpRowsForHarness` 支持原生 `stdioRows` 直通（http/stdio harness 都收，不占 declared 分母）
- [x] 1.3 `facet.js`：`packMcpPlan` 合并义务行并透传 `obligations` 账本；`buildPackSystemPrompt` 追加「平台固有 MCP」段；chat 打印 `MCP·义务` 真话行；CDP 桥通道不装义务行；`MCP server startup failed` 翻译成 `ACP_MCP_START_FAILED`
  - 单测证据：`node --test facet/cli/acp-obligations.test.mjs facet/cli/acp-mcp-rows.test.mjs` 38/38 pass；`acp-pack-context.test.mjs` fake-ACP e2e 抓 session/new：3 行（legal + fd-memory Bearer 岗位令牌 + library stdio 带 PLATFORM_DATA_DIR/LIBRARY_PROJECT_ID），prompt 含「平台固有 MCP」；`FACET_MCP_OBLIGATIONS=0` 回到 1 行
- [x] 1.4 真机证据：fd-memory 本机 49375/mcp 对岗位令牌返回 200（serverInfo fd-memory 0.1.0）；`server/library-mcp.js` 以 `PLATFORM_DATA_DIR=~/.facet/data` 启动并列出 10 个 library_* 工具（236 concepts）；`facet chat --harness doubao` 真 turn → session/new 收到义务行 → 豆包 helper 报 `mcp_server_start_failed / HELPER_UNAVAILABLE`（同上 `doubao mcp register` START_FAILED）→ 新报错 `ACP_MCP_START_FAILED` 可读
- [ ] 1.5 真 turn 工具面双读数（`memory_query` / `search_library` 出现并被调用）：claude / codex 车道待补跑
