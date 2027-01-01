# meeting-stt（会议语音转写入口 · 兼容壳）— v2.0.0（deprecated → meeting-presence）

本目录不再是独立能力：转写/分段的唯一实现在 `meeting-presence/`（`vad.mjs` → `segmenter.mjs` → `wav.mjs` → `stt-client.mjs`）。

- `transcribe(audio, opts)` / `status(opts)` 只做转发：`export { transcribe, sttStatus as status } from "../meeting-presence/index.mjs"`。
- 新代码请直接 `import ... from "meeting-presence"`；旧导入路径保留只为不打断历史调用方。
- `MEETING_STT_URL` 未设置时 `status() = { enabled:false, mode:'chat-only', reason:'not_configured' }`；绝不把猜测当听懂。
