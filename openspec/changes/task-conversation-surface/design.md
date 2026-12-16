# Design: task-conversation-surface

## D1 两条执行路径，CLI 优先，行为向后兼容

`runThreadTurn` 现状只有 CLI 路径（`facet chat --json --resume <sid> --work <runCwd>`）。
新增判定次序：

```
sessionId 解析失败                     → { ok:false, code:"no_worker_session" }   （不变）
runCwd 存在                           → CLI 路径（既有实现，断言不变）
runCwd 不存在 且 hosted seam 可用      → hosted 路径（新）
runCwd 不存在 且 hosted seam 不可用    → { ok:false, code:"work_missing", reason 双路径说明 }
```

CLI 先用是刻意的：本机开发者 worker 会话里带着完整上下文（此前对话、工具历史），
hosted 回退是新会话——能续旧会话时不该换。

## D2 hosted 回退的会话来源

hosted 路径不新造 HTTP 调用：`createSession` 已经是 `session-routes.js` 内
`createHostedSessionFactory` 的产物（`packages/facet-kernel/src/session.js`），
它要一个 provider —— 请求作用域 BYOK 或进程配置。

任务对话不是 BYOK 场景：pod 里应使用**进程级 provider**（镜像已注入
`LLM_BASE_URL`/`LLM_API_KEY`，与 platform 角色同一环境）。因此 hosted 回退路径：

1. 由 `facet/index.js` 在挂载时构造一次 `createHostedTurn`（factory 闭包，
   provider 来自 env；缺 provider → 返回 `{ok:false, code:"no_provider"}`，
   路由把它记成 system 行——诚实降级，不静默）；
2. seam 作为 `runHostedTurn` 注入 `registerTaskThreadRoutes`；replier 的模块
   只依赖注入的函数，不 import session-routes（避免耦合形态在单测里无法注入）。

## D3 任务上下文 prompt 的形状

hosted 回合是**新会话**，因此 prompt 必须自带任务上下文（worker 会话里没有的东西）：

```
你是任务对话助手。下面是 tide 任务卡的上下文与最近事件。
任务: <taskId>（<changeId>，状态 <status>，角色 <kind>）
验收: <acceptance ids>
最近事件: <最多 10 条 "kind · 时间 · 摘要">
用户消息: <text>
只回答用户的问题；需要改代码时说明建议，不要直接改。
```

纯函数 `buildTaskContextPrompt({task, events, text, maxEvents:10})`，单测覆盖
空事件/长事件截断/无 acceptance。

## D4 回合失败语义

hosted 回合错误（provider 401/超时/运行时异常）→ `{ok:false, code:"session_failed",
reason}`（截断 500）；路由落 system 行 `meta.code:"session_failed"`。
超时复用 180s（与 CLI 路径同）。

## D5 判据（会在真实数据上触发）

- 单测：replier 三分支（CLI / hosted / 双不可用）、prompt 构造边界、路由 hosted 回退落 ai 行。
- 真机：本机 broker 设 `runCwd` 不可达 + 注入 hosted seam（或真 provider）跑一条线程消息
  → 线程出现 `kind:ai` 行；对照组：无 provider 时出现 `no_provider` system 行。
- 生产（change 收尾后）：对一张卡发消息，观察不再是 `work_missing`——若镜像未注入
  LLM key（facet 角色已有的 env 不在此列，须核对）则先落 `no_provider` 也是判据之一。
