# Design: facet-task-conversations

## D1 线程锚点 = tide 卡（task_id），不新造「会话」实体

Slack 的线程锚在消息、Chatwoot 的会话锚在 contact+inbox。tide 的卡天生满足
三个条件：唯一 id（`bl-<change>--<id>`）、有真源（`task_ledger`）、有事件流
（`task_events` 81k 条）。线程只是卡的一个「人机消息」侧面，键 = `task_id`，
不引入第二个 id 体系。所以 store 里 `thread_messages.task_id` 直接引用台账
id，**不建外键、不复制卡字段**——卡的详情从台账读（既有 `GET /api/tide/tasks/:id`）。

## D2 消息落 facet 自有库 `threads.db`，不写 tide.db

生产 tide.db 是本机快照覆盖的单向只读面（`tide-board-sync.sh` 每 ~5 分钟
整库替换）。写它 = 下一拍被冲掉 + 违反 `facet-tide-console` 的「纯投影不写」。
新库走既有数据根 `DATA_ROOT/threads.db`（生产 hostPath `/opt/platform/facet`，
与 fleets.db/packs.db 同域）。backend 选择：`better-sqlite3`（与
fleets-db/studio 同款，镜像已带）。

表（snake_case 列、camelCase API，同 fleets-db 惯例）：

```sql
thread_messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,            -- human | ai | system
  author TEXT NOT NULL DEFAULT '',-- email / harness 名 / 系统标记
  body TEXT NOT NULL,
  meta TEXT,                     -- JSON: {harness, sessionId, durationMs, stopReason, code}
  client_msg_id TEXT,            -- 幂等键（重放不重落）
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_thread_messages_task ON thread_messages(task_id, id);
CREATE UNIQUE INDEX idx_thread_messages_client ON thread_messages(task_id, client_msg_id)
  WHERE client_msg_id IS NOT NULL;

thread_state(
  task_id TEXT PRIMARY KEY,
  owner_kind TEXT NOT NULL DEFAULT 'ai',  -- human | ai | unassigned
  owner_ref TEXT,
  last_read_cursor INTEGER NOT NULL DEFAULT 0,  -- 该线程已读到的 thread_messages.id
  updated_at INTEGER NOT NULL
);
```

`owner_kind` 三态直接借 `lib/conversation-thread.js` 的语汇（那个模块在
paas/lib，facet 不 import——只对齐词汇，不共享代码，避免 facet 反向依赖平台）。
默认 `ai`：卡是 agent 在干的活，人发消息 = 隐式接管（同 zhiyu room 的
「说话即接管」），显式 claim/release 是按钮形态。

## D3 写面姿态：沿用 local-only 红线

`facet-tide-console` 已钉死：写面（wave dispatch、assign、intervene）
MUST 在 hosted 也答 404/403。本 store 的写动作（发消息、claim/release、
已读）同层级：`posture.localMode !== true` → 403 `write_face_hosted`，读面
两姿态皆挂、匿名 401（与 `/api/tide/tasks/:id` 完全同规）。理由：发消息会
spawn 一个 agent 回合（花钱、动 worktree），这比改台账更「写」。hosted 的
只读线程面仍有价值（看历史）。

注意 registerTideInterventionRoutes 的先例是「hosted 连 handler 都不注册
（404）」。本 change 选择 403：因为路由自己要提供读面（GET），同一个
router 上 hosted 不能整体不挂；写动作在 handler 内先查姿态。这是既有
tide-task-routes 的形态（它的 POST cancel/ask 就是 403 write_face_hosted），
跟随更近的先例。

## D4 AI 回合：复用 facet chat --json，后台跑，回复落线程

- 触发：`POST …/thread` body 带 `reply:"ai"`（缺省 true；纯留言 = false）。
  落库人消息后 **立即** 202 返回 `{messageId, reply:{state:"running"}}`，
  回合在进程内后台跑（不阻塞 HTTP）。
- 会话解析：`sessionOfTask`（task.session 事件 → facetSessionId）+ `runCwdOf`
  ——无会话或无 runCwd → 线程追加 `kind:system, code:"no_worker_session"` 行
  （诚实降级，chatwoot「稍后有人跟进」同款），不猜目录不猜会话。
- 执行：`execFile(FACET_BIN ?? facet/cli/facet.js, ["chat","--harness",h,"--json",
  "--work",cwd,"--resume",sid,"--prompt",text])`，超时 180s（与 tide ask 同）。
  单行 JSON 解析出 `{ok,text,sessionId,…}`；`text` 追加 `kind:ai` 行，`meta`
  带 harness/sessionId/durationMs/stopReason。失败（超时/非零退出/JSON 坏）
  追加 `kind:system` 错误行，`code` 具名（`turn_timeout` / `turn_failed` /
  `bad_output`）——回合失败在对话里可见，绝不静默。
- harness 解析顺序与 `tide ask` 一致：显式入参 > `FACET_HARNESS` env >
  harness-config 的 priority（`facet/cli/harness-config.mjs`）> `doubao`。
- 并发：同一 task 同时只跑一个 AI 回合（内存 Map taskId→running）；已有在跑
  → 409 `turn_in_flight`（不排队，两条并发 prompt 会把同一 ACP 会话的
  transcript 写坏——tide-dispatch 的已知风险）。

## D5 读面合并留给渲染层

服务端不合并消息与台账事件：`GET /api/tide/tasks/:id`（台账）与
`GET /api/tide/tasks/:id/thread`（消息）各自回答。前端 `TaskThreadPanel`
把消息流按 `created_at` 排好，台账关键事件（claim/gate/session）由面板
顶部「时间线」小折叠区呈现（复用已有 `sessionTimelineOf` 的投影，不重写）。

## D6 前端形态：卡详情里开线程，不新页面

新页签会分散入口；Slack 的骨架是「列表 → 点开线程」。看板已有卡详情
（attention 行、agents 网格卡都带 taskId），线程面板挂在卡详情展开区：
`TaskThreadPanel taskId=…`，chat-kit 的 `MessageBubble` + `ComposerShell`
渲染。hosted 只读：输入框 disabled + reason（multi-agent surface B 层惯例）。
i18n 键加进 `facetFleets.humanBoard.thread*`，5 语言同键。

## D7 测试判据（会在真数据上触发）

- 路由级（`facet/task-thread-routes.test.mjs`）：真临时 sqlite + 真 ledger 行
  （复用 tide-task-routes.test.mjs 的 freshLedger 模式）：
  ① 发消息落行、clientMsgId 重放不重复；② hosted 写 403 且零落行；
  ③ 无 session 卡带 reply 发消息 → `no_worker_session` system 行、不 spawn
  （注入 spawn stub 断言零调用）；④ 有 session → stub 回合返回 text →
  ai 行落库、meta 带 sessionId；⑤ claim/release 翻转 owner_kind 并可在
  GET 响应里读出；⑥ 已读游标前移幂等（倒退不生效）。
- Store 级（`facet/task-threads.test.mjs`）：schema 建表幂等 + 游标分页边界。
- 镜像闸：`node scripts/check-facet-image-modules.mjs` 绿（新模块在 COPY 行）。
- 本地真机验收：broker（3156）起后 curl 三个端点 + 真卡发一条消息看 ai 回复。
