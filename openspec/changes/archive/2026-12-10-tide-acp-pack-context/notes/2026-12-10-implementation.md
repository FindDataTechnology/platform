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

## 真机发现（2026-12-10 增补）

- **persona 注入：按 harness 分通道**。claude 的 ACP 适配器读 `_meta.systemPrompt.append`（真跑答出 pack 角色）；**doubao 忽略 `_meta`**（答"我是豆包"）。已加 `promptForHarness` 兜底：非 claude 把 pack systemPrompt 拼进 prompt 文本。重测 doubao → 答「数智分身导师」。两 harness 都 `turn ok · pack digital-twin/mentor`。
- **MCP-over-ACP：wire 正确、消费端不支持**。MCP 行确实随 session/new 发出，但当前本机无 agent 消费 HTTP MCP：claude CLI 版本太旧（<2.1.328 不收 stdin MCP），doubao ACP 仅支持 stdio MCP（拒 type:"http"）。故 4.2/5.3 的"MCP 工具真调用"阻塞在消费端，非注入侧。解锁条件：升级 claude CLI 到 ≥2.1.328，或给 doubao 提供 stdio MCP；否则 harness 不接受时应降级丢 MCP 行让会话继续（记为后续增量）。

## 2026-12-10 收口（升级 + 豆包 MCP）

- **claude CLI 升到 2.1.337**（npm -g @anthropic-ai/claude-code@latest，原 2.1.325）。≥2.1.328 后 claude 能收 stdin MCP：claude + 不可达 MCP pack → **worker 正常起、turn ok、如实报 MCP 连接失败**（4.2 通过）。
- **豆包 MCP**：doubao ACP 的 session/new 只认 stdio MCP（`{name,command,args,env[]}` 无 `type`）；我们发的是 `type:"http"`，豆包拒/挂。本机也没有可指向的 stdio MCP server。故加 **harness-aware 跳过**：`ACP_ACCEPTS_HTTP_MCP` 不含 doubao → 对豆包**不送 MCP 行**（banner 如实说"跳过 N 个 MCP"，persona/技能仍生效），会话不再因 MCP 死。claude 在集合内 → 送。
- 真机双 harness：`turn ok · harness doubao/claude`，persona 都对。
