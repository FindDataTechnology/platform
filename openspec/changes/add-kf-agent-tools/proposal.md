## Why

kf 通道现在**只入库、没人读**：消息落库、附件抽成了文本、只读 HTTP 面也齐全，
但 `kfAgentInput` 在生产里**零调用者**（只有测试在调它）。对使用者来说，这个差距很实在：

- 客户发来的报价单已经能被抽成文本，可"谁来读"没有入口；
- 「合规留痕/质检」「商机接住」这两件事本质都是 **agent 去读会话**，而现在
  只能靠人跑 CLI 或者自己拼 HTTP 请求。

存档通道（企微会话存档）早有一条现成的形状：`server/archive/mcp.js` —— stdio 的
**只读** MCP 工具面（`archive_conversations` / `archive_messages` / `archive_search`），
在 `mcp.example.json` 里注册、库路径走 `envRefs`。kf 缺的正是同一件东西。

## What Changes

- 新增 `server/archive/kf/mcp.js`：stdio 只读 MCP 工具面，四个工具
  - `kf_conversations` —— 会话列表（含 48h 回复窗口与是否已错过）
  - `kf_messages` —— 取某会话的消息；**默认只给客户发言**，并可带附件正文
  - `kf_search` —— 检索（含附件正文命中，标出命中在附件里）
  - `kf_attachment` —— 取单条消息的附件正文（有界）
- `kf_messages` 直接复用 `kfAgentInput`，让那个函数第一次有真正的生产调用者；
  附件正文随消息一起给，agent 不必再二次调用就能读到"客户发来的表"。
- `mcp.example.json` 增 `kf` 条目，`KF_DB` 走 `envRefs`（库路径随部署档变化）。
- 文档：`docs/wecom-kf-activate.md` 增"挂上 MCP 让 agent 读"一节。

只手做读：四个工具都没有写入/发送路径。给客户发消息仍然只有 CLI 的
`reply --confirm` 一个入口——这条约束在 MCP 面上同样成立。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `wecom-kf`: 新增「agent 工具面」要求 —— 只读、口径与 HTTP 读面一致、附件正文可达

## Impact

- 代码：新增 `server/archive/kf/mcp.js`；`mcp.example.json` 增一条
- 依赖：`@modelcontextprotocol/sdk`（仓里已在用，存档 MCP 就是它）
- 行为：agent 从此可以按需拉取 kf 会话与附件，不必把整库塞进上下文
- 不改：拉取、回复、只读 HTTP 面、"不承载对外动作"这条约束
