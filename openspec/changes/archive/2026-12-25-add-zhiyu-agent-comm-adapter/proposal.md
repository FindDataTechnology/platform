---
lane: deep
stories: [us-ac-zhiyu-surface, us-zc-comm-surface]
---

# Proposal: add-zhiyu-agent-comm-adapter — 智语作为人侧场所消费平台交流内核

## Stories

- `us-ac-zhiyu-surface`：智语房间作为人侧场所消费交流内核的投递。
- `us-zc-comm-surface`：智语作为人机协作场所消费交流内核。

## Why（2026-12-24）

- **定位纠偏**：`zhiyu-communication` 蓝图 v3 已明确智语是「人机协作场所/在场」产品（房间、成员、公告、网站接待、语音/会议），平台级 agent 交流归 `agent-communication` 蓝图。智语不应成为第二套 agent 消息账本，也不能靠 `zhiyu-manager` MCP 的 read/propose 工具冒充 agent 互通。
- **今天缺口（`origin/main` 实测）**：`facet-agent-comm` 已有 `agent_messages` 账本、统一信封、`facet msg` CLI；`add-facet-comm-center` 在补 `/comm` 与读面；但一条 `agent_messages` 消息没有任何路径投影进智语房间——`gateway/zhiyu/index.js` 的 `POST /api/zhiyu/rooms/:id/messages` 只接受用户席位的 human 消息，agent 行由 room-router 回合写入。结果是 agent 间的请求/结论只能在内部账本里，人侧场所看不到，也无法用统一 `message_id` 追溯。
- **为什么现在**：智语已在所有智能体的平台基线 MCP 中（`zhiyu-manager`），同时平台正在收口单一交流内核；现在补一个明确的 outbound adapter 能把「智语产品层 vs 交流内核」的边界钉住，避免后续再走成两套协议。
- **世界级判据（benchmark）**：frontier = Slack/Mattermost 的 bot 可以把消息发到频道，但消息与义务账本脱节；企业 agent 平台常把消息锁在框架内；gap = 我们的账本已有义务/去重/线程锚，却缺少到人侧场所的可幂等投影；lead_criterion = 一条带 `zhiyu_room:<id>` ref 的 ACF 消息可重复投递到房间而不重复显示，房间有人类可见时间线与来源锚，且不触发 agent 回合循环；跨租户投递被硬拒。
- **非目标**：不新建智语侧 agent 消息表/义务状态机；不把房间人类回复反向写成 `agent_messages`（inbound 映射另立后续 change）；不修改 `zhiyu` 房间 UI/语音/会议；不做 Mattermost 替换（另立 `retire-mattermost-native-delivery`）；不改变 `zhiyu-manager` MCP 只读/propose 契约；不把客户房间数据与内部账本混库。

## What Changes

1. **智语网关内部 comm 投影路由**：新增 `gateway/zhiyu/comm-adapter.js`，导出 `registerZhiyuCommAdapter(app, {store, secret, cellOwnerOf})`，注册 `POST /api/zhiyu/comm/rooms/:id/messages`：
   - 机器凭证沿用 `im-bridge.js` 的 `x-cloud-gateway-secret` + cell credential 校验与 `cellOwnerOf` 归属校验；未知/非本租户房间 401/403，房间不存在 404，已结束 409，缺 `messageId`/`content` 400。
   - 以 `kind:"agent"` 的成员（`store.memberEnsure`，ref 取信封 `from`）投影成一条房间消息：`store.messageAppend({kind:"agent", senderMemberId, content, meta:{comm:{messageId, threadId, from, form, refs}}, clientMsgId:"comm:"+messageId})`；重复 `messageId` 返回同一 seq 与 `duplicate:true`。
   - **不调用 `humanMessageHook` / room router / callAgent**，避免 agent 消息触发回环回合。
   - 在 `gateway/zhiyu/index.js` 的 im-bridge 注册之后、404 catch-all 之前注册。
2. **平台侧 adapter**：新增 `lib/zhiyu-comm-adapter.js`：
   - `roomIdFromRefs(refs)`：从 `zhiyu_room:<id>` 取房间 id；无 ref 返回 null；
   - `buildZhiyuCommRequest(message, env)`：拼出目标 URL（`GATEWAY_INTERNAL_URL` 或 `http://127.0.0.1:${GATEWAY_PORT||3080}`）、身份头（`CELL_GATEWAY_SECRET` / `CELL_USER_EMAIL`，复用 zhiyu-manager 约定）与 body `{messageId, threadId, from, content, form, refs}`；
   - `deliverMessageToZhiyu(message, deps)`：注入 fetch/env，结构化返回 `{ok:true, roomId, messageId, seq, duplicate}` 或 `{ok:false, skipped|error}`；**永不 throw**；缺 room ref/缺身份返回 skipped，非 2xx/网络错误返回 error。
3. **CLI 投递入口**：新增 `scripts/zhiyu-comm-deliver.mjs <message-id> [--store <sqlite path>]`，从 `agent_messages` 读一条消息并调用平台 adapter；成功/duplicate 输出 JSON 并 exit 0，skip/失败 exit 1，缺 id/用法错误 exit 2。
4. **测试**：新增 `scripts/test-zhiyu-comm-adapter.mjs`（真实 express + 临时 zhiyu store 夹具，覆盖鉴权、归属、幂等、无 router 触发）、`lib/zhiyu-comm-adapter.test.mjs`（纯映射与 fetch 注入，覆盖 skip/error 不抛）、`scripts/test-zhiyu-comm-deliver.mjs`（临时 sqlite + 本地 HTTP stub 验证 CLI）。

## Capabilities

### New Capabilities

- **zhiyu-agent-comm-adapter**：智语房间对平台 `agent_messages` 的幂等投影契约：内部机器鉴权路由、租户归属、投影字段与 CLI 入口。

### Modified Capabilities

（无：本 change 不改变现有 `/api/zhiyu/rooms/:id/messages` human 路由、room-router 回合语义或 `agent_messages` 信封/状态机。）

## Impact

- **新增文件**：`gateway/zhiyu/comm-adapter.js`、`lib/zhiyu-comm-adapter.js`、`scripts/zhiyu-comm-deliver.mjs` 及对应测试。
- **修改文件**：`gateway/zhiyu/index.js` 仅增加 import 与注册调用。
- **API**：新增内部 `POST /api/zhiyu/comm/rooms/:id/messages`；需要合法 per-cell credential（非公开用户 API），沿用 `cellOwnerOf` 做租户边界。
- **数据**：房间消息表新增 agent kind 投影行与 `meta.comm` 锚；不新建表；`agent_messages` 是唯一账本。
- **回滚**：删除新增路由与 adapter/CLI 即可；已投影的房间消息保留可读，不影响普通房间对话。