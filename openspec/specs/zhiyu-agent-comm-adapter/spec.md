# zhiyu-agent-comm-adapter Specification

## Purpose
平台交流内核（`agent_messages`）到智语房间的单向投影：内部机器鉴权、租户归属、幂等写入房间时间线、不触发 room-router；智语只做人的场所，不承担第二套 agent 账本/义务语义。

## Requirements

### Requirement: 智语内部 comm 投影路由受租户边界保护

`gateway/zhiyu/comm-adapter.js` MUST 注册 `POST /api/zhiyu/comm/rooms/:id/messages`，使用 `x-cloud-gateway-secret` 的 per-cell credential 校验身份；提供 `cellOwnerOf` 时未知 cell 或 `room.ownerEmail` 不匹配 MUST 返回 401/403 且不写房间消息；房间不存在 MUST 404，房间已结束 MUST 409，缺 `messageId` 或空 `content` MUST 400。

#### Scenario: 跨租户/非法凭证被拒且不落消息

- **WHEN** 用不属于房间 owner 的 cell credential 或空凭证调用 `POST /api/zhiyu/comm/rooms/:id/messages`
- **THEN** 返回 401/403，房间 `messagesAfter` 行数不变

### Requirement: 投影消息幂等且不触发 agent 回合

`POST /api/zhiyu/comm/rooms/:id/messages` MUST 以 `kind:"agent"` 写入房间消息，`meta.comm` 含 `messageId`、`threadId`、`from`、`form`、`refs`，`clientMsgId` 为 `comm:<messageId>`；同一 sender/房间/`messageId` 重复投递 MUST 返回相同 seq 且 `duplicate:true`，不新增行；该路由 MUST NOT 调用 `humanMessageHook`、`callAgent` 或 room-router 回合。

#### Scenario: 同一 messageId 两次投递只显示一条

- **WHEN** 用同一 `{messageId:"amsg_1", content:"卡点", from:"role:tide-worker"}` 连续调用投影路由两次
- **THEN** 第一次返回 `{ok:true, seq, duplicate:false}`，第二次返回相同 `seq` 且 `duplicate:true`
- **AND** 房间中只新增一条 `kind:"agent"` 消息，其 `meta.comm.messageId === "amsg_1"`；room-router 的 `callAgent` 调用次数为 0

### Requirement: 平台 adapter 从 refs 解析房间并结构化返回

`lib/zhiyu-comm-adapter.js` MUST 提供 `roomIdFromRefs(refs)`、`buildZhiyuCommRequest(message, env)`、`deliverMessageToZhiyu(message, deps)`。仅 `zhiyu_room:<id>` ref 触发投递；无 ref 或缺 `CELL_GATEWAY_SECRET`/`CELL_USER_EMAIL` MUST 返回 `{ok:false, skipped:...}`；非 2xx 或网络异常 MUST 返回 `{ok:false,error}` 且不抛错；成功 MUST 返回 `{ok:true, roomId, messageId, seq, duplicate}`。

#### Scenario: 无房间 ref / 网关失败均不伪造成功

- **WHEN** 对没有 `zhiyu_room:` ref 的消息调用 `deliverMessageToZhiyu`，以及对有 ref 的消息注入返回 HTTP 500 的 fetch
- **THEN** 前者返回 `{ok:false, skipped:"no_zhiyu_room_ref"}` 且未发起 fetch；后者返回 `{ok:false, error}` 且不抛出异常

#### Scenario: ref 解析与请求体正确

- **WHEN** 对 `refs:["task:t1","zhiyu_room:zyroom_1"]`、`title:"卡点"`、`body:"请看"`、`from:"role:tide-worker"` 的消息构造请求
- **THEN** 目标 URL 以 `/api/zhiyu/comm/rooms/zyroom_1/messages` 结尾，body 含 `messageId/threadId/from/content/form/refs`，且 headers 带 `x-cloud-gateway-secret` 与 `x-actor-email`

### Requirement: CLI 投递入口可读账本并调用 adapter

`scripts/zhiyu-comm-deliver.mjs <message-id> [--store <sqlite path>]` MUST 读取 `agent_messages` 中对应消息并调用 `deliverMessageToZhiyu`；成功或 duplicate MUST 输出一行 JSON `{ok:true, delivery:{...}}` 且 exit 0；skip/error/未找到 MUST 输出结构化失败且 exit 1；缺 message-id MUST exit 2。

#### Scenario: 从账本投递一条带房间 ref 的消息

- **WHEN** 在临时 sqlite 账本写入一条 `refs:["zhiyu_room:zyroom_1"]` 的消息，并对本地 HTTP stub 运行 `node scripts/zhiyu-comm-deliver.mjs <id> --store <path>`
- **THEN** stub 收到 `POST /api/zhiyu/comm/rooms/zyroom_1/messages`，CLI exit 0 且 stdout JSON 的 `ok` 为 true、`delivery.roomId === "zyroom_1"`
