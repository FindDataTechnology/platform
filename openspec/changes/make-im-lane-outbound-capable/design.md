## Context

见 `proposal.md` 的 Why。实现所需的现状事实（均为 2026-11-18 生产实读）：

- `adapterForBot` 按 `bot.type` 分派五种适配器；`BOT_TYPES` 里没有「纯出流」类型。每个适配器
  同时声明 `verifyWebhook` / `parseMessage` / `sendText`，即**类型隐含了双向**——这是本 change
  要拆的第一个假设。
- `wecom.js` 的 `sendText` 打 `qyapi/cgi-bin/message/send`，需要 `access_token`，受企业可信IP
  约束。生产错误：`60020 not allow to access from your ip ... from ip: X`。
- `wecom-bot.js` 的 `sendText` 打回调带来的 `response_url`，绑定在该次回调上；超窗抛
  `no live response_url`。它自己注释写明「proactive sends to this channel are not supported」。
- 群机器人 Webhook（`webhook/send?key=`）**从未接入**：`add-wecom-group-chat` 的 proposal 与
  design 都把「webhook 出站推送」列为非目标，理由是「它只能出不能进，混进来会让人误以为能收」。
  那条判断对**入流**成立；对**出流**恰恰相反——它的「不校验出口 IP」正是我们最缺的性质。
- 绑定面 `GET /api/zhiyu-im-bridge/bots/:botId/room` 现返回
  `{zhiRoomId, enabled, roomLive}`；`roomLive` 是 `true|false|"unknown"`。
- 出流游标 `bots.zhi_bridge_cursor` 只由 `tickBot` 前进。今天重绑实测：新 bot 的 cursor 是它
  自己上次的值（41），房间尾部是 94，于是它从 41 往回补，逐条尝试发送，全部失败。
  注意 `tickBot` 读的是 `db.listBots()` 的**当次快照**，因此外部直接改库改 cursor 会被在跑的
  tick 用旧值覆盖回去（今天踩到了：先置 94，下一 tick 又写回 57）。

## Goals / Non-Goals

Goals：
- 让「这条腿能不能寄回去」成为一个**可查询的事实**，且与真实发送路径同源，不是另外维护一份判断。
- 让出流不再硬绑在「受出口白名单约束」的那一条腿上。
- 让失败事件的措辞能直接指向处置动作。

Non-Goals：
- 不做群机器人 Webhook 的**入流**（平台不提供回调）。
- 不自动去企微后台加白（需要企业管理员的登录态，且改的是企业级配置）。
- 不引入「多条入流腿并存」——一个房间仍只有一个入流来源，避免同一条群消息被两处铸座。

## Decisions

**D1：能力是适配器声明的属性，不是调用方猜的。**

每个适配器新增 `outbound: { mode, note? }`：

| 适配器 | mode |
|---|---|
| `telegram` | `url-keyed`（bot token 在 URL，无出口约束） |
| `feishu` | `url-keyed` |
| `wechat-oa` | `proactive-ip-gated`（同样受 IP 白名单，只是厂商码不同） |
| `wecom`（自建应用） | `proactive-ip-gated` |
| `wecom-bot`（智能机器人） | `passive-window` |
| `wecom-webhook`（本 change 新增） | `url-keyed`，且 `inbound: false` |

- 为什么不把能力判断写在 `zhiyu-im-bridge.js` 里：那会让「哪些平台受限」这个知识散落两处，
  而且新人加适配器时必然忘记同步。放在适配器模块自己的导出里，加类型的人就在同一个文件里。
- 为什么不复用既有的 `adapterForBot` 返回值再包一层：它的契约是「给我 bot 行，给你适配器」，
  加字段是最小的改动面。

**D2：纯出流腿是**新的适配器**，不是给现有适配器加开关。**

`server/bots/wecom-webhook.js` 导出 `sendText`（`POST <webhookUrl>`，body `{msgtype:"markdown",
markdown:{content}}`）与 `inbound: false`；`verifyWebhook`/`parseMessage` 不存在。
`adapterForBot` 与 `BOT_TYPES` 照常收编它，但 `bots.js` 的入站路径在 `inbound === false` 时
直接拒绝注册 webhook 路由（没有回调可注册）。

- 为什么不复用 `wecom-bot.js` 里的 `sendText`：两者的 URL 来源不同（一个来自回调、一个来自
  配置），失败语义也不同（超窗 vs HTTP 错误）。合并会让「超窗」这个诊断条件失去依附点。
- 为什么允许它出现在 `BOT_TYPES`：绑定面要用同一套 CRUD 管理它；另起一套类型表会让「bot 列表」
  出现两种行。

**D3：出流腿指向另一行时，`tickBot` 用「出流行的凭据 + 入流行的 chatKey」。**

`bots.zhi_outbound_bot_id`（加性列，默认 NULL = 同一条腿）。`tickBot(inboundBot)` 里：

```
const outbound = inboundBot.zhiOutboundBotId ? db.getBot(inboundBot.zhiOutboundBotId) : inboundBot;
const adapter  = adapterForBot(outbound);
await adapter.sendText(outbound.credentials, chatKey, chunk);
```

游标仍记在**入流行**上（游标属于「这个房间的出流进度」，而房间是绑在入流行上的）。

- 为什么不把游标记在出流行上：一条出流 webhook 可以被多个入流腿共用，游标记在那儿会互相踩。
- 风险：出流行的凭据失效时，错误会指向出流行。事件里 SHALL 带上出流腿的名字（见 specs 的
  「失败事件说人话」）；这条在 tasks 里显式验证。

**D4：回灌防护靠「绑定即对齐」，不靠「跳过旧 seq」。**

PUT 绑定时把 `zhi_bridge_cursor` 设为房间当前尾部（通过网关的 events 面取一次 `tail=1`）。
不做「跳过 seq < boundAt 的行」，因为 seq 是房间内单调的、而 boundAt 是时间——用时间戳过滤会在
时钟漂移时不稳。

今天实测的坑要一并解决：**在跑的 tick 会用快照里的旧 cursor 覆盖外部写入**。所以 PUT 之后再
`reloadBot(updated)`（现有代码已这样做），并且 `tickBot` 在写 cursor 前重新读一次行的当前值取
较大者（`if (lastSeq <= current) skip write`）。这条是普适的，不只服务于本 change。

**D5：失败归因按病因，不按错误串匹配。**

`server/zhiyu-im-bridge.js` 已有的 `causeOf()` 会把错误串洗成可比对的形态。本 change 在它
之上加一层**病因判定**，只用两个来源：

- 适配器自己抛出的稳定错误（`wecom-bot` 的 `no live response_url` 是它自己写的，可靠）；
- 平台返回的结构化错误码（60020 / 45009 …）。

判定结果作为 `cause` 类别传给事件行，措辞按类别选。MUST NOT 对厂商 errmsg 做字符串包含判断——
那句话随时会变。

## Risks / Trade-offs

- **[组合腿让「谁在说话」变模糊]** → 事件行 SHALL 同时带出入流腿与出流腿的名字；绑定面把两者
  并排显示。代价是文案变长，但比「寄不出去却不知道哪条腿坏了」便宜。
- **[纯出流腿被误当成双向]** → `inbound: false` 让注册回调的路由直接不出现；绑定面明示「只出不进」。
- **[Webhook key 泄漏面]** → 群机器人 key 是 URL 凭据，等同密码。沿用现有 bot 凭据存储（与
  `corpSecret` 同级，`credentialFields` 标 `secret: true`），并在快照闸的经验下确认它不出现在
  公开面。这条要在 tasks 里作为验收项，不是「注意一下」。
- **[回灌防护改动影响既有绑定]** → 只在 PUT 时对齐，既有绑定不动；tick 的「取较大者」是幂等的，
  正常路径（cursor 单调前进）行为不变。
- **[`wecom-webhook` 无法知道群是否还在]** → 它失败时给的是 HTTP 错误而不是平台语义错误；
  如实报错即可，不假装能判断。

## Migration Plan

1. 加性迁移：`bots.zhi_outbound_bot_id TEXT NULL`（db.js 的迁移数组，`ALTER TABLE`）。
2. 适配器能力声明先落（纯数据），绑定面开始如实显示能力——这一步单独可上线，不依赖其它。
3. 再落 `wecom-webhook` 适配器与组合腿。
4. 最后的回灌防护（D4）独立可先上，因为它修的是普适问题。
5. 回滚：全部是加性字段与新增类型；回滚镜像即恢复。已写入的 `zhi_outbound_bot_id` 值为 NULL
   时行为与改动前一致。

## Open Questions

- 群机器人 Webhook 的 `markdown` 与智能机器人的 `markdown` 语法是否一致？——**实现时用真机验一次**
  （发一条含列表与链接的消息）。不影响 specs 与任务拆分，因为适配器只要「发出去且平台接受」。
- 是否需要给「出流腿」也做独立的健康探测（类似 `roomLive`）？——**本次不做**。出流能力的判断
  已由 `mode` 给出，实测失败会经事件行如实呈现；加探测需要为每个平台写探针，收益不抵成本。
