# Design — fix-cold-open-stuck-skeleton

## Context

动机见 proposal.md「Why」。这里只记实现约束。

- `chat-store.ts` 的 `case "sessions"`（约 1240 行）是目前唯一会因列表广播写
  `currentSessionId` 的地方：`currentSessionId: m.current ?? state.currentSessionId`。
- `session_loaded` 的 stale-load guard 在同一文件约 1294 行：
  `applies = !state.optimisticSessions || isNewChatArrival || m.id === state.currentSessionId`。
  `optimisticSessions` 是客户端自己发起乐观切换后翻转的开关。
- 切换的三个终局：`session_loaded` 清 `pendingSession`；`error` 与
  `setStatus("disconnected")` 各自已有 restore 路径，都清 `pendingSession` 和
  `pendingNewSession`，并把 `currentSessionId` 还原成 backup。
- 服务端 `sessions` 帧的 `current` 是**每连接视角**（`ws.viewedSession`），
  而 cron broadcast 路径（`server/cron-runner.js`）用的是
  `chatHistory.currentSessionId()`——即**全局 live session**，与某客户端正在看的会话
  没有关系。所以这条帧的 `current` 在切换窗口内必然可能不等于目标 id。

## Goals / Non-Goals

**Goals**
- 切换窗口内不再有第二个写入者能改 `currentSessionId`。
- 判定基准从「当前视图 id」换成「本次切换的目标 id」，语义与实现同一处表达。

**Non-Goals**
- 不改服务端 `sessions` 帧的字段、形状与广播时机。
- 不改 cron 的广播频率（见另一个 change `slim-session-list-feed`）。
- 不改 LRU 缓存、断线 restore、`resync` 路径。
- 不扩大 `session_loaded` 的 apply 条件（不做“谁的 id 都认”的放宽）。

## Decisions

### D1. pending 期间列表事件只更新 `sessions` 与缓存，不碰 `currentSessionId`

在 `case "sessions"` 里把 `currentSessionId` 的写入加上条件：

```
currentSessionId:
  state.pendingSession || state.pendingNewSession
    ? state.currentSessionId        // 切换在落定中：列表帧不是视图指令
    : (m.current ?? state.currentSessionId)
```

**为什么不是别的写法**：
- *在发送端过滤*（cron 不发 `current`）——改不了“同一 socket 上其它路径也会发”的事实，
  且把不变量放在服务端就要求每个发送点都记得。客户端守卫是单点。
- *让 `sessions` 帧只更新 `sessions` 永远不更新 `currentSessionId`* —— 会破坏
  “另一个设备/连接切了会话，本连接跟随”的既有语义（见 spec 第三条 scenario）。
- *在 switch 时给 `currentSessionId` 打版本号，sessions 帧带旧版本就丢弃* ——
  需要动协议字段，收益与一行守卫相同。

### D2. 判定基准用「切换目标」，不引入新状态字段

不新增 state 字段。切换目标就是切换发起时已经写进 state 的那个值：
`pendingSession`（切换）或 `pendingNewSession`（新建）。`session_loaded`
的 apply 判定改为：

```
const targetId = state.pendingSession;   // null = 没有未落定的普通切换
const applies =
  !state.optimisticSessions ||
  isNewChatArrival ||
  m.id === (targetId ?? state.currentSessionId);
```

D1 落地后 `state.currentSessionId` 在 pending 窗口内本来就不会被改写，所以
`targetId ?? state.currentSessionId` 与今天的表达式**在正常路径上等价**；
差异只出现在“pending 已被别的事件清掉、但 loaded 还在路上”的窄窗口——
那正是要按目标 id 判定的情形。

**为什么不用新字段**：`pendingSession` 已经精确表达了“本次切换的目标是谁”。
再加一个 `switchTarget` 就是同一事实的第二份存储，两份必然漂移。

### D3. 回归测试用帧序注入，不依赖真 cron

在 e2e 里用 `page.route` / `addInitScript` 拦截 WebSocket，按序注入：
`switch_session` → `sessions{current: <其它 id>}` → `session_loaded{id: 目标}`，
断言骨架屏消失、转写出现。这样测试**确定性复现**了只有 cron 活跃时才出现的那条竞态，
不依赖排期时序（tests 里写成两条：一条只有 sessions 插队，一条再加一个更早的
外来 `session_loaded` 验证 D2）。

## Risks / Trade-offs

- **风险**：某条未盘到的入口依赖“sessions 帧把视图拉回 live session”。
  → 缓解：tasks 里逐条 grep `current` 的消费方；已知唯一依赖是断线重连，
  走 `switch_session resync`，不看 `current`。
- **风险**：D2 的等价性推理若在 `pendingNewSession` + 结构判定交叉处不成立，
  可能让一次新建会话的加载被误判为外来。
  → 缓解：`isNewChatArrival` 分支先于 targetId 判定，保持原顺序；
  tasks 里为新建会话补一条 scenario 级测试。
- **权衡**：D1 让“切换窗口内另一设备切换会话”不再实时反映到本视图（要等本切换落定）。
  这是可接受的：宽度窗口只有一次往返，且下一次 sessions 帧会带回。

## Migration Plan

纯客户端守卫，无数据迁移、无协议变更。回滚 = 还原该文件的改动。
