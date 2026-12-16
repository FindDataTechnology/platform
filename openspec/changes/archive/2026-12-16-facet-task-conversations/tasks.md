# Tasks: facet-task-conversations

## 1. 线程存储

- [x] 1.1 `facet/task-threads.js`: better-sqlite3 store —— `thread_messages` +
      `thread_state` 建表（幂等），`appendMessage({taskId,kind,author,body,meta,clientMsgId})`
      返回 `{ok,message,duplicate}`（clientMsgId 冲突 → duplicate 且不落新行），
      `listMessages(taskId,{after,limit})`，`readState(taskId)` / `setOwner(taskId,{ownerKind,ownerRef})`
      / `advanceRead(taskId,cursor)`（游标只前进不后退）。db 路径 `DATA_ROOT/threads.db`。
- [x] 1.2 `facet/task-threads.test.mjs`: 建表幂等、分页边界（after/limit/空线程）、
      clientMsgId 重放不重复、游标倒退无效。

## 2. 消息 API

- [x] 2.1 `facet/task-thread-routes.js`: 挂 `GET/POST /api/tide/tasks/:id/thread`、
      `POST …/thread/claim`、`…/release`、`…/read`。读面两姿态皆挂、匿名 401
      （与 tide-task-routes 同规 CORS）；写面 `posture.localMode !== true` → 403
      `write_face_hosted` 且零落行。POST 校验 text 非空、≤16000 字符（超限 400
      `text_too_long`）；`reply` 缺省 true。
- [x] 2.2 `facet/task-thread-routes.test.mjs`: 六条判据（design D7）：落行+幂等、
      hosted 403+零落行、无 session 的 no_worker_session 行+零 spawn、
      有 session 的回合 ai 行+meta、claim/release 翻转、游标幂等。

## 3. AI 回合

- [x] 3.1 `facet/task-thread-replier.js`: `resolveHarness`（显式 → FACET_HARNESS →
      harness-config priority → doubao）；`runThreadTurn({task,events,text,…})`
      —— 会话/目录解析复用 `sessionOfTask`+`runCwdOf`；spawn `facet chat --json`，
      180s 超时，解析单行 JSON；返回 `{ok,state:"done",text,meta}` 或
      `{ok:false,code:"no_worker_session"|"turn_timeout"|"turn_failed"|"bad_output"}`。
      进程内 per-task 单飞（running Map），重复触发由路由回 409 `turn_in_flight`。
- [x] 3.2 测试：replier 单测（stub execFile：正常 JSON / 超时 / 坏输出 / 无会话）。

## 4. 装配与镜像

- [x] 4.1 `facet/index.js`: import + `registerTaskThreadRoutes(app,{resolveUser,
      posture:localPosture, dbFile: tideDbPath(), dataRoot: DATA_ROOT})`。
- [x] 4.2 `Dockerfile`: facet COPY 行加 `task-threads.js task-thread-routes.js
      task-thread-replier.js`；`node scripts/check-facet-image-modules.mjs` 绿。

## 5. 前端

- [x] 5.1 `facet/web/src/TaskThreadPanel.tsx`: 拉 `GET …/thread`+`…/read` 状态，
      chat-kit `MessageBubble`/`ComposerShell` 渲染；发消息 → POST，`clientMsgId`
      用 `crypto.randomUUID()`；AI 回合在跑时轮询（3s，有 ai/system 新行即停）；
      hosted（403 或 `ok:false code:write_face_hosted`）输入禁用+reason；
      claim/release 按钮翻转归属；已读游标发 POST read。
- [x] 5.2 `facet/web/src/HumanBoardView.tsx`: 卡详情（attention 行展开区、
      agents 网格卡点击）挂 `TaskThreadPanel taskId`；「对话」入口按钮。
- [x] 5.3 `web/src/locales/{en,zh-CN,ja,fr,es}/common.json`: `facetFleets.humanBoard.thread*`
      同键五语言（`check-locales.js` 闸会判漏键）；`npm --prefix facet/web run build`
      本地不跑（8GB 约束，交 CI），但 `tsc --noEmit` 单跑类型（facet/web typecheck 属 CI gates）。

## 6. 验收

- [x] 6.1 单文件红绿：`node --test facet/task-threads.test.mjs
      facet/task-thread-routes.test.mjs`。
- [x] 6.2 本地真机：3156 broker 起 `node facet/index.js`，curl 三个端点 +
      对真卡（有 session 的）发一条消息，观察 ai 行落地；hosted 姿态用
      `HOST=0.0.0.0` 起一次确认 403。
- [x] 6.3a 收件箱读面 `GET /api/tide/threads`（每线程最后一条 + 未读 + 归属，
      按最后活动 id 降序）+ 看板列表（ThreadInbox）；真机验证 3 线程/未读正确。
- [x] 6.3 出片：快照 9081461 → image-publish ✅ → GitOps 滚 tag（infra 4e02ae78）→ 生产 pod `sha-9081461`：health 200 / 两端点 401 / threads.db 落 /data/facet；真身份（aloadtree 管理员）浏览器验收：收件箱渲染线程行、面板显示归属+消息+输入框、面板内发送真落库（1→3 条，含 work_missing 诚实降级行）。
