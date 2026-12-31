// 能量门限 VAD：按静音边界切，而不是固定时长。零依赖。
//
// 与 meeting-agent-worker/src/vad-energy.mjs **同一套契约与默认值**：两边必须切出同样的段，
// 否则「同一段话」在 LiveKit 通道和浏览器通道会被切成不同长度，转写结果与计费分钟数对不上。
// 改动这里就要同步改那边（tests/vad-parity.test.mjs 守着默认值不被悄悄改掉）。
export function createEnergyVad({ silenceMs = 700, minSpeechMs = 300, maxSegmentMs = 15000, frameMs = 20, rmsThreshold = 500 } = {}) {
  let buf = [];
  let speechMs = 0, silenceMsAcc = 0, totalMs = 0;
  let lastLoud = false;
  const rms = (i16) => { let s = 0; for (let i = 0; i < i16.length; i++) s += i16[i] * i16[i]; return Math.sqrt(s / i16.length); };
  return {
    /** push(frame: Int16Array, sampleRate) → { segment, reason, hadSpeech, speech } | null */
    push(frame, sampleRate) {
      const ms = (frame.length / sampleRate) * 1000;
      const loud = rms(frame) >= rmsThreshold;
      lastLoud = loud;
      buf.push(frame); totalMs += ms;
      if (loud) { speechMs += ms; silenceMsAcc = 0; }
      else { silenceMsAcc += ms; }
      // 两种结束条件：说过话之后静够了（真段落），或者一直没说话且静够了（纯噪声，调用方丢弃。
      // 但缓冲区必须切走，否则会议里没人说话时它会无限增长）。
      const spokeThenPaused = speechMs >= minSpeechMs && silenceMsAcc >= silenceMs;
      const allSilence = speechMs === 0 && silenceMsAcc >= silenceMs;
      const capped = totalMs >= maxSegmentMs;
      if (spokeThenPaused || allSilence || capped) {
        const seg = buf; const hadSpeech = speechMs >= minSpeechMs;
        buf = []; speechMs = 0; silenceMsAcc = 0; totalMs = 0;
        return { segment: seg, reason: capped ? "max" : "silence", hadSpeech, speech: loud };
      }
      return null;
    },
    /** 最后一帧是否是说话声（打断判断要用这个，而不是「刚结束一段」）。 */
    get speech() { return lastLoud; },
    get bufferedMs() { return totalMs; },
  };
}
