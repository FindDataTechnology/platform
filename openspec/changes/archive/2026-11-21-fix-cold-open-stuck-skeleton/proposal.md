# 冷开深链会永久卡在骨架屏

## Why

**2026-11-20 实测**：`/chat/<sessionId>` 冷开十次里会撞上一到两次**永久骨架屏**——
`session_loaded` 已经带着完整转写回来了，视图却停在 `SessionSkeleton` 上，
刷新也未必好，只能换个入口再进。

复现的那两次都出现在**排期（cron）正在跑的时段**，等 cron 停了连测十轮一次都不撞。
这不是随机抖动，是一条确定的竞态：

```
客户端                          服务端                        cron 每轮结束
  activateSession(Y)  ─┐
  currentSessionId=Y   │
  pendingSession=Y     │  switch_session 处理中
                       │
  ◄─ sessions{current: X} ──────────────────────── broadcast（X = 全局 live session ≠ Y）
  currentSessionId=X   │   ← chat-store.ts:1259 `currentSessionId: m.current ?? …`
  ◄─ session_loaded(Y)
  守卫 `m.id === currentSessionId` 不成立 → 只写缓存，不替换视图
  pendingSession 无人清理 → 骨架屏永久
```

`session_loaded` 的 stale-load guard 是对的（它防的是“旧切换压掉新会话”），
坏的是**在切换未落定的窗口里，一个无关的列表广播改写了 `currentSessionId`**，
把守卫判成了“外来加载”。

## What Changes

- `sessions` 事件 SHALL NOT 在切换尚未落定时改写视图的 `currentSessionId`。
  列表广播携带的 `current` 是**服务端的 live session**，与“本客户端正在看的会话”
  在切换窗口内可以合法地不相等；它 SHALL NOT 被当作视图切换指令。
- 切换的落定 SHALL 只由该切换自己的终局事件决定：`session_loaded`（成功）、
  `error`（拒绝，已有 restore 路径）或断线（已有 restore 路径）。
- 一条 `session_loaded` 的 stale-load 判定 SHALL 以**发起该次切换的目标 id**
  为准，而不是以一个可能被其它事件改写过的当前视图 id 为准。
- 新增 e2e：在 `switch_session` 与 `session_loaded` 之间插入一条携带不同 `current`
  的 `sessions` 帧，断言视图仍按序落定、骨架屏消失。

## Capabilities

### New Capabilities

（无——这是对既有 `web-chat-ui` 能力中「会话乐观打开」要求的缺陷修正，
不引入新能力。）

### Modified Capabilities

- `web-chat-ui`: 「Session opens optimistically with a pending state」要求只说
  “pending 状态 SHALL 解析成已加载转写 / 错误态 / 缓存转写”，**没有说列表广播不得
  在 pending 期间改写视图**。本次新增一条要求：pending 窗口内 `sessions` 事件的
  `current` 不得改写视图的 `currentSessionId`，并明确 stale-load 判定的基准。

## Impact

- 代码：`packages/core/src/store/chat-store.ts`（`case "sessions"` 的
  `currentSessionId` 写入加 pending 守卫）。一行级改动 + 一条回归测试。
- 不改：服务端 `sessions` 帧的形状与语义、`session_loaded` 的 guard 结构、
  乐观开窗与 LRU 缓存、断线 restore 路径。
- 风险：把 `current` 的“视图跟随”语义收窄后，是否有别的入口依赖
  “sessions 帧把视图拉回 live session”？已知唯一消费方是断线重连（走
  `switch_session resync`，不依赖本字段）。tasks 里逐条核。
