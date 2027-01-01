// 「听」的通道壳：把不同来源的音频变成 16 kHz 单声道 Int16 帧，交给 segmenter 切段。
//
// 三条来源共用这一个壳（分段规则只在 segmenter.mjs 里有一份）：
//   • browser —— 参会网页里截获 WebRTC 远端音轨（Jitsi / 腾讯会议网页版）
//   • 推流    —— meeting-agent-worker 订阅每条真人轨道后回调 PCM、或已录音频回放
//
// 采样率统一 16 kHz：与 whisper 类模型输入一致，也让「一段话多少秒」和计费分钟数能对上。

/** 浏览器侧注入脚本：挂 RTCPeerConnection，把远端音频轨降采样进环形缓冲。 */
export const PAGE_TAP = `(() => {
  if (window.__hear) return;
  const TARGET = 16000;
  const hear = { frames: [], dropped: 0, sources: 0, ctx: null };
  window.__hear = hear;

  function downsample(buf, from, to) {
    if (from === to) return Float32Array.from(buf);
    const ratio = from / to;
    const out = new Float32Array(Math.floor(buf.length / ratio));
    for (let i = 0; i < out.length; i++) {
      const start = Math.floor(i * ratio), end = Math.min(Math.floor((i + 1) * ratio), buf.length);
      let s = 0;
      for (let j = start; j < end; j++) s += buf[j];
      out[i] = s / Math.max(1, end - start);
    }
    return out;
  }

  function attach(stream) {
    if (!stream || !stream.getAudioTracks().length) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!hear.ctx) hear.ctx = new AC();
    const ctx = hear.ctx;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    try {
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (e) => {
        const ch = e.inputBuffer.getChannelData(0);
        const f32 = downsample(ch, ctx.sampleRate, TARGET);
        // 只留最近 200 帧（约 8 秒）：页面卡住时不会无限吃内存
        hear.frames.push(Array.from(f32, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)))));
        if (hear.frames.length > 200) { hear.frames.shift(); hear.dropped++; }
      };
      src.connect(proc);
      proc.connect(ctx.destination);
      hear.sources++;
    } catch (e) { /* 音轨已结束/不可用：跳过，不影响会议本身 */ }
  }

  const Orig = window.RTCPeerConnection;
  window.RTCPeerConnection = function (...a) {
    const pc = new Orig(...a);
    pc.addEventListener("track", (ev) => {
      if (ev.track && ev.track.kind === "audio") {
        attach((ev.streams && ev.streams[0]) || new MediaStream([ev.track]));
      }
    });
    return pc;
  };
  window.RTCPeerConnection.prototype = Orig.prototype;

  window.__hearDrain = () => { const f = hear.frames; hear.frames = []; return f; };
  window.__hearStats = () => ({ sources: hear.sources, dropped: hear.dropped, state: hear.ctx && hear.ctx.state });
})();`;

/** Float32 [-1,1] → Int16。 */
export function toInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const v = f32[i];
    out[i] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767);
  }
  return out;
}

/** 盒式平均降采样（无外部依赖；语音够用，不做抗混叠滤波）。 */
export function downsampleTo(f32, from, to = 16000) {
  if (from === to) return f32;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(f32.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.floor((i + 1) * ratio), f32.length);
    let s = 0;
    for (let j = start; j < end; j++) s += f32[j];
    out[i] = s / Math.max(1, end - start);
  }
  return out;
}

/**
 * 浏览器通道：注入 PAGE_TAP，按 pollMs 抽帧，喂给 segmenter。
 *   const hear = createBrowserListener({ page, segmenter, onSegment });
 *   await hear.attach(); hear.start();
 */
export function createBrowserListener({ page, segmenter, onSegment, pollMs = 250, log = () => {} }) {
  let timer = null;
  let drained = 0;
  let errors = 0;

  return {
    async attach() {
      // addInitScript 已在页面启动前注入；这里补一次，覆盖「先建连接、后注入」的重连场景
      await page.evaluate(PAGE_TAP);
    },
    start() {
      if (timer) return;
      timer = setInterval(async () => {
        let batch;
        try {
          batch = await page.evaluate(() => (window.__hearDrain ? window.__hearDrain() : []));
        } catch (_e) {
          errors++;
          return;
        }
        for (const arr of batch) {
          drained++;
          let seg;
          try {
            seg = segmenter.push(Int16Array.from(arr));
          } catch (e) {
            log("segment err", e?.message || e);
            continue;
          }
          if (!seg) continue;
          Promise.resolve(onSegment(seg)).catch((e) => log("onSegment err", e?.message || e));
        }
      }, pollMs);
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      const last = segmenter.flush();
      if (last) Promise.resolve(onSegment(last)).catch((e) => log("flush err", e?.message || e));
    },
    stats() {
      return { drained, errors, ...segmenter.stats() };
    },
  };
}

/**
 * 推流式来源（LiveKit 轨道回调 / 文件回放）：直接交帧。
 *   const feed = createPushListener({ segmenter, onSegment });
 *   feed.write(float32, 48000);   // 任意采样率，内部降到 16k
 */
export function createPushListener({ segmenter, onSegment, sampleRate = 48000, log = () => {} }) {
  return {
    write(f32, from = sampleRate) {
      const seg = segmenter.push(toInt16(downsampleTo(f32, from, 16000)));
      if (seg) Promise.resolve(onSegment(seg)).catch((e) => log("onSegment err", e?.message || e));
      return seg;
    },
    flush() {
      const seg = segmenter.flush();
      if (seg) Promise.resolve(onSegment(seg)).catch((e) => log("flush err", e?.message || e));
      return seg;
    },
    stats() { return segmenter.stats(); },
  };
}
