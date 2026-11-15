## 1. 判据先行（先把「车道收什么」变成可复跑的测量）

- [x] 1.1 新增 `scripts/probe-transcription-containers.mjs`：给定音频文件与端点/凭据，逐个容器（wav / mp3 / 成品 m4a / `empty_moov` 分片 mp4 / webm / ogg）×（带 model / 不带 model）打表，输出 `容器 → HTTP 状态 + 转写文本`；带 `--self-test` 用本地夹具断言「分片 mp4 与 webm 必须判为不收、wav 与 mp3 必须判为收」，不依赖网络。验证=`node scripts/probe-transcription-containers.mjs --self-test` EXIT=0；对它连上真端点跑一次，表与 2026-11-15 的实测一致（收：wav/mp3/成品 m4a；不收：webm/ogg/分片 mp4）。
  - **实做**：`--self-test` 9 例全绿（含「三个必须拒收的容器缺一即失败」「任何判为收的容器不得落进拒收集合」两向断言）。**真端点实跑**（生产 pod 内，`VOICE_API_KEY` 未设 ⇒ 走 `LLM_API_KEY`）：`wav 200 811ms`、`mp3 200 289ms`、`m4a 200 167ms`（三者文本都是「这是会议测试，请记录这一路。」）、`frag.mp4 400`、`webm 400`、`ogg 400`（均 `invalid_request_error … rejected the request content (status 400)`）——与 2026-11-15 的 curl 手测逐项一致，且这次是脚本产出的表。
  - **夹具不是想当然**：除自证外，还拿**真产物**（ffmpeg 生成的 wav/mp3/m4a 成品/frag.mp4/webm/ogg）过了一遍嗅探器，`wav→wav / m4a→mp4 / frag.mp4→mp4-fragmented / mp3→mp3 / webm→webm / ogg→ogg`，与车道判定逐项对齐。
  - **脚本自己的一个坑**：400 之后默认等 70s 再打下一个（`--no-wait` 可关）。因为一次坏内容会把账号摘出轮换约一分钟，不等就会把「上一行的后果（503）」读成「这一行的结论」。
- [x] 1.2 把守卫名单与探针结论绑在一起：`server/routes/voice.js` 的拒收集合由一个具名常量导出（例如 `REJECTED_AUDIO_CONTAINERS`），并在单测里断言「探针自证表里的拒收项 ⊆ 守卫集合」——两侧任一处漂移都会红。验证=`node --test scripts/test-voice-container-gate.mjs` 全绿；故意把 `webm` 从守卫集合里删掉，该例变红。

## 2. WAV 编码（客户端产物）

- [ ] 2.1 新增 `web/src/lib/wav-encoder.ts`：接受 Float32 PCM 分片 + 采样率 + 声道数，产出**完整** WAV（44 字节头 + 16-bit LE 数据），提供「按目标采样率重采样」「单声道下混」「多分片拼一个文件」三个纯函数。验证=`node --test scripts/test-wav-encoder.mjs` 全绿，含三条边界：空输入产出 44 字节合法头、单样本、8 kHz/16 kHz/48 kHz 重采样后时长误差 <1 个样本块；用 `afinfo`（macOS）或 `ffprobe` 打开产物确认 `pcm_s16le` 且时长相符。

## 3. web 两处录音改走 WAV

- [ ] 3.1 `web/src/lib/voice-adapter.ts`（composer）改为「Web Audio 采集 PCM → 停止时编码为 WAV」，`RecordedTake` 的 `mimeType` 为 `audio/wav`、文件名 `recording.wav`；`MediaRecorder` 保留为**最后回落**（既无 `AudioWorklet` 也无 `ScriptProcessorNode` 时），回落路径的行为与今天逐字一致。验证=`node --test scripts/test-voice-web-adapter.mjs` 全绿，并新增一例断言「正常路径产出的 take 是 wav」；回调路径（无 Web Audio）仍产 `recording.webm`。
- [ ] 3.2 `web/src/components/voice/CaptureSession.tsx` 的切片改同样路径：每片 30 s 编码成一个完整 WAV 上传，`sliceFileName` 产出 `capture-slice.wav`；服务端 `mime` 记录为 `audio/wav`。验证=`npx biome check`、`tsc --noEmit` 无新增错；`node --test scripts/test-meeting-capture-client-contract.mjs` 全绿，且新增断言「会议上下文与散装路径都产出 `.wav` 切片名」。
- [ ] 3.3 反向守卫：web 两处都不得再把 `audio/webm;codecs=opus` 作为**首选**。验证=契约测试里加一条「首选容器不是 webm」的断言；把 `pickRecordingFormat` 的候选顺序改回旧值，该例必须变红。

## 4. 服务端容器守卫

- [x] 4.1 `server/routes/voice.js` 在 `transcribeBuffer` 转发前嗅探前 4–16 字节：`1A45DFA3`（EBML/webm）、`OggS`（ogg）、`ftyp` 且随后出现 `empty_moov`/`moof`（分片 mp4）⇒ 直接返回 `{ ok:false, status:415, body:{ error, code:"unsupported_audio_container", accepted:[...] } }`，**不发上游**。验证=`node --test scripts/test-voice-container-gate.mjs` 六例全绿（webm/ogg/分片 mp4 ⇒ 415、wav/mp3/成品 m4a ⇒ 透传、未知容器 ⇒ 透传），且断言 415 分支**没有**任何 `fetch` 调用（用 stub 计数）。
- [x] 4.2 采集切片路径同样受保护：`POST /api/voice/captures/:id/chunks` 收到被拒收容器时，切片落库为 `failed` + `errorCode:"unsupported_audio_container"`（而不是 `upstream_error`），并且**不**消耗 `attempts`。验证=`node --test scripts/test-meeting-capture-ingest.mjs` 全绿，新增一例「webm 切片 ⇒ failed/unsupported_audio_container，且上游未被调用」。
  - **实做与一处订正**：任务书点名的 `scripts/test-meeting-capture-ingest.mjs` 是 **gateway 的 zhiyu ingest**（别人写库、我们收），切片上传路由的套件是 `scripts/test-voice-capture-chunks.mjs`（它自带假车道与 `putChunk`）——新例加在后者，前者照常全绿（未改）。新例断言五件：415、`code=unsupported_audio_container`、`retryable=false`、`chunk.status=failed` 且 `errorCode` 就是这个码、`attempts===0`（闸放在 `beginChunk` **之前**，所以重试次数根本不会被消耗），以及 `fake.seen` 计数不变（上游一次都没打）。该套件 18 → **19 tests / 19 pass / 0 fail**。

## 5. 文案与错误面

- [ ] 5.1 415 的用户可见文案落五个 locale（`voiceCapture.*` 与 composer 的错误态），说清「浏览器录的格式不被接受，请改用 WAV/MP3/M4A 或升级浏览器」，不得泄露上游实现细节。验证=`node scripts/check-locales.js` EXIT=0；五语种该键齐全非空、en/es/fr 无中文残留。

## 6. 端到端与生产验收

- [ ] 6.1 本机 e2e：`e2e/voice.spec.js` 加一例「录音 → 415 守卫不触发 → 转写成功」（上游用 stub），并保留一例「上传 webm 文件 → 415」。验证=`node node_modules/@playwright/test/cli.js test e2e/voice.spec.js` 全绿。
- [ ] 6.2 手机端只验证不改：用探针脚本对真端点各跑一次 miniapp 的 mp3 与 app 的 m4a 样本，确认都在接受集合里。验证=探针表里这两行 `收`；若不收，另开变更（不在本变更内改这两端）。
- [ ] 6.3 出片与生产抽验：四份清单同片 + 同片闸 EXIT=0 + pod 内 grep 到 WAV 编码器标记；然后在生产真账号上重跑 `e2e/live-meeting-capture-entry.spec.js`，`test.skip` 分支应当**不再进入**，房间消息归属断言跑完。验证=闸绿 + live 用例 1 passed 且日志有 `LIVE_ENTRY_OK`。
- [ ] 6.4 把 6.3 的读数与「车道接受集合」实测表写回 `meeting-capture-client-wiring` 的 6.3 记账（订正此前关于 `asrModel` 的错误结论），并勾掉那条任务。验证=该 tasks.md 里 6.3 为 `[x]` 且正文含订正后的根因。
