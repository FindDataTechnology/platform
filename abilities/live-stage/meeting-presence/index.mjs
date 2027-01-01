// meeting-presence ability facade v1.0.0
//
// 会议里的「听觉在场」：把远端人的声音变成转写文本，再交给 intro-corpus 的同一队列。
// 三段各有唯一实现，本门面只做统一出口：
//   分段 segmenter.mjs（帧 → 片段，规则唯一）
//   封装 wav.mjs（片段 → 可 seek 的 WAV）
//   转写 stt-client.mjs（WAV → 文本，复用平台 voice 路由）
//   通道壳 listen.mjs（浏览器截 WebRTC / LiveKit 推流）
export { createSegmenter } from "./segmenter.mjs";
export { createEnergyVad } from "./vad.mjs";
export { encodeWav, readWavHeader, durationSeconds, pcmBytes, SAMPLE_RATE, CHANNELS, BITS } from "./wav.mjs";
export {
  transcribe,
  sttStatus,
  resolveEndpoint,
  sniffContainer,
  REJECTED_CONTAINERS,
  ACCEPTED_LABEL,
} from "./stt-client.mjs";
export {
  PAGE_TAP,
  toInt16,
  downsampleTo,
  createBrowserListener,
  createPushListener,
} from "./listen.mjs";
export { createAnswerGuard } from "./answer-guard.mjs";

import { createSegmenter } from "./segmenter.mjs";
import { transcribe } from "./stt-client.mjs";

/** 会议一段语音的完整流水线：帧 → 片段 → WAV → 转写 → 交给消费方。 */
export function createPresence({ vad, sampleRate = 16000, stt = {}, onText, onDrop, log = () => {} } = {}) {
  let pending = 0;
  let transcribed = 0;
  let dropped = 0;
  let _index = 0;

  const segmenter = createSegmenter({ vad, sampleRate });

  async function handle(seg) {
    pending++;
    try {
      const r = await transcribe(seg.wav, stt);
      if (!r.ok) {
        dropped++;
        log("stt drop", r.reason, seg.durationMs + "ms");
        if (onDrop) await onDrop(seg, r);
        return;
      }
      transcribed++;
      if (onText) await onText(r.text, { index: seg.index, durationMs: seg.durationMs, reason: seg.reason });
    } catch (e) {
      dropped++;
      log("stt err", e?.message || e);
      if (onDrop) await onDrop(seg, { ok: false, reason: String(e?.message || e) });
    } finally {
      pending--;
    }
  }

  return {
    segmenter,
    push(frame) {
      _index++;
      const seg = segmenter.push(frame);
      if (seg) Promise.resolve(handle(seg)).catch((e) => log("handle err", e?.message || e));
      return seg;
    },
    flush() {
      const seg = segmenter.flush();
      if (seg) Promise.resolve(handle(seg)).catch((e) => log("handle err", e?.message || e));
      return seg;
    },
    stats() { return { ...segmenter.stats(), transcribed, dropped, pending }; },
  };
}
