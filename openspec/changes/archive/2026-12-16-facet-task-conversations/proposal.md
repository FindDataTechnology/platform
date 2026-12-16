---
story: none
story_exempt_reason: "tide.yaml 现有故事里最接近的 us-tide-ledger-answers-anytime 说的是台账读面能答「卡在哪」；「人怎么和任务对话、怎么把 AI 回复收进线程」不是任何现有故事的对象。补故事须主人先批蓝图修订，本轮 out_of_scope"
---

# Proposal: facet-task-conversations — 任务即会话

> 用户 2026-12-16 goal（原话）：「基于tide，开发新的ai native的聊天和任务管理解决
> 方案，做成facet的基础能力层，要达到slack和chatwoot的水平」

## Why（逐条实测）

1. **tide 已有完整任务生命周期，唯独没有「对话」。** 生产 facet pod 的
   `TIDE_DB=/data/facet/tide.db` 实测：991 张卡、81,158 条 `task_events`、
   7,162 行 `session_budget`。但人想对一张卡说一句话，只有两个出口：CLI
   `tide ask <id> "…"`，或看板的「追问」按钮（`POST /api/tide/tasks/:id/ask`）。
   两者都是一次性 prompt——**回复不落任何地方**（`scripts/tide.mjs:1458-1490`
   写完 `task.ask` 就 `execFileSync` 等 stdout），没有线程、没有历史、没有已读。
2. **Slack/Chatwoot 的最小形态是两个事实：线程（thread）与归属（ownership）。**
   tide 的卡天然是线程锚点（一张卡 = 一段工作 = 一串事件），已有 81k 条事件的
   时间线；缺的是人/AI 的消息层和「谁在负责」的状态机。paas 里这套原语已经
   被想清楚过（`lib/conversation-thread.js` 的 `ownerKind ∈ human/ai/unassigned`、
   `lib/room-decision.js` 的三形状决策）——但都在壹座/知语侧，facet 用不到，
   也不该反向依赖。
3. **台账不可写。** 生产 tide.db 是本机每 ~5 分钟整库快照覆盖的单向只读面
   （`~/.facet/dispatch/tide-board-sync.sh`）。任何写进 tide.db 的聊天数据都会
   在下一拍被冲掉。**对话数据必须落 facet 自有库**，台账保持纯投影——这也是
   既有 spec `facet-tide-console`「纯投影不写」的延续。
4. **已有的可复用件**（不重造）：`facet chat --json` 单行输出
   `{ok,text,stopReason,harness,model,sessionId,…}`（`facet/cli/facet.js:495`）；
   追问的会话解析 `sessionOfTask` 与会话目录解析 `runCwdOf`（`tide-intervention-routes.js`）；
   chat-kit 的消息气泡/输入框原语（facet/web 已通过 `@` 别名消费）；SSE 惯例
   （`FleetsView` 的 EventSource）。
5. **chatwoot 现网可用但答的是另一个问题。** desk.finddatatech.cloud 跑着
   Chatwoot v4.19（客户支持会话），im.finddatatech.cloud 跑着 Mattermost
   （人-人沟通）。**没有一个面回答「我和这个 agent 正在做什么任务、进行到哪、
   我刚才让它改的它改了没」**——这正是本 change 的对象。与 Chatwoot 的桥
   （`lib/chatwoot-bridge.js` 升级为人工）不同向：这里是任务线程，不是客服会话。

## What Changes

在 facet 服务里加一层「任务对话台」（基础能力层，web 与 API 皆是）：

1. **线程存储**（新 `facet/task-threads.js`，sqlite `DATA_ROOT/threads.db`）：
   - `thread_messages(id, task_id, kind human|ai|system, author, body, meta JSON,
     client_msg_id UNIQUE, created_at)`——每张卡一条线程的消息流；
   - `thread_state(task_id PK, owner_kind human|ai|unassigned, owner_ref,
     last_read_cursor, updated_at)`——归属与已读游标（Chatwoot 的 ownership
     语义，Slack 的 read cursor 语义）；
   - 幂等：同一 `clientMsgId` 重放不重复落行（对齐 `zy_room_messages` 的
     `clientMsgId` 惯例）。
2. **消息 API**（新 `facet/task-thread-routes.js`，挂 `/api/tide/tasks/:id/thread`）：
   - `GET  …/thread?after=<cursor>` —— 线程消息（升序游标分页）；
   - `POST …/thread` —— 人发一条（body `{text, clientMsgId?}`）；落库后可选触发
     AI 回合（`reply:"ai"`），回合在后台跑，回复追加为 `kind:ai` 行；
   - `POST …/thread/claim`、`…/release` —— 人接管/交还（owner_kind 翻转，
     留 `thread_state` 审计行）；
   - `POST …/thread/read` —— 已读游标前移。
   写面遵守既有红线：`posture.localMode !== true` → 403 `write_face_hosted`；
   读面两姿态皆挂、匿名 401。消息不写 tide 台账（只读契约不变）。
3. **AI 回合接线**（`facet/task-thread-replier.js`）：
   - 复用 `sessionOfTask(task, events)` 解析 worker 会话、`runCwdOf(task)` 解析
     目录——**没有记录会话的卡放弃而不是猜**（结构化 `no_worker_session` 行，
     chatwoot 的 "a person will follow up" 同款诚实降级）；
   - 回合 = `facet chat --harness <h> --json --work <cwd> --resume <sid>
     --prompt <text>`，捕获单行 JSON，`text` 写入线程 `kind:ai`；
   - harness 解析沿用 `tide ask` 的分层（FACET_HARNESS env → harness-config
     优先级），`FACET_BIN` 覆盖二进制（测试/本机 broker 用）。
4. **读面合并**：`GET /api/tide/tasks/:id` 的响应**不复制事件**——线程路由
   单独给消息；前端把「台账事件时间线」（已有 `sessionTimelineOf`）与「线程
   消息」renderer 侧合并成一条时间轴。单一真源各管各的，服务端不合并。
5. **前端：看板新增「对话」入口**（`HumanBoardView` 的卡详情区 + 新
   `TaskThreadPanel.tsx`）：chat-kit 原语渲染消息流，输入框发消息，归属切换
   按钮，已读游标折进去；hosted 403 时输入禁用并给出 reason（对齐
   multi-agent surface B 层的 disabled+reason 惯例）。文案进
   `web/src/locales/{en,zh-CN,…}/common.json`（`facetFleets.humanBoard` 邻域）。
6. **装配与镜像**：`facet/index.js` 挂新路由；`Dockerfile` 的 facet COPY 行
   加两个新模块（`check-facet-image-modules.mjs` 会判红，不手快手漏）；
   `facet/*.test.mjs` 自动进 CI 单元分片，补路由级测试（真台账 + 真 sqlite）。

## Non-goals

- 不做客服会话（Chatwoot 域）、不做人-人 IM（Mattermost 域）、不回填历史
  （线程从今天起攒）；不做富文本/附件/表情（chat-kit 的 MessageBubble 够用）。
- 不写 tide 台账；不改 `tide ask` CLI 行为；不做跨卡统一收件箱（下一轮）。
- 不做多用户在线 presence（那是 zhiyu room 的领域，facet 没有成员表）。

## Impact

- 新文件：`facet/task-threads.js`（store）、`facet/task-thread-routes.js`、
  `facet/task-thread-replier.js`、各自 `.test.mjs`、`facet/web/src/TaskThreadPanel.tsx`。
- 改动：`facet/index.js`（挂载）、`Dockerfile`（COPY 行）、
  `facet/web/src/HumanBoardView.tsx`（入口）、`web/src/locales/*/common.json`（5 语言键）。
- 数据：新增 `DATA_ROOT/threads.db`（生产 `DATA_ROOT=/data/facet` hostPath，天然持久）。
- 契约：新增 spec `task-conversation`；不修改任何既有 spec。
