---
lane: fix
stories:
  - us-zhiyu-voice-meeting
---

# Change: serious-social-voice-meeting-evidence

## Why

`us-zhiyu-voice-meeting`（语音/会议场景里分身旁听并接话）的实现已经在本仓落地（`add-ai-native-meeting`、`add-voice-routing`、`add-meeting-capture` 等既有规格与实现）：

- `gateway/zhiyu/meeting-agent-routes.js`：会议 agent 机器面三路由——`POST /api/zhiyu/meetings/:id/utterance`（音频 → `voiceForward.transcribe` → `utteranceToMessage` → `deliverEvidenceMessage` 落进房间，per_stream 证据）、`GET /api/zhiyu/meetings/:id/to-say`（按光标返回会议里 `kind=agent` 的回应，供会议 worker 朗读）、`POST /api/zhiyu/meetings/:id/speak`（文本 → 目录三层音色 `agentVoiceFor` → TTS 音频）；
- `gateway/zhiyu/meeting-agent.js`：`deliverEvidenceMessage` 写人类发言行（带 `capture.meetingId` / `meta.meetingId`）并 await `humanMessageHook`；
- `gateway/zhiyu/room-router.js`：`onHumanMessage` 用 `matchMentions`（`voice-router.js` 的 `@` 词法）按席位展示名点名，点名优先于广播征询（`mentioned.length ? mentioned : …`），`runTurn` 把分身回应写成 `kind: "agent"` + `replyToSeq: message.seq` 的会话行（mode=direct）；
- `gateway/zhiyu/index.js`：`registerMeetingAgentRoutes(app, { …, humanMessageHook })` 把会议机器面接到房间路由。

但既有测试 `scripts/test-meeting-agent-routes.mjs` 只覆盖 utterance/speak/to-say 各自契约（to-say 靠手写 agent 行），没有一条把「会中场主点名 → 分身被唤醒回应 → 回应回写会话文字记录 → to-say 取到 → speak 开口」串起来的真跑测试；`scripts/test-serious-social-stories.mjs` 也没有 `us-zhiyu-voice-meeting.acc-zhiyu-voice-1` 场景探针。同时蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为缺口，场景证据链无法闭合。本 change 只做验收收口：新增可复跑探针与真跑测试、把已实现的行为登记为 story-evidence 载体、双侧登记关系，不改已经生效的会议/语音运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-zhiyu-voice-meeting` — 语音/会议场景里分身旁听并接话（r-host / r-avatar）。

## What Changes

1. 新增 `scripts/test-zhiyu-voice-meeting.mjs`：真跑 `registerZhiyuRoutes`（含会议 agent 路由 + 房间路由）+ 假词元语音通道的 loopback HTTP 集成测试（1 条：`acc-zhiyu-voice-1`）。
2. 在 `scripts/test-serious-social-stories.mjs` 新增 `us-zhiyu-voice-meeting.acc-zhiyu-voice-1` 场景探针：锚定 `meeting-agent-routes.js` / `meeting-agent.js` / `room-router.js` / `index.js` 的真实符号，并真跑 `scripts/test-zhiyu-voice-meeting.mjs`（不读静态文案、不伪造回执）。
3. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-zhiyu-voice-1` 到 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-voice-meeting --scenario acc-zhiyu-voice-1`。
4. 新增 `specs/serious-social-voice-meeting-evidence/spec.md` 规格增量，锁住会中点名 → 分身回应入会话文字记录 → to-say/speak 开口，以及探针可执行证据口径。
5. `product-blueprints/serious-social.yaml`：为 `us-zhiyu-voice-meeting` 登记 `links.changes: [serious-social-voice-meeting-evidence]`，蓝图 version 11→12 并追加 history v12（故事正文、acceptance 文本与 `status: draft` 保持不变）。

## 判据口径

- `acc-zhiyu-voice-1`：`scripts/test-zhiyu-voice-meeting.mjs` 真跑 `registerZhiyuRoutes` 的 loopback HTTP（假词元语音通道只替换上游 STT/TTS，不替换网关路由/存储/房间路由）：
  - 房间创建、两个分身席位（facade，`onBehalfOf=场主`：我的分身 / 旁观分身，邀请策略 auto_accept）入座；
  - `POST /api/zhiyu/rooms/:id/meetings` 开一场会议，`POST /api/zhiyu/meetings/:id/join` 场主 join；
  - `POST /api/zhiyu/meetings/:id/utterance`（机器门 + 音频，STT 转写出「@我的分身 这个方案你怎么看？」）→ 200，STT 经部署凭据调用 1 次，消息以 `per_stream` 证据落进房间（`meta.meetingId` = 会议 id）；
  - `GET /api/zhiyu/rooms/:id/messages` 文字记录同时含场主原话（kind=human）与分身回应（kind=agent、content = 回应、`replyToSeq` = 原话 seq、`senderMemberId` = 我的分身席位 id、mode=direct）；只有被点名的分身被 callAgent 唤醒（1 次，旁观分身不抢话），提示词带场主原话；
  - `GET /api/zhiyu/meetings/:id/to-say` 返回该回应（items 1 条、seq/text/memberId 对齐、cursor = 回应 seq，after=cursor 幂等为空）；
  - `POST /api/zhiyu/meetings/:id/speak` 用目录默认音色 `tencent-tts:101001` 合成 WAV，TTS 入参 input = 分身回应文本（分身在会中开口）。

## Non-goals

- 不改 `gateway/zhiyu/*` 的运行时行为，不重实现会议/语音/房间路由；
- 不改 `product-blueprints/serious-social.yaml` 的故事正文、acceptance 文本与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改其他故事与历史归档 change；不联网（假语音通道走 127.0.0.1 loopback）、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-social-voice-meeting-evidence/*`、`product-blueprints/serious-social.yaml`。
- 测试：新增 `scripts/test-zhiyu-voice-meeting.mjs`；扩 `scripts/test-serious-social-stories.mjs` 的 `us-zhiyu-voice-meeting.acc-zhiyu-voice-1` 场景判据；无新增运行时实现。