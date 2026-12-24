# Design: add-zhiyu-agent-comm-adapter — 把交流内核消息幂等投影到智语房间

## 1. 问题与目标

平台交流内核（`agent_messages` / `facet-agent-comm`）已有统一信封与义务语义；智语是人的协作场所，已有房间消息表（`zy_room_messages`）和完整的人机回合路由（`room-router.js`）。两者之间缺少一条**单向、幂等、受租户边界保护**的投影路径：agent 发到 `role:*`/`topic:*` 的请求与结论如何让房间里的人看见，同时不让智语长出第二套 agent 协议、也不让投影消息触发 room-router 的自动应答回环。

本 change 只做 **outbound project**：ACF 消息 → 智语房间时间线。人类在房间里的回复仍走智语原有 human 消息与 room-router；把人类回复反向映射成 ACF reply 是后续 change，不在本次范围。

## 2. 与世界级基准对比

| | Slack/Mattermost bot 推送 | 单框架 agent mailbox | 本设计 |
|---|---|---|---|
| 账本锚 | 频道消息 id，无义务语义 | 框架内 message，跨产品不可见 | ACF `message_id`/`threadId`/`from`/`form`/`refs` 写入 `meta.comm` |
| 重复投递 | 可能双发，靠编辑/删除补救 | 框架内重试即可 | `clientMsgId="comm:"+messageId` 原生幂等（同 sender 同房间） |
| 房间可见性 | 房间用户可见 | 仅 agent 平台可见 | 房间时间线可见 agent 行，房间 UI 不需新协议 |
| 反馈回环 | bot 消息可能触发机器人回复 | 框架内处理 | 投影路由不调用 `humanMessageHook`/router，绝不触发 agent 回合 |
| 租户隔离 | 依赖外部 workspace 权限 | 依赖框架账号 | 沿用 im-bridge 的 per-cell credential + owner ↔ room.ownerEmail 校验 |

## 3. 数据流与组件

```
agent_messages (FACET/PG, 唯一账本)
   │  refs: ["zhiyu_room:zyroom_x", "task:t1"]
   ▼
lib/zhiyu-comm-adapter.js  ── scripts/zhiyu-comm-deliver.mjs <message-id>
   │  POST /api/zhiyu/comm/rooms/:id/messages
   │  headers: x-cloud-gateway-secret (per-cell credential) + x-actor-email
   │  body: {messageId, threadId, from, content, form, refs}
   ▼
gateway/zhiyu/comm-adapter.js  (registerZhiyuCommAdapter)
   ├─ verifyCellCredential + cellOwnerOf → 401/403
   ├─ roomGet / active check → 404/409
   ├─ memberEnsure({kind:"agent", ref: from})
   └─ messageAppend({kind:"agent", meta:{comm:{...}}, clientMsgId:"comm:"+messageId})
         └─ duplicate=true 时返回同一 seq，不新增行；不调用 room-router
   ▼
zy_room_messages (投影，可读；不是第二份 agent 账本)
```

### 3.1 网关路由契约

- **文件**：`gateway/zhiyu/comm-adapter.js`；在 `gateway/zhiyu/index.js` 中 `registerZhiyuImBridge` 之后、`registerNotFound()` 之前调用。
- **鉴权**：复用 `im-bridge.js` 的模式——`GATEWAY_SECRET_HEADER` 取 `x-cloud-gateway-secret`，`verifyCellCredential(provided, secret)` 得 `cellId`；有 `cellOwnerOf` 时未知 cell → 401，`room.ownerEmail !== cellOwner` → 403。legacy master 仅在既有 fallback 条件下保留（可抽公共 helper，但不得放宽本路由的 owner 校验）。
- **body**：`{messageId: string(1..200), content: string(<=16000), threadId?, from?, form?, refs?}`；`messageId` 与 trim 后非空 `content` 必填，超长 400。
- **成员**：`store.memberEnsure({roomId, kind:"agent", ref: from || "agent:comm", display: from || "agent", historyGrant:"join_from", invitedBy:"comm-adapter"})`，若已存在同 ref 则复用。
- **写入**：`store.messageAppend({roomId, kind:"agent", senderMemberId: member.id, content, clientMsgId: "comm:" + messageId, meta: {comm: {messageId, threadId: threadId ?? null, from: from ?? null, form: form ?? "notice", refs: Array.isArray(refs) ? refs.slice(0, 20) : []}}})`。
- **返回**：`{ok:true, seq, messageId, duplicate}`；重复请求不新增行；不触发 `humanMessageHook`/`callAgent`（测试注入 spy 断言次数为 0）。
- **安全**：不信任客户端 `x-actor-email` 做归属（同 im-bridge 修复）；只认 cell credential 推出的 owner。

### 3.2 平台 adapter 与 CLI

- **文件**：`lib/zhiyu-comm-adapter.js`
  - `roomIdFromRefs(refs)`：仅接受以 `zhiyu_room:` 开头且 id 非空、无空白的字符串；多个取第一个；否则 null。
  - `buildZhiyuCommRequest(message, env)`：返回 `{ok:false, skipped:"no_zhiyu_room_ref"|"no_zhiyu_identity"}` 或 `{ok:true, roomId, url, headers, body}`；`content` 由 `title` + `body`（空行分隔）生成，`from` 用 `formatAddress(message.from)`；`headers` 使用 `x-cloud-gateway-secret: env.CELL_GATEWAY_SECRET`、`x-actor-email: env.CELL_USER_EMAIL`、`content-type: application/json`。URL = `GATEWAY_INTERNAL_URL` 去掉尾斜杠或 `http://127.0.0.1:${GATEWAY_PORT||3080}` + `/api/zhiyu/comm/rooms/${encodeURIComponent(roomId)}/messages`。
  - `deliverMessageToZhiyu(message, {env=process.env, fetchImpl=globalThis.fetch}={})`：合法非 2xx/网络异常/缺 fetch 全部捕获为 `{ok:false, error}`；成功解析 JSON 返回 `{ok:true, roomId, messageId, seq, duplicate}`；**永远不 throw**。
- **CLI**：`scripts/zhiyu-comm-deliver.mjs <message-id> [--store <sqlite path>] [--json]`：
  - 用 `openAgentMessageDb({sqlitePath})` + `createAgentMessageStore(db).getById(id)` 读消息；无消息 exit 1，错误 JSON；
  - 调 `deliverMessageToZhiyu`；成功（含 duplicate）exit 0，skipped/error exit 1；stdout 一行 JSON。

## 4. 文件改动清单

| 文件 | 动作 |
|---|---|
| `gateway/zhiyu/comm-adapter.js` | 新：内部投影路由 `POST /api/zhiyu/comm/rooms/:id/messages` |
| `gateway/zhiyu/index.js` | 注册 comm adapter（im-bridge 后、404 前） |
| `lib/zhiyu-comm-adapter.js` | 新：ref 解析、请求构造、fetch 投递（永不 throw） |
| `scripts/zhiyu-comm-deliver.mjs` | 新：`agent_messages` → adapter 的 CLI 入口 |
| `scripts/test-zhiyu-comm-adapter.mjs` | 新：express + 临时 zhiyu store 集成测试 |
| `lib/zhiyu-comm-adapter.test.mjs` | 新：映射/缺 ref/缺身份/HTTP 错误/fetch 注入测试 |
| `scripts/test-zhiyu-comm-deliver.mjs` | 新：临时 sqlite + 本地 HTTP stub 的 CLI 测试 |

## 5. 边界、反目标与回滚

- **anti_goals**：不在智语建第二张 agent 消息表或义务状态机；不经过 room-router 触发自动 agent 回合；不让 `zhiyu-manager` MCP 获得发消息写面；不做 inbound 房间消息→ACF 自动回写；不把客户房间数据写进内部账本/知库。
- **权限**：复用 per-cell credential 与 owner 校验；`cellOwnerOf` 存在时不信任客户端声称的 actor；拒绝跨租户房间。
- **已知取舍**：投影只在显式 CLI 调用（`zhiyu-comm-deliver`）时触发，不做常驻 outbox worker；后续如需批量/自动投递，再在 ACF 内核加 outbox，不在本 change 加第二投递表。
- **回滚**：移除新路由注册与新增文件即可；已投影的房间行只是普通 agent 消息，不影响房间继续使用；不依赖/不改变既有 `/api/zhiyu/rooms/:id/messages`。