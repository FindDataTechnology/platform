# Design — slim-session-list-feed

## Context

动机与实测数字见 proposal「Why」。这里只记实现约束与已核过的调用面。

`listSessions` 的调用点共 9 处，用途分三类：

| 调用点 | 用途 | 过滤后是否仍正确 |
|---|---|---|
| `server/ws.js:356` 连接首帧 | 灌侧栏 | 要过滤 |
| `server/ws.js:434` 会话同步 | 灌侧栏 | 要过滤 |
| `server/ws.js:1121` `list_sessions` 应答 | 灌侧栏 | 要过滤 |
| `server/context.js:418` `broadcastSessions` | 灌侧栏 | 要过滤 |
| `server/cron-runner.js:1367/1928/2244` | **不是** listSessions 调用，是广播；`listSessions()` 取全量后 `broadcast` | 要过滤 |
| `server/routes/chat-history.js:34` REST 列表 | 界面列表 | 要过滤（同语义） |
| `server/routes/mp.js:65` | **按 id 反查标题**（`titles.get(sessionId)`） | **不能过滤** |
| `server/sandbox.js` 注入的 `listSessions` | 演示沙箱要**删干净** | **不能过滤** |

这决定了过滤不能做在 `listSessions` 内部（会静默破坏后两个），而要做成
调用方可选的参数。

**id 前缀证据**（本机 `data/app.db`，5,604 行）：

```
5,634  cron-<taskId>--r<ts>   （轮转后）
  43  UUID                  （人工对话）
   4  task-<id>             （a2a 委托）
```

铸造点：
- `task-engine.js:254` `nextCronSessionId` → `cron-${taskId}--r${Date.now()}`
- `task-engine.js:430` 回填 legacy → `cron-${t.id}`
- `server/cron-runner.js:1459/1528/2043` → `cron-${job.id}`
- `server/cron-runner.js:1960` 集群成员 → `${…}--${agentKey}`
- `server/cron-runner.js:1342` a2a 远程 → `task-${job.id}`

全部以 `cron-` 或 `task-` 开头；人工会话 id 是 UUID，机器人生成的房间/频道
会话也不以这两个前缀开头（本轮未观察到实例，tasks 里加一条核验）。

## Goals / Non-Goals

**Goals**
- 列表刷新负载不再随排期轮次累计增长。
- 过滤边界单一、可测：一个谓词，一处实现，六处 emit 点复用它。

**Non-Goals**
- 不删数据、不做保留期（那是 `retain-chat-history`）。
- 不改 `sessions` 帧的形状。
- 不动 `turnStatus`（当前会话例外因此仍能拿到 running/queued）。
- 不做服务端分页/游标（本 change 落地后列表只剩几十行，不需要）。

## Decisions

### D1. 在 `listChatSessions` 上加可选 `excludeAutomated`，不加在 `listSessions`

`db.listChatSessions(scope)` 加一个 `scope.excludeAutomated` 布尔，SQL 侧用
`NOT (s.id LIKE 'cron-%' OR s.id LIKE 'task-%')` 过滤——**在 SQL 里过滤**，
不是取出后在 JS 里 `.filter()`：去掉的正是 99% 的行，JS 过滤仍要先把 1.6 MB
读进内存并构造对象。

`chat-history.js` 的 `listSessions(scope)` 原样透传该字段。

**为什么不是别的写法**：
- *在 emit 点过滤*：六处 emit 点各写一遍 `.filter()`，就是六份会漂移的真源；
  而且 JS 过滤不省 DB→JS 的构造开销（本机实测单次 5,600 行构造 + 序列化
  约 1.6s 的 fetch 往返里占相当部分）。
- *改在 `listSessions` 内部无条件过滤*：静默破坏 `mp.js` 的标题反查与
  `sandbox.js` 的清理（后者会因为“看不到”而永远删不掉，反过来制造它要防的
  那种堆积）。
- *把自动化会话移到另一张表*：迁移 + 双写 + 所有按 id 读取都要改，收益与
  一个 SQL 谓词相同。

### D2. 当前会话例外做在 `listSessions`，不做在 emit 点

`listSessions` 已经有“把内存里的当前会话补进列表”的逻辑（`chat-history.js:257`）。
复用同一位置：过滤后若 `currentId` 不在结果里，就把这一行补回来。
`currentId` 的来源是 `sm.getSessionId()`——**进程的 live session**，
不是连接视角；`server/ws.js` 的 emit 点仍然用 `ws.viewedSession` 覆盖 `current`。

**问题**：多用户/多连接时，live session 可能不是我这个连接在看的那个。
所以例外做两层：
1. `listSessions` 补 live session（单用户 dev/desktop 已足够）。
2. emit 点（`ws.js` 三处、`broadcastSessions`）在发帧前检查
   `ws.viewedSession` 是否在列表里；不在就用 `getSessionMeta` 补一条。

第 2 步是幂等的（在列表里就不补），且只在“正在看自动化会话”时触发。

**为什么不只做第 2 步**：`ChatHeader` 之外还有 `sessions` 的其它消费方
（欢迎页最近列表、`session_changed` 后的标题解析），补在第 1 层能让所有
读 `listSessions()` 的地方拿到一致结果。

### D3. 过滤谓词是「id 前缀」，不是「无 owner」

考虑过用 `owner IS NULL` 判自动化——本机数据里**全部 5,604 行 owner 都是 null**
（auth 关闭），这条判据在有 auth 的部署里会把人工会话也判掉。id 前缀是铸造点
自己保证的契约，且已在上表逐点核过。

## Risks / Trade-offs

- **风险**：某条未来的自动化会话用了别的前缀（如 `bot-`、`room-`），会被当成
  人工会话留在列表里。
  → 缓解：tasks 里把谓词写成具名函数 + 一条“前缀清单”测试；加新前缀时测试
  会提示补。
- **风险**：`ChatHeader` 在列表缺失某会话时整块不渲染（`if (!session) return null`）。
  第 2 层补行是它的保险；但若 `getSessionMeta` 也查不到（会话尚未落库），
  顶栏仍会消失。
  → 缓解：这与今天“切到一个刚创建、尚未镜像的会话”表现一致，非回归；
  tasks 里加一条覆盖。
- **权衡**：任务页/`fleet` 页若要“列出所有历史执行”，得走 REST 全量列表
  （保留），不能靠 `sessions` 广播。目前这两个页面都不这么做（任务页走
  `cron_list`，舰队页走自己的 `/reports`），已核。

## Migration Plan

无数据迁移。部署后第一次列表广播即生效；旧客户端不受影响（帧形状不变）。
回滚 = 去掉 `excludeAutomated` 的传参。
