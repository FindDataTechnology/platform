# meeting-presence（会议听觉在场）— 能力契约 v1.0.0

会议里「听见人说话」这件事在三个地方要做，但规则只应该有一份：

| 通道 | 取帧方式 | 谁在跑 |
|---|---|---|
| 智语参会（Jitsi 网页） | 浏览器里挂 `RTCPeerConnection`，截远端音轨 | `meet.mjs` |
| LiveKit 房间 | agent 订阅每条真人轨道，回调 PCM | `meeting-agent-worker` |
| 腾讯会议等桌面端 | 采集回环（待接，见 `channels.json`） | 待定 |

三者共用本能力：**分段规则、WAV 封装、转写调用只有一份实现**。通道只提供帧。

## 契约

### 分段（`segmenter.mjs`）

```
createSegmenter({ vad, sampleRate = 16000, encode, minDurationMs = 300 })
  .push(Int16Array) → { wav, reason, durationMs, index } | null
  .flush()          → 同上（会议结束/有人退出时收口残留缓冲）
  .stats()          → { frames, segments, spokenMs, bufferedMs }
```

- 帧格式固定 16 kHz / 单声道 / Int16。原始采样率不是 16k 的（WebAudio 常见 48k、LiveKit 常见 48k）
  用 `listen.mjs` 的 `downsampleTo` + `toInt16` 先降，`segmenter` 只认 16k。
- 切段条件来自 `vad.mjs` 的能量门限 VAD，**默认值与 `meeting-agent-worker/src/vad-energy.mjs` 逐字段相同**
  （`silenceMs:700 / minSpeechMs:300 / maxSegmentMs:15000 / frameMs:20 / rmsThreshold:500`）。
  改一处必须同步另一处，否则同一个人在同一段话上会被两条通道切成不同长度，
  转写结果与计费分钟数就对不上。`tests/test-meeting-presence.mjs` 里有一条同源断言守着默认值。
- 纯静音段（`hadSpeech=false`）与短于 `minDurationMs` 的段直接丢：低于一个字的时长送去上游
  只会白花一次调用，还可能触发限流。

### 封装（`wav.mjs`）

`encodeWav(frames)` 产出**完整、可 seek** 的 44 字节 RIFF/WAVE PCM 头 + 数据，头部长度字段写实际值。

`readWavHeader(buf)` 按 RIFF chunk 逐块走，不假设 44 字节定长：ffmpeg 等工具会在 `fmt ` 与 `data` 之间插 `LIST/INFO` 等块，固定 offset 读会把块头长度当成 `dataLen`；`dataLen` 按文件实际字节截断，`size=0/0xFFFFFFFF`（流式写出）按剩余字节算。

这一条是硬要求，不是偏好：平台 voice 路由背后的音频通道只接受完整可 seek 的文件，
**webm / ogg / 分片 mp4 会被 400 拒绝，而每来一个这种请求会让共享音频账号退出轮转约一分钟**
（实测见 `server/voice-containers.js`）。会议里每 2 秒一段话，用错容器等于把整条语音通道打挂，
所以本能力只吐 WAV，且 `stt-client.mjs` 在发请求前再用文件头复核一遍，认识是被拒形状就地返回
`unsupported_container`，不发给上游。

### 转写（`stt-client.mjs`）

复用平台既有 voice 路由，不另起一条上游：

```
平台路由：POST {base}/api/voice/transcriptions        （multipart file + machine 头）
OpenAI 兼容：POST {base}/v1/audio/transcriptions       （multipart file + Bearer）
```

走哪条由 `base` 里是否含 `/api/voice` 决定，不靠猜。凭据三选：`MEETING_STT_TOKEN`（Bearer）、
`MEETING_GATEWAY_SECRET` + `MEETING_ACTOR_EMAIL`（平台 machine 门）。

未配置端点时 `sttStatus() = { enabled:false, mode:'chat-only' }`，`transcribe()` 返回
`{ ok:false, reason:'not_configured' }`。**绝不假装听懂**：拿不到文字就不进问答队列。

### 同一答案冷却（`answer-guard.mjs`）

`createAnswerGuard({ cooldownMs = 90_000 }) → { allow(answer), stats() }`：同一个 answer id 在冷却期内只答一次；
没有 id 的 fallback 永远放行。真会议实测（2026-12-31）：一句 1.7 秒的语音被 VAD 切成 4 段（重复播放时更明显），
没有这道闸时 24 秒的回答被连讲 4 遍（约 100 秒）、聊天也被刷屏。`meet.mjs` 的 `drain()` 在 `answer()` 之后先过 `allow()`。

### 通道壳（`listen.mjs`）

- `createBrowserListener({ page, segmenter, onSegment })`：注入 `PAGE_TAP`，按 `pollMs` 从页面抽帧。
  截的是**远端**音轨（本机麦克风只有自己的声音，会议里说话的人在远端）。
- `createPushListener({ segmenter, onSegment })`：`write(float32, sampleRate)` 直接交帧，
  给 LiveKit 轨道回调和音频文件回放用。

## 消费方

- `meet.mjs`（Jitsi 网页通道）：转写文本与会议聊天文字进**同一个** `answer()` 队列，不区别对待。
- `meeting-agent-worker`（LiveKit 平台侧）：同一套 VAD 契约，产出 WAV 后走平台 `/utterance`。

## 不做什么

- 不做问答（`intro-corpus`）、不做语音合成与播放（`voice-tts` + 频道 adapter）、不做会议成员与共享管理。
- 不做说话人分离、不保存原始音频到磁盘（受访客隐私与磁盘空间限制）。
