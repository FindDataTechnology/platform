# serious-social-voice-meeting-evidence Specification

## Purpose

为 serious-social 蓝图的 `us-zhiyu-voice-meeting`（语音/会议场景里分身旁听并接话）故事提供可执行验收契约：以 `gateway/zhiyu/meeting-agent-routes.js`、`gateway/zhiyu/meeting-agent.js`、`gateway/zhiyu/room-router.js` 与 `gateway/zhiyu/index.js` 的真实会议语音链路为验收对象，以 `scripts/test-serious-social-stories.mjs` 的 `acc-zhiyu-voice-1` 探针与 `scripts/test-zhiyu-voice-meeting.mjs` 的 loopback HTTP 测试为判据，锁住「会中场主点名分身 → 分身在该场开口回应 → 回应回流会话文字记录」与可复跑探针口径。

## ADDED Requirements

### Requirement: 会中场主点名分身，被点名的分身在同一场回应并回写会话文字记录
一场进行中的语音/会议（会议 open、场主已 join）里，场主经会议 utterance 路由说出含 `@<分身展示名>` 的点名话语，MUST 以 per_stream 证据落进会议所属房间的会话文字记录；房间路由 MUST 按 `@` 名字点名优先于广播征询，只唤醒被点名的分身席位（未被点名的其他席位 MUST NOT 被唤醒），被点名分身的回应 MUST 以 `kind=agent` 行追加进同一会话文字记录、`replyToSeq` 指回场主原话的 seq、`senderMemberId` 归属该分身席位，且 `to-say` 读面 MUST 能按光标取到该回应（`after=cursor` 幂等为空）。

#### Scenario: 会中场主点名分身 → 分身回应入会话文字记录并从 to-say 取到
- **WHEN** 运行 `node scripts/test-serious-social-stories.mjs --story us-zhiyu-voice-meeting --scenario acc-zhiyu-voice-1`
- **THEN** 输出 `pass us-zhiyu-voice-meeting.acc-zhiyu-voice-1: …` 并退出 0；真实 loopback HTTP 下，`POST /api/zhiyu/meetings/:id/utterance` 经假词元通道 STT 转写「@我的分身 这个方案你怎么看？」返回 200 且 delivered 1 条，消息 `meta.capture.mode = per_stream`、`declaredMemberId = 场主`、`meta.meetingId = 会议 id`；`GET /api/zhiyu/rooms/:id/messages` 中出现恰好 1 条 `kind=agent` 回应（内容为分身回复、`replyToSeq` = 原话 seq、`senderMemberId` = 我的分身席位 id、`meta.mode = direct`）；`callAgent` 只被唤醒 1 次且对象是被点名的「我的分身」（提示词含场主原话，旁观分身未被调用）；`GET /api/zhiyu/meetings/:id/to-say` 的 items 恰 1 条且 seq/text/memberId 对齐、cursor = 回应 seq，`?after=<cursor>` 再取为空

### Requirement: 被点名分身在会中「开口」——回应经目录音色合成语音
会议 worker 取到分身的回应后，`POST /api/zhiyu/meetings/:id/speak` MUST 用目录三层音色（席位 → post → 部署默认）把该回应文本合成为音频并返回 `audio/wav` 与 `x-voice-used`（部署默认 `tencent-tts:101001`）；TTS 上游 MUST 只经部署凭据调用，入参 `input` MUST 等于分身回应文本。

#### Scenario: 分身回应经 speak 合成为 WAV（目录默认音色）
- **WHEN** 运行 `node --test scripts/test-zhiyu-voice-meeting.mjs`
- **THEN** `tests 1 / pass 1 / fail 0`；`POST /api/zhiyu/meetings/:id/speak`（`{ text: 分身回应, seatRef: 场主 }`）返回 200、`content-type: audio/wav`、`x-voice-used: tencent-tts:101001`，响应字节等于假 TTS 上游返回的 WAV；假 TTS 记录到恰 1 次调用且 `input` 等于分身回应文本、`model = tencent-tts`、`voice = 101001`

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-serious-social-stories.mjs` 对 `us-zhiyu-voice-meeting.acc-zhiyu-voice-1` SHALL 锚定会议 utterance/to-say/speak 路由、`deliverEvidenceMessage` + `humanMessageHook`、房间路由的 `@` 点名优先与 `kind: "agent"`/`replyToSeq` 回写，并真跑 `scripts/test-zhiyu-voice-meeting.mjs`；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `acc-zhiyu-voice-1`，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs serious-social-voice-meeting-evidence` 与探针命令
- **THEN** 声明校验输出 `serious-social-voice-meeting-evidence: 1 scenario declaration(s) valid`，探针输出 `pass us-zhiyu-voice-meeting.acc-zhiyu-voice-1` 并退出 0；探针锚定 `gateway/zhiyu/meeting-agent-routes.js`（utterance/to-say/speak）、`gateway/zhiyu/meeting-agent.js`（`deliverEvidenceMessage` + `humanMessageHook`）、`gateway/zhiyu/room-router.js`（`matchMentions`/`resolveMentions`、点名优先、`kind: "agent"` 与 `replyToSeq`）与 `gateway/zhiyu/index.js`（`registerMeetingAgentRoutes` 接 `humanMessageHook`）的真实符号