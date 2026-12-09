# tide-acp-pack-context — 实现记录

## 做了什么

派出去的 ACP worker 现在带与其绑定 pack 的上下文：

- **`facet chat --harness acp --pack <ref> --agent <id>`**：`openAcpSession` 把 pack 的 persona（`_meta.systemPrompt.append`）和 MCP 连接（`session/new mcpServers`）真注入 ACP 会话。新增 `acpPackMcpServers(mcpServers, key)`（facet.js）把 manifest 的 MCP ref 转成 SDK http 行 `{type:"http",name,url,headers:[{name,value}]}`，URL 取 `resolvedEndpoint`，令牌取 `loadCredentials().key`（wgk-）。
- **tide 派发**：
  - `--runner facet`：`facetChatRunner` 透传 `--pack/--agent` 给 `facet chat`（新增 `--pack`/`--agent` 参数到 `tide-run-backlog.mjs`），于是走上面那条真注入。
  - `--runner acp`：新增 `resolvePackContext()` 借 `facet.preparePackTurn` 物化技能 + 拼出 `{acpSystemPrompt, acpMcpServers}`，挂到 `AcpHarnessAdapter` 的 spawnSpec 上。

## 复用（不新造）

- 物化 + systemPrompt：`facet/cli/facet.js::preparePackTurn`（现导出）。
- MCP 行拼装：新 `acpPackMcpServers`，形状对齐 `agent-runner/compose-acp.js::acpMcpServers`（serving 同款 wire）。
- ACP 注入接缝：`agent-runner/harness/acp.js` 的 `acpCreateMeta`（systemPrompt.append）+ `session/new mcpServers`（未改 adapter）。

## 验证（真跑）

`node --test facet/cli/acp-pack-context.test.mjs` 6/6：
- `acpPackMcpServers` wire 形、令牌只在 header、无 endpoint 的 ref 被丢、空输入容错；
- **e2e**：`chat --harness acp --pack <本地 pack>` + fake ACP agent 抓 `session/new`，断言 `mcpServers[0] = {type:http,name:legal,url:...,headers:[Bearer wgk-testkey]}` 且 `_meta.systemPrompt.append` 含 persona。**这是 ACP 线上的实证，不是内部对象**。
- 回归：`scripts/test-facet-cli-chat.mjs` 5/5、`scripts/test-facet-cli-pack.mjs` 不受影响。

## 诚实边界（未做）

- **dsh 不接 MCP**（本案只做 ACP）：dsh 是内建 profile，MCP 行仍"未接入"——banner 按 `mcpConnected` 区分，不假称已接。要 dsh 接 MCP 是另一条线。
- **tide raw-acp 真机一轮**（派真任务→真 ACP agent 用 pack 的 MCP 工具做一步真调用）待集群/真 ACP 环境；chat 路径的等价断言已端到端，raw-acp 与 chat 共用同一 `preparePackTurn`+`acpPackMcpServers`，机制同。
- **MCP 不可达的运行时标注**：令牌缺→空 headers 已实现；服务不可达时 agent 如实 401 是 ACP agent 自己的事，prompt 已改为"若没有某工具别假装"。
