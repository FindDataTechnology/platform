## Context

服务端已完整（`server/routes/voice.js` 收 `speakerMode`/`meetingId`、`metaFor` 按
`speakerMode === "session"` 直归属 owner、网关 `POST /api/zhiyu/meetings/:id/capture`
幂等绑定、`capture-ingest` 校验「成员已加入」）。缺的只有客户端三个动作：
① create 时声明会话身份 + 会议标识；② 创建后绑定到会议那一路；③ 入房带出会议房间号。

三条约束塑造方案：
- **身份只来自服务端**：`captureOwner(req)` 由认证主体推导（`voice.js:527`）；网关 1.2 的
  「不接受客户端自称的身份」是既定裁决，客户端不得传 `memberId`/`seatOwnerMemberId`。
- **运输层不做决策**：miniapp `capture-upload.ts` 头注明确「切片与重试决策来自
  `@platform/core`，运输层只驱动传输」，新字段必须走同一契约，两端（Taro / fetch）逐字对称。
- **录音 UI 不复制**：`MeetingPanel` 头注声明「不提供重录，那是采集车道的事」。

## Goals / Non-Goals

**Goals:**
- 加入会议后，一次点击即可开始「本人这一路」的录制，创建即绑定，结束即可按路入房派发给本人。
- 三端（web / miniapp / app）行为一致、文案一致、失败语义一致。
- 散装采集路径零变化（有断言守卫）。

**Non-Goals:**
- 不动服务端与网关（零改动是验收条件）。
- 不做多人同时录制的混音/对齐（会议仍是「每人一路」，不引入共享时钟）。
- 不把录音 UI 搬进会议面板（面板只给入口）。
- 不在本变更里做 6.2 真机验收（那是接线落地后的人工项）。

## Decisions

### D1 会话身份声明而非身份值
客户端只传 `speakerMode: "session"` + `meetingId`，绝不传成员标识。归属家由服务端按认证主体定。
**替代方案**：客户端传 `memberRef` —— 否决，违反「不接受客户端自称身份」，且会为伪造归属开口子。

### D2 绑定时机 = create 成功后立刻（幂等路由，失败不阻断录音）
绑定失败（如会议刚结束）时提示用户并可重试；录音本身继续。未绑定就不入房——宁可让这一路
不派发，也不让它在没有席位证据的情况下派给任何人。
**替代方案**：结束时才绑定 —— 否决，会议读面在中途看不到「哪一路是谁」，且结束时失败会丢掉整段录音的归属。

### D3 入房房间号从会议上下文带出，确认语义不变
`meeting.roomId` 直接预填 `sendToRoom`，仍走既有 `confirm: true`（人确认才入房）。
**替代方案**：自动入房 —— 否决，破坏既有的「入房是一次确认」契约。

### D4 入口位置：会议面板/房间页给入口，录制仍走采集车道
web：`MeetingPanel` 已加入态给「记录我这一路」；打开 `CaptureSession` 时传 `meetingId`（新可选 props）。
miniapp/app：房间页会议卡给同一入口，进入 `CaptureEntry` 的会议模式。
**替代方案**：在面板里内嵌录音组件 —— 否决，重复实现切片/重试，必然与采集车道漂移。

### D5 运输契约对称扩展
`CaptureUploadRequest`（miniapp `capture-upload.ts`）的 `create` op 增 `speakerMode?`、`meetingId?`；
Taro 与（移动端）fetch 两个 transport 都只做字段透传。web 侧 `CreateCaptureOptions` 同步加两个可选字段
（`SpeakerMode` 类型已存在于 `capture-api.ts`）。
**替代方案**：客户端各自拼 body —— 否决，两端会出现字段名/截断规则不一致。

### D6 测试形状：录 stand-in + 反向守卫
沿用 `test-meeting-capture-e2e.mjs` A 段的「录制 stand-in 断言 create body」手法：
- 带会议上下文 → body 含 `speakerMode:"session"` 与 `meetingId`，且随后调用绑定路由；
- 不带 → body 与今天逐字一致（键集合相等，无新增键）；
- 未加入 → 绑定路由 409 `not_joined`，且房间零新增行。
**替代方案**：只测服务端（现状）—— 正是本案的失效模式，否决。

### D7 文案与五语种
新增键控制在 4 个（入口、进行中、已绑定、绑定失败），五语种齐全非空，`check-locales.js` EXIT=0。

## Risks / Trade-offs

- [客户端补丁要出片才生效，而平台一天滚多次] → 接线与出片同批；验收判据是进镜像/进 bundle 的 grep 加行为，不是仓里改了就宣称可用。
- [用户从散装入口录会议、仍得待确认] → 属设计内行为（规格明说散装路径不变）；文案在会议入口上把「这一路」说清楚，降低走错入口的概率。
- [绑定失败但录音继续 → 一段无归属音频] → 明确的选择：宁可不派发也不错派；结束时再次尝试绑定，仍失败则提示手动送入房间（落待确认）。
- [三端三份实现漂移] → 共用同一组接口形状与文案键；miniapp/app 的 `zhiyu-api` 函数逐字对称，测试断言字段名而非 UI。

## Migration Plan

1. 客户端改动与单测先在本地分支验（`tsc --noEmit` + biome + 契约测试）。
2. 与 platform 出片同批：四份清单同片 + 能力标记 grep（`zhiyu-meeting-panel`、`capture-ingest`）不变红。
3. 回滚 = 平台镜像回上一片；客户端改动本身不改变服务端契约，旧客户端在新服务端上行为不变（散装路径兼容）。
