// meeting-stt — 兼容壳（deprecated）v2.0.0
//
// 转写/分段的唯一实现在 meeting-presence（vad → segmenter → wav → stt-client）。
// 这里不再有自己的 HTTP 调用：旧的 `meeting-stt` 导入路径只做转发，避免同一件事有两份实现。
export { transcribe, sttStatus as status } from "../meeting-presence/index.mjs";
