# serious-social-message-dedup-evidence Specification

## Purpose

为 serious-social 蓝图的 `us-zhiyu-message-dedup`（多渠道消息去重——同一句话只出现一次）故事提供可执行验收契约：以 `gateway/zhiyu/store.js`、`gateway/zhiyu/im-bridge.js`、`gateway/zhiyu/index.js`、`gateway/zhiyu/message-source.js` 与 `server/zhiyu-im-bridge.js` 的真实跨渠道去重与来源渠道标注为验收对象，以 `scripts/test-serious-social-stories.mjs` 的 `acc-zhiyu-dedup-1` 探针与 `scripts/test-zhiyu-message-dedup.mjs` 的 loopback HTTP 测试为判据，锁住同源消息跨渠道只保留一行且标注真实来源渠道、不同源消息不按内容误合并、以及可复跑探针口径。

## ADDED Requirements

### Requirement: 同一条源消息经 IM 桥与嵌入窗两路到达时，会话流只保留一行并标注真实来源渠道
同一空间（房间）同时接入 IM 桥与网站嵌入窗时，同一条源消息携带相同的 `sourceMessageId`（含 `platformMessageId` / `externalMessageId` 别名）经两路到达，房间会话流 MUST 只保留一行人类消息：先到通道落行并标注其真实渠道 `meta.source.channel`（IM 为 `im:<platform>`，嵌入窗为 `embed`，join 链接为 `link`），后到通道 MUST 被认领为 `duplicate: true` 并返回原行 `seq`，MUST NOT 追加第二行、MUST NOT 新起访客/IM 席位、MUST NOT 再次调度人类消息回合；反向顺序（嵌入窗先到、IM 回显后到）同样只保留优先落行的那一行及其真实渠道标签，嵌入窗读面也只见一行且标签一致。

#### Scenario: 同一源消息经 IM 桥与嵌入窗两路到达 → 只出现一次并标注 im:wecom / embed
- **WHEN** 运行 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-message-dedup --scenario acc-zhiyu-dedup-1`
- **THEN** 输出 `pass us-zhiyu-message-dedup.acc-zhiyu-dedup-1: …` 并退出 0；真实 loopback HTTP 下，先经 IM 桥（platform=wecom）送达携 `sourceMessageId` 的消息返回 200 且非 duplicate、行上 `meta.source.channel = im:wecom`、`meta.source.messageId` 为源消息 id、`meta.im.platform = wecom`；同一 `sourceMessageId` 再经嵌入窗送达返回 200 且 `duplicate: true`、`message.seq` 等于原行 seq 且房间成员数不变；`messagesAfter` 中该内容人类消息恰 1 行、`meta.source.channel` 保持 `im:wecom` 且仅调度 1 轮；反向顺序（嵌入窗先到）时流中 1 行保持 `meta.source.channel = embed`、仅 1 轮、不生成 `im_*` 席位、嵌入窗读面亦见 1 行且标签为 `embed`

### Requirement: 不同源消息不按内容误合并，同源消息重发仍折叠为一行
去重键 MUST 为房间作用域的 `(room_id, source_message_id)`（唯一索引 `idx_zy_room_messages_source_msg`，仅对非空 `source_message_id` 生效）；同一文本但 `sourceMessageId` 不同、或未携带任何源消息标识的消息 MUST 各自成行（不得按内容去重）；同一通道内重复发送同一 `sourceMessageId` MUST 返回原行 `{ seq, duplicate: true }` 且会话流仍只一行。

#### Scenario: 同文本不同源消息各自成行，同源重发折叠
- **WHEN** 运行 `node --test scripts/test-zhiyu-message-dedup.mjs`
- **THEN** `tests 4 / pass 4 / fail 0`；第三条测试中同一文本「好的」以两个不同 `sourceMessageId` 经嵌入窗发送、加两条无源消息 id 的 IM 消息，`messagesAfter` 中共 4 行人类消息（无内容去重）；同一 `platformMessageId` 经 IM 桥重复发送返回 `duplicate: true` 且 seq 相同、流中仅 1 行

### Requirement: IM 桥透传真实平台与平台消息标识，故事场景判据以真实实现的可复跑探针为证据
`server/zhiyu-im-bridge.js` 的 `handleInbound` MUST 把 bot 的真实 `platform`（显式传入优先于 `bot.type`）与平台消息 id 作为 `platform` / `sourceMessageId` 透传给网关，使网关行标签为 `im:<platform>` 且跨渠道去重生效；`scripts/test-serious-social-stories.mjs` 对 `us-zhiyu-message-dedup.acc-zhiyu-dedup-1` SHALL 锚定 `gateway/zhiyu/*` 与 `server/zhiyu-im-bridge.js` 的真实去重与来源渠道实现并真跑 `scripts/test-zhiyu-message-dedup.mjs`，任一断言不成立 MUST 具名 fail 非零退出；change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-zhiyu-dedup-1`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-social-message-dedup-evidence` 与探针命令
- **THEN** 声明校验输出 `serious-social-message-dedup-evidence: 1 scenario declaration(s) valid`，探针输出 `pass us-zhiyu-message-dedup.acc-zhiyu-dedup-1` 并退出 0；第四条测试中 `createZhiyuImBridge` 发往网关的请求体 `platform = "wecom"`、`sourceMessageId = "wecom-msg-42"`