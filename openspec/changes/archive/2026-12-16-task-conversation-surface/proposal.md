---
stories: [us-facet-task-dashboard]
---

# Proposal: task-conversation-surface — 任务对话线程的第二增量（AI 回合执行面）

> 背景：任务对话线程的**第一增量**（线程库/五端点/收件箱/AI 回合/看板面板）已由
> 手写通道落地并归档（paas 仓 `openspec/changes/archive/2026-12-16-facet-task-conversations`，
> spec `task-conversation` 已进 paas 主目录；生产 sha-9081461 验收通过）。
> 用户 2026-12-16 裁决：「基于 tide 是指用 tide 开发」——本 change 是这条能力线
> 从此由 tide 流水线开发的**第一个真 change**，挂 blueprint story
> `us-facet-task-dashboard`（看板不只是读数、能干活）的延伸。

## Why

1. **生产上 AI 回合永远降级 `work_missing`**：线程写面已对管理员开放（变更 a20a858），
   但回合解析出的 `runCwd` 是派发那台机器的 worktree 路径
   （派发机上的 worktree 路径，例如 `~/finddata/<repo>-drive-<slug>-wt`），facet pod 里不存在。
   实测（2026-12-16 生产验收）：trunk 里连发两条线程消息，第一条 human 落库正常，
   系统行如实报 `会话目录不存在`——**对话能留言，agent 永远接不上**。
2. **现有执行面其实已经具备**：hosted 会话端点 `POST /api/session`（session-routes.js）
   就在同一个进程里，能在 pod 内真跑 agent 回合（dsh/ACP 由镜像自带）；
   它只缺「任务上下文」（worker 的会话 id 与目录）这一个输入。
3. **缺口是接缝而非能力**：`task-thread-replier.js` 只会 spawn 本机 CLI；
   应改为**两条执行路径**：本机 runCwd 可达 → 原 CLI 路径（行为字节等价）；
   不可达 → 走 hosted 会话端点，用 task 上下文（卡 prompt/acceptance/最近事件）
   + 线程历史开一个新会话回合。判据：不可达时**不再**产出 `work_missing` 系统行，
   而是产出 `kind:ai` 回复（或 `session_failed` 具名错误）。

## What Changes

1. `facet/task-thread-replier.js`：新增 hosted 回退路径（`runThreadTurnHosted`）——
   当 `runCwd` 不存在且配置了 hosted 会话（`FACET_SESSION_SELF_URL` 或有 createSession
   seam）时，构造任务上下文 prompt，经进程内会话运行时跑一回合，回复写回线程；
   上下文构造与回合结果形状与 CLI 路径同构（`{ok,text,meta:{harness,sessionId,…}}`）。
2. `facet/task-thread-routes.js`：注入 `runHostedTurn` seam；路由逻辑不变（线程写面、
   归属、单飞）。`no_worker_session`（无会话记录）语义不变；`work_missing` 只在新
   回退也不可用时才出现（且 reason 说明两条路径都不可用）。
3. 测试：replier 单测扩展——① runCwd 存在 → CLI 路径（既有断言不变）；② runCwd
   缺失 + hosted seam 可用 → hosted 路径产出 ai 文本与 meta；③ 两条都不可用 →
   `work_missing` 带双路径 reason；路由测试加一条：hosted 回退的 ai 行落库。
4. 文档：`facet/task-thread-replier.js` 头注释与 paas 主 spec `task-conversation`
   的「AI 回合」要求补 hosted 回退一句（delta MODIFIED）。

## Non-goals

- 不改 tide 派发面、不改台账；不做跨卡批处理；不做线程富文本。
- 不处理「worker 会话仍在跑」的并发写（per-task 单飞已在第一增量里）。

## Impact

- 改：`facet/task-thread-replier.js`、`facet/task-thread-routes.js`、两个测试文件、
  paas `openspec/specs/task-conversation/spec.md`（MODIFIED 一条）。
- 不改：镜像 COPY 行（无新模块）；不动生产清单结构。
- 依赖：hosted 会话运行时（已在镜像内）；无新增 npm 依赖。
