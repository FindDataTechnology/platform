# 侧栏不再为 5,634 条排期轮次付 1.6MB 一次

## Why

**2026-11-20 本机实测**（`:3000`，真浏览器 + 真 WS 帧计数）：

| 项 | 实测 |
|---|---|
| 一次冷开收到的 `sessions` 帧 | **3 帧 × 1,652,655 B ≈ 5.0 MB** |
| 其中真实用户对话 | **43 行** |
| 其中排期轮次 | **5,634 行** |
| 侧栏每组实际渲染 | `slice(0, 5)` → **5 行** |

`chat_sessions` 里 99.2% 的行是 `cron-<taskId>--r<ts>`（`task-engine.js:254`
`nextCronSessionId`，会话轮转时铸造）与集群成员的 `cron-<id>--<agentKey>`
（`server/cron-runner.js:1960`）、a2a 的 `task-<id>`。它们**每一轮落一行**，
全部 `projectId=null` 落进「默认项目」一组，而一组只画 5 行。

代价不是这一次 1.6MB：`server/cron-runner.js` 三个位置（1370 / 1931 / 2247）
**每跑完一轮就 `broadcast` 一次全量列表**。排期在跑的时候，每个打开的标签页
每秒都在收 1.6MB 并整体重算。实测冷开里 `session_loaded`（12 KB）被三帧
1.6 MB 埋在中间。

**为什么现在做**：这是「对话」这条主路径上唯一一个量级错误——用户能感知的
一切（骨架屏、首屏、切会话）都在等它。`retain-chat-history` 治不了：它剪的是
`chat_messages`，而列表行来自 `chat_sessions`，且这些行全是近 7 天内产生的。

## What Changes

- 会话列表 feed SHALL 只包含**人工对话**：由排期引擎、集群扇出、a2a 委托
  自动铸造的会话（id 前缀 `cron-` / `task-`）SHALL NOT 出现在列表 feed 里。
- 该过滤 SHALL 应用于**所有面向用户的列表 emit 点**：WS 的三处
  （连接首帧、`list_sessions` 应答、会话同步），以及 `broadcastSessions`
  的每轮刷新。
- 例外：连接**正在查看**的那一个会话 SHALL 始终在列表里——即使它是自动化会话。
  否则「从任务页打开这次执行」会拿到一个没有标题的顶栏（`ChatHeader` 靠列表行
  取标题，找不到就整块不渲染）。
- 不受影响：会话行本身、转写、历史、删除、权限、`turnStatus` 语义、
  REST 列表、`GET /api/chat-history/sessions/:id`。**过滤只作用于“列表里列什么”，
  不作用于“会话存不存在”**。

## Capabilities

### New Capabilities

（无——既有能力已覆盖列表的形状与可见性，本次只是把“哪些会话属于对话列表”
写实。）

### Modified Capabilities

- `chat-history`: 「Users can list past chat sessions」只说了列表返回什么字段，
  没说列表**包含哪些会话**。新增要求：自动化会话不进面向用户的列表 feed，
  但当前正在查看的那一个例外。
- `session-list-management`: 侧栏的行来源是 `sessions` 广播；新增要求
  侧栏 SHALL 只呈现人工对话（自动化会话只在被查看时以“当前会话”身份出现）。

## Impact

- 代码：
  - `chat-history.js` / `db.js`：列表查询加一个可选排除谓词（前缀 `cron-` / `task-`）。
  - `server/ws.js`（3 处）、`server/context.js`（`broadcastSessions`）：emit 时启用
    排除，并把连接正在查看的会话补回去。
  - `server/routes/mp.js`、`server/sandbox.js`、`server/routes/chat-history.js`
    的 REST 列表：**保持全量**（前者按 id 查标题、后者要删干净）。
- 数据：无迁移、无删除。5,634 行仍在库里，仍能从任务页进入，只是不再灌进侧栏。
- 依赖：无新增。
- 风险：任何依赖“列表里能找到某个自动化会话”的 UI 会失效——已知 `ChatHeader`
  一处（已用「当前会话例外」覆盖）与任务页入口（走 `switch_session`，
  不查列表）。tasks 里逐条核。
