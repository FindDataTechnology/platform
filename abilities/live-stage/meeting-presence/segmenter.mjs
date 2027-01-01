// 帧 → 可转写片段：所有「听」通道共用的唯一分段实现。
//
// 通道只负责把音频变成 16 kHz 单声道 Int16 帧（浏览器截 WebRTC 音轨、LiveKit 订阅轨道、
// 未来腾讯会议的采集回环），分段规则本身不跟着通道变——否则同一句话在不同会议室会被切成
// 不同长度，转写结果和计费分钟数就对不上。
import { createEnergyVad } from "./vad.mjs";
import { encodeWav } from "./wav.mjs";

/**
 * createSegmenter({ vad, sampleRate, encode, minDurationMs })
 *   .push(frame: Int16Array) → { wav, reason, durationMs, index } | null
 *   .flush()                 → 同上（会议结束/有人退出时把残留缓冲收口）
 *   .stats()                 → { frames, segments, spokenMs, bufferedMs }
 *
 * 纯静音段与过短段（默认 < 300ms，低于一个字的时长）直接丢弃：上游拒收会连带让共享音频账号
 * 退轮转，代价由所有租户承担，所以宁可不发。
 */
export function createSegmenter({ vad: vadOpts = {}, sampleRate = 16000, encode = encodeWav, minDurationMs = 300 } = {}) {
  const vad = createEnergyVad(vadOpts);
  let frames = 0;
  let segments = 0;
  let spokenSamples = 0;

  function emit(cut) {
    if (!cut || !cut.hadSpeech) return null;
    const samples = cut.segment.reduce((n, f) => n + f.length, 0);
    const durationMs = Math.round((samples / sampleRate) * 1000);
    if (durationMs < minDurationMs) return null;
    segments++;
    spokenSamples += samples;
    return { wav: encode(cut.segment, { sampleRate }), reason: cut.reason, durationMs, index: segments };
  }

  return {
    push(frame) {
      frames++;
      return emit(vad.push(frame, sampleRate));
    },
    flush() {
      // 补静音逼 VAD 收口。帧长与 silenceMs 对齐即可，多补一帧保证跨过门限。
      const frameMs = vadOpts.frameMs || 20;
      const need = Math.ceil(((vadOpts.silenceMs || 700) + frameMs) / frameMs);
      const silence = new Int16Array(Math.round((sampleRate * frameMs) / 1000));
      for (let i = 0; i < need; i++) {
        const cut = vad.push(silence, sampleRate);
        if (cut) return emit(cut);
      }
      return null;
    },
    stats() {
      return {
        frames,
        segments,
        spokenMs: Math.round((spokenSamples / sampleRate) * 1000),
        bufferedMs: Math.round(vad.bufferedMs),
      };
    },
  };
}
