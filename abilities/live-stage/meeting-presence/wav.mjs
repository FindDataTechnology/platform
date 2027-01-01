// WAV 封装：把 VAD 切出的 Int16 帧拼成一个**完整、可 seek** 的 PCM 文件。
//
// 为什么必须完整：平台 voice 路由背后的音频通道只接受完整可 seek 的文件，
// 拒绝分批写入的流式容器（webm/ogg/分片 mp4），每来一个这种 400 会让共享音频账号
// 退出轮转约一分钟（见 server/voice-containers.js 的实测表）。会议里每 2 秒一段话，
// 用错容器等于把整条语音通道打挂，所以这里只吐 WAV/PCM。

export const SAMPLE_RATE = 16000;
export const CHANNELS = 1;
export const BITS = 16;

/** 一段音频的字节数（不含 44 字节头），用于预估分钟数/体积。 */
export function pcmBytes(frames) {
  let n = 0;
  for (const f of frames) n += f.length * 2;
  return n;
}

/**
 * frames: Int16Array[]（VAD 产出的 segment）→ Buffer(RIFF/WAVE PCM)
 * 头部字段按实际数据长度写死，不是占位符：播放器与转写通道都靠它判断时长。
 */
export function encodeWav(frames, { sampleRate = SAMPLE_RATE, channels = CHANNELS } = {}) {
  const dataLen = pcmBytes(frames);
  const buf = Buffer.alloc(44 + dataLen);
  const byteRate = sampleRate * channels * (BITS / 8);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);                 // fmt 块长度
  buf.writeUInt16LE(1, 20);                  // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(channels * (BITS / 8), 32); // block align
  buf.writeUInt16LE(BITS, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataLen, 40);
  let off = 44;
  for (const f of frames) { for (let i = 0; i < f.length; i++) { buf.writeInt16LE(f[i], off); off += 2; } }
  return buf;
}

/**
 * 解析 WAV 头：按 RIFF chunk 逐块走，不假设 44 字节定长。
 * ffmpeg / 录音软件常把 LIST/INFO、fact 等块插在 fmt 与 data 之间；固定读 offset 40
 * 会把块头长度当成 data 长度（实测 ffmpeg 输出被读成 26 而不是真实 PCM 字节数）。
 * dataLen 按文件里真的有多少字节截断；流式写出的 size=0 / 0xFFFFFFFF 也按剩余字节算。
 */
export function readWavHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let fmt = null;
  let dataLen = null;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt " && body + 16 <= buf.length) {
      fmt = { channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === "data") {
      dataLen = size === 0 || size === 0xffffffff ? buf.length - body : Math.min(size, buf.length - body);
    }
    if (fmt && dataLen !== null) break;
    off = body + size + (size % 2); // chunk 按偶数字节对齐
  }
  if (!fmt || dataLen === null) return null;
  return { sampleRate: fmt.sampleRate, channels: fmt.channels, bits: fmt.bits, dataLen };
}

/** 秒数（用于分钟数计费与「这段太长」判断）。 */
export function durationSeconds(frames, sampleRate = SAMPLE_RATE) {
  return pcmBytes(frames) / 2 / sampleRate;
}
