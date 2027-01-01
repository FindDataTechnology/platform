// 语音合成封装：带完整性校验、退避重试和「切句兜底」
// 背景：msedge-tts 偶发「Stream closed before the synthesis completed」，音频会被截断，
// 听起来就是话没说完。这里用「字数 / 音频秒数」判断是否被截，不合理就重试；
// 整句反复失败时切成句子分别合成再拼回去，保证不哑火、不半句话。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const BYTES_PER_SEC = 6000;        // 24kHz 48kbps mono mp3 ≈ 6KB/s

// msedge-tts 是「真去合成」才需要的可选依赖：Windows 舞台机装了，CI/开发机未必。
// 延迟到 synthOne 里加载，这样校验 cacheKey/plausible 与门面形状不需要语音包在场。
let ttsMod = null;
async function loadTts() {
  if (!ttsMod) ttsMod = await import("msedge-tts");
  return ttsMod;
}

export function plausible(text, size) {
  const sec = size / BYTES_PER_SEC;
  const cps = String(text).length / Math.max(0.6, sec);
  return cps > 2.4 && cps < 8.0;
}

export function cacheKey(text, voice) {
  return crypto.createHash("md5").update(voice + "|" + text).digest("hex") + ".mp3";
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function synthOne(text, voice, dir, tries = 3) {
  let mod;
  try {
    mod = await loadTts();
  } catch (e) {
    throw new Error("msedge-tts 未安装，无法合成语音（舞台机需要 npm i msedge-tts）：" + String(e.message || e));
  }
  for (let i = 1; i <= tries; i++) {
    try {
      const tts = new mod.MsEdgeTTS();
      await tts.setMetadata(voice, mod.OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, { voiceLocale: String(voice).split("-").slice(0, 2).join("-") || "zh-CN" });
      const { audioFilePath } = await tts.toFile(dir, text);
      const size = fs.statSync(audioFilePath).size;
      if (plausible(text, size)) return { audioFilePath, size, tries: i };
      console.log(`[tts] 截断可疑 try${i} text=${String(text).length}字 size=${size}B`);
    } catch (e) {
      console.log(`[tts] 合成失败 try${i} ${String(e.message).slice(0, 80)}`);
    }
    if (i < tries) await sleep(400 * i);
  }
  return null;
}

function splitSentences(text) {
  const t = String(text).trim();
  const parts = t.split(/(?<=[。！？；!?;])/).map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) {
    // 没有句末标点时按长度硬切在逗号处，避免切在词中间
    const [a, b] = [t.slice(0, Math.floor(t.length / 2)), t.slice(Math.floor(t.length / 2))];
    const cut = a.lastIndexOf("，");
    return cut > 10 ? [a.slice(0, cut + 1), b] : [a + "，", b];
  }
  // 太长时按两段合并，控制每次合成长度
  if (parts.length > 4) {
    const mid = Math.ceil(parts.length / 2);
    return [parts.slice(0, mid).join(""), parts.slice(mid).join("")];
  }
  return parts;
}

export async function synth(text, voice, dir, tries = 4) {
  fs.mkdirSync(dir, { recursive: true });
  const whole = await synthOne(text, voice, dir, tries);
  if (whole) return { ...whole, split: false };

  const parts = splitSentences(text);
  if (parts.length < 2) return null;

  const bufs = [];
  let totalTries = 0;
  for (const p of parts) {
    const r = await synthOne(p, voice, dir, 3);
    if (!r) return null;
    totalTries += r.tries;
    bufs.push(fs.readFileSync(r.audioFilePath));
  }
  const out = path.join(dir, crypto.createHash("md5").update("join|" + voice + "|" + text).digest("hex") + ".mp3");
  fs.writeFileSync(out, Buffer.concat(bufs));
  const size = fs.statSync(out).size;
  if (!plausible(text, size)) return null;
  console.log(`[tts] 切句兜底成功 ${parts.length} 段 ${size}B`);
  return { audioFilePath: out, size, tries: totalTries, split: true };
}
