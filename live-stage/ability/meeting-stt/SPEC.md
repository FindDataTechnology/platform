# meeting-stt（会议语音转写入口）— 能力契约 v1.0.0

- `MEETING_STT_URL` 未设置时 `status() = { enabled:false, mode:'chat-only' }`，`meet.mjs` 在 `out/meeting-state.json` 写 `stt:'chat-only'`。
- 设置后以 JSON `{ audio, format:'wav' }` POST 到端点，返回 `{ text }` 进入与会议聊天同一 `answer()` 队列。
- 端点超时/非 2xx/空转写一律返回 `{ ok:false, fallback:'chat-only' }`，并记录原因；绝不把猜测当听懂。
