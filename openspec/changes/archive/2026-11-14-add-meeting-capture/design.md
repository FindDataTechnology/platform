## Context

动机见 `proposal.md — Why`。决定实现形状的既有事实（2026-11-13 实测，均已上产）：

1. **两服务两库**：采集库在平台进程（`server/voice-capture.js` → `db.getDb()`，
   `voice_captures` / `voice_capture_chunks`）；房间库在网关进程
   （`gateway/zhiyu/store.js` → `zhiyu.db`，`zy_rooms` / `zy_room_members` / `zy_messages`）。
   `registerZhiyuRoutes` 只在 `gateway/index.js` 被调用，平台不注册房间路由。
2. **唯一跨进程通路已经存在**：网关机器面
   `POST /api/zhiyu/capture-ingest/rooms/:id/messages`（`x-cloud-gateway-secret` + `x-actor-email`，
   整批先校验、只收带证据的消息），平台侧由 `POST /api/voice/captures/:id/zhiyu-room` 调用它。
3. **路由侧已就位、不需要改**：`voiceRoute` seam 读 `message.meta.capture`
   （`{streamId, mode, declaredMemberId?, seatOwnerMemberId?}`）→ `attributeStreams` →
   `decideAddressee`；`seatsAsRoomTeams()` 把席位的 `onBehalfOf` 翻成 router 认的
   `ownerMemberId`；`ATTRIBUTION_CERTAIN = ["session","bound"]`。
4. **切分侧已就位**：`server/capture-room-messages.js` 的 `captureRoomMessages({capture, view})`
   按「连续同一说话人」切分并给每条造证据；一路一人时自然产出**一条**消息。
5. **词元 ASR 没有 diarization**（`verbose_json` 被静默忽略、`diarized_json` 400）⇒ 一路采集
   只可能有一个匿名簇，因此「一人一路」不是选择而是物理约束。
6. **房间里没有 teams 表**：`zy_room_members` 只有 `kind='user'`（ref=邮箱）与
   `kind='agent'|'facade'`（`on_behalf_of`=主人）；归属靠 `on_behalf_of` 这层翻译。

## Goals / Non-Goals

**Goals**
- 让「同一场会议」成为一个可命名、可读、有生命周期的东西，而不是几份互不知情的采集。
- 加入即认领：参会者拿到属于自己的一路，归属在**音频之前**就成立（席位绑定），不靠事后贴名。
- 保持「一条消息一个人」与「不确定即确认」两条既有硬约束，一条也不放宽。

**Non-Goals**
- 不做跨设备时钟对齐、不做实时流式、不做声纹、不做自动纪要生成。
- 不改路由优先级、不改计费口径、不改可见性规则、不改音频保留窗。
- 不做「一人多路」（同一成员两台设备各一路）——本件里同一成员只有一路。

## Decisions

### D1 — 会议实体放在**网关**（房间库），平台只持有弱引用

「谁参加了这间房的这场会议」是**房间事实**：参会资格要读 `zy_room_members`，会议状态要和
`zy_rooms.status` 一起被房间路由读到。放平台则每次参会判定都要回调网关，且房间结束时平台不知道。
因此：网关新建 `zy_meetings` 与 `zy_meeting_participants`；平台 `voice_captures` 只加一个
**可空**的 `meeting_id`（空 = 散装采集，行为逐字不变）。

*替代方案*：会议放平台、房间侧只存 id。否决——参会资格与房间生命周期分居两地，正是这类
「看着有、其实判不了」的故障温床。

### D2 — 加入用「房间成员身份」而不是新发一套邀请令牌

发起/加入/结束都走已认证的房间成员身份（与发消息同一套 `authorize`）。加入成功即在该成员名下
建一路采集，并把「这一路是谁」写进 `zy_meeting_participants`。

*替代方案*：给每人发一个一次性 join token，设备凭 token 自领。否决——那会多开一套凭据面，
而房间成员身份已经足够表达「谁能参加这场会议」；token 只在「非成员旁听」时才需要，本件不做。

### D3 — 一路 = 一份既有 capture + `meeting_id`，**不新建 stream 表**

`voice_captures` 已经是「一路音频 + 分片 + 归并 + 预算 + 保留 + 放弃」的完整单位。再造一张
`streams` 表会让这六条规则各长一份第二实现，而它们每一条都踩过坑（分片重试、预算门、
保留清理、放弃即删除）。

*替代方案*：新建 `zy_meeting_streams(captureId, memberId, …)` 只作**索引**（gateway 侧仍需
知道「这场会议有哪几路」）——这是必要的，但它存的是映射而不是采集本身。

### D4 — 证据里的 `streamId` 用 `<meetingId>#<成员邮箱>`

理由：跨进程稳定（capture id 只在平台侧有意义，且一路被放弃重录后会变），可读（人一眼看出
「这场会议的张三那一路」），且不含任何声音特征。

**但不能只信它**：机器面必须校验 `meetingId` 是该房间里一场 `open` 的会议、
`seatOwnerMemberId` 是该房间的成员且**确实加入了这一路**。否则「带证据」就退化成「客户端自称」，
而这正是整条链路唯一不能被伪造的地方。

### D5 — 顺序按**到达**，读面如实标注

各设备时间轴独立，没有共同时钟；用音频偏移跨设备排序会得到看似精确、实则错序的转写。
网关 `zy_messages.seq` 自增即到达序，会议视图明确写「到达顺序，非严格时间序」。

*替代方案*：以第一路的开始时间为基准做偏移折算。否决——误差可达秒级且不可观测，
比「承认按到达」更糟。

### D6 — 会议结束不级联删除，只停止接受加入

采集有自己的保留窗与放弃语义，而且「结束会议」不等于「现在就要删记录」。
会议结束只做三件事：状态置 `ended`、拒绝新的加入、视图标出未结束的那几路。

### D7 — 待确认沿用既有 `needs_confirmation`，不新增状态机

没有加入会议的那一路（混录、外部设备、转发文件）照旧以 `mode: "mixed"` 入房 ⇒
`needs_confirmation`，候选来自房间花名册，选中谁发谁。**不为会议新开一套「待归属」实体**。

### D8 — 权限面

- 发起 / 结束：房间所有者，或已加入该会议的成员。
- 加入：该房间的成员（含访客席位按房间既有规则）。
- 读视图：该房间成员。
- 入房：仍只走机器面，且 actor 必须是该房间成员（既有校验已如此）。

## Risks / Trade-offs

- **一人多设备**（同一人两台机各一路）在本件里被合并成一路（重复加入返回同一路）。
  → 若真实需求存在，键从 `(meetingId, memberRef)` 改成 `(meetingId, memberRef, deviceId)`；
  留下这个扩展点，但本件不实现。
- **消息条数**：N 人 × 每人一条（一路一人且按路聚合），不会爆炸；但若某人那一路特别长，
  `CAPTURE_MESSAGE_MAX = 16_000` 会切成几条——同一路的几条共享同一 `streamId`，读面仍能归组。
- **参会者悄悄不来**：视图只报「已加入/未加入」，不催；不做推送提醒（通知面是另一件）。
- **会议 id 泄漏**：`streamId` 里带 meetingId，但它只出现在房间内的消息 meta 上，
  可见性仍是房间的可见性，不新增暴露面。
- **放弃一路**：`abandonCapture` 已删音频与文本、`purgeAttributions` 已清归属；
  视图需要把该路标成「已放弃」而不是「未结束」，否则会让人以为还能录。

## Migration Plan

1. 网关加两表（`zy_meetings`、`zy_meeting_participants`），全新、可空，旧数据零影响。
2. 平台 `voice_captures` 自迁移加 `meeting_id TEXT`（可空）；空值语义 = 散装采集，
   沿用今天的行为，无需回填。
3. `capture-ingest` 增加**可选** `meetingId` 参数与校验：不带 = 行为逐字不变（已上产的那条路）。
4. 三端 UI 分两步：先 web（会议入口 + 视图），再小程序/移动端（共用同一状态机与文案）。
5. 回滚：隐藏会议入口即回到「各录各的」；表与列都可空，回滚不需要数据修复。
   出片后若需回退镜像，回滚点按发布记录写在 GitOps 注释里。

## Open Questions

- 会议纪要（把一场会议的多条消息拼成一份可导出的纪要）是否紧随本件？本件不做，
  但它会是会议视图的自然下一步。
- 非成员的「旁听/外部接入」是否需要一场开放的会议？本件只允许房间成员加入。
