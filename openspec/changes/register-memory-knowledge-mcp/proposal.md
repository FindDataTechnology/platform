stories: [us-ym-admin-surface, us-zk-admin-surface]
---

# Proposal: register-memory-knowledge-mcp — 永忆/知库的 MCP 面进目录与网关 registry

## Why（2026-12-16 05:2x 实测）

用户在 goal 里点名「优化 mcpcli」，实测三段断链：

1. **市场目录里没有**：`market-catalog.json` 的 30 个 MCP server 中 **0 个**
   是永忆（fd-memory / yongyi）或知库（fd-knowledge）。
2. **facet MCP catalog 的本地源也没有**：`facet/mcp-catalog-local.js` 的三源
   （installed / snapshot / registry）里 memory/knowledge 都不在快照。
3. **服务本体是现成的**：`fd-memory` 有 `/mcp`（streamable-http，七工具：query/
   recent/read_page/overview/handoff_list/write_page/handoff_begin），
   `fd-knowledge` 有 `knowledge mcp`（stdio 与 streamable-http，4 只读工具）。
   缺的只是**目录注册**——agent 在市场里看不到，装 pack 时引用不了。

## What Changes

1. **`market-catalog.json` 增两条 mcpServers**：`fd-memory`（描述七工具 + 部署
   形态：本地 49375 / 托管 memory.finddatatech.cloud）与 `fd-knowledge`
   （四只读工具 + 端点形态）。字段集与既有 30 条一致（name/description/tools/
   endpoint/transport），provenance 标 `internal`（不对外宣称公开服务，端点由部署决定）。
2. **`facet/mcp-catalog-local.js` 的快照源自动收录**（它读 market-catalog.json，
   同一次改动的下游；显式加一条单测断言 snapshot 包含两者）。
3. **pack 引用面**：`packs/memory/manifest.json` 与 `packs/knowledge/manifest.json`
   的 mcpServers 增对应 registryName（装 pack → agent 拿到工具面，与技能配套）。
4. **不做**：不新增 MCP 服务进程（两个服务都在产）；不改工具 schema。

## 判据（负例自证）

1. **目录断言**：`node --test scripts/test-market-catalog-mcp.mjs`——market-catalog
   的 mcpServers 含 fd-memory 与 fd-knowledge 且字段集与既有条目同形（18 键投影
   不破）。负例：删掉任一条 → 测试红并点名。
2. **本地 catalog 源**：单测断言 `mcp-catalog-local` 的 snapshot 投影含两条
   （SOURCE_SNAPSHOT 计数 ≥2 增长）。
3. **真端点**：`curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:49375/mcp`
   非 404（streamable-http 面在）；知库 MCP 以 `knowledge mcp --http-port` 起即验。
   负例：本地 fd-memory 停止 → 判据不冒充通过（探针三态）。
