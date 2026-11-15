## Why

生产上**任何**来自浏览器的语音都转写失败，而病因不是配置也不是凭据：词元语音车道的引擎（`openainext`）只收「完整可解析的音频文件」，浏览器 `MediaRecorder` 产的 `webm/opus`（以及 `ogg/opus`、分片 `mp4`）被它一律 400 `invalid_request_error`。2026-11-15 用生产真音频（浏览器实录的一路 76,610 B webm）逐容器实测：`wav` 200、`mp3` 200、成品 `m4a/aac` 200、`webm` 400、`ogg` 400、`empty_moov` 分片 `mp4` 400；给 `model` 指定引擎名也不改变判定。

后果有两条，第二条比第一条更严重：① web 两处录音（composer 语音输入、会议采集）都送 webm ⇒ 100% 转写失败，会议消息因此没有文本可送进房间；② **一次坏内容的 400 会把该音频账号摘出轮换 45–60 秒**（随后连正常 wav 也返回 503 `lane_upstream_unavailable` / 502 `status 0`，实测 15s/30s/45s 三次均失败、60s 才恢复）——即一个用户的一次坏上传会打断所有人的转写一分钟。

为什么现在做：会议采集三端接线已上产（`sha-0ddcecf`，线上现为 `sha-c8af0e8` 亦带本能力），真机验收与「消息归属」这一步全卡在这条车道上；同时这是一条没有告警的静默故障（转写失败在 UI 上只是空文本）。

## What Changes

- **web 录音改产 WAV/PCM**：`web/src/lib/voice-adapter.ts`（composer 语音输入）与 `web/src/components/voice/CaptureSession.tsx`（会议采集）的容器优先级改为「用 Web Audio 采 PCM → 16 kHz 单声道 16-bit → 每次 stop 写一个**完整 WAV**」。这是唯一「浏览器能产、车道必收」的组合：`audio/mp4` 在 Chrome 上确实可录（`isTypeSupported` 为真），但 `MediaRecorder` 产的是 `empty_moov` 分片 mp4，实测同样 400；先选 mp4 只是把 webm 换成另一种被拒容器。
- **服务端容器守卫**：`server/routes/voice.js` 在转发前嗅探容器（`RIFF…WAVE` / `ID3`·`0xFFFx` / 非分片 `ftyp`），对**车道已知拒收**的（`1A45DFA3` EBML/webm、`OggS`、`empty_moov` 分片 mp4）直接回 `415 unsupported_audio_container`（带「请改用 WAV/MP3/M4A」的可操作文案）且**不发上游**。目的是把「坏文件」的代价从「全车道掉 1 分钟」降为「这一个请求被拒」，同理 composer 与采集两条路都受保护。
- **判据入库**：新增 `scripts/probe-transcription-containers.mjs`——用给定音频对真端点逐容器打表（wav/mp3/m4a/成品与分片 mp4/webm/ogg × 有/无 model），输出「收/不收」并据以断言守卫名单；离线可跑，不需要浏览器。
- **记账订正**：此前把病因记成「`VOICE_DEFAULTS.asrModel: ""` ⇒ 请求不带 `model` ⇒ 必 400」。**这是错的**：规格本来就规定空 model 时省略该字段，实测空 model 的 wav 返回 200 且转写正确（`这是会议测试，请记录这一路。`）。病因是容器，不是 model。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `voice-lane`：转写转发要求新增「只转发车道可接受的完整容器；已知拒收的容器在平台侧 415 拒收、不发上游、不消耗账号轮换」；composer 录音要求新增「录音产物必须是车道接受的容器（WAV/PCM），不得以 `MediaRecorder` 的流式容器作为默认产物」。

## Impact

- **代码**：`web/src/lib/voice-adapter.ts`、`web/src/components/voice/CaptureSession.tsx`（新增 WAV 编码器，建议独立文件 `web/src/lib/wav-encoder.ts` 便于 node 侧单测）、`server/routes/voice.js`（容器嗅探 + 415）、`scripts/`（新探针）。
- **契约/测试**：`scripts/test-voice-web-adapter.mjs`（产物容器断言）、`e2e/voice.spec.js`、`e2e/live-meeting-capture-entry.spec.js`（末尾两步从 `test.skip` 转正）、`scripts/test-meeting-capture-*` 的 mime 断言。
- **不受影响**：miniapp（`wx` 录音默认 `mp3`）与 app（expo `LOW_QUALITY` → `m4a`）本来就在接受范围内——本变更不动它们，但要在任务里各跑一次真端点确认，而不是推断。
- **体积**：WAV 16 kHz 单声道 16-bit ≈ 32 KB/s（对比 opus ≈ 5 KB/s）。composer 单次上限 25 MB ≈ 13 分钟；采集切片 30 s ≈ 960 KB，远低于 8 MB 切片上限。
- **上游**：真正的长期修法在词元车道（OpenAI 兼容端点本应接受 webm/ogg/分片 mp4），以及「内容类 400 不应摘账号」——两者都不在本仓，本变更只做「让平台产出的音频必被接受 + 坏文件不打崩车道」，并把实测证据留给车道归属方。
