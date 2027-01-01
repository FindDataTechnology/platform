// 真机端到端复验（2026-12-31）：WAV → meeting-presence VAD/segmenter → 真实 STT 上游 → intro-corpus answer
//   用法: 先注入 MEETING_STT_URL / MEETING_STT_TOKEN，再 node verify-hear-e2e.mjs <16k mono 16bit wav>
//   输出 E2E_RESULT JSON：sttText（上游原样转写）、answer.id（问「万星」应为 wanxing）、ok
//   Linux/仓内布局（abilities/live-stage/）与 Windows 运行布局（D:/live-stage/）都能起：按存在与否挑模块路径。
import fs from "node:fs";
import path from "node:path";

const pickModule = (candidates) => {
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error("module not found: " + candidates.join(" | "));
};
const presencePath = pickModule(["./ability/meeting-presence/index.mjs", "./meeting-presence/index.mjs"]);
const introPath = pickModule(["./ability/intro-corpus/index.mjs", "./intro-corpus/index.mjs"]);
const { createPresence, sttStatus, readWavHeader } = await import(presencePath);

const wavPath = process.argv[2] || "D:/live-stage/out/wanxing-check.wav";
const status = sttStatus({});
if (!status.enabled) { console.log("E2E_RESULT", JSON.stringify({ ok: false, reason: "not_configured" })); process.exit(2); }

const buf = fs.readFileSync(wavPath);
const hdr = readWavHeader(buf);
if (!hdr || hdr.sampleRate !== 16000 || hdr.channels !== 1 || hdr.bits !== 16) {
  console.log("E2E_RESULT", JSON.stringify({ ok: false, reason: "bad_wav_shape", hdr }));
  process.exit(3);
}

// WAV 可能带 LIST/INFO 等附加 chunk：按 RIFF 块走，不能假设 data 在 44 字节处
function findDataChunk(b) {
  let at = 12;
  while (at + 8 <= b.length) {
    const id = b.toString("ascii", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === "data") return { offset: at + 8, size: Math.min(size, b.length - at - 8) };
    at += 8 + size + (size % 2);
  }
  return null;
}
const data = findDataChunk(buf);
if (!data) { console.log("E2E_RESULT", JSON.stringify({ ok: false, reason: "no_data_chunk" })); process.exit(3); }
const pcm = new Int16Array(Math.floor(data.size / 2));
for (let i = 0; i < pcm.length; i++) pcm[i] = buf.readInt16LE(data.offset + i * 2);

let resolveDone;
const done = new Promise((r) => { resolveDone = r; });
const texts = [];
const drops = [];
const presence = createPresence({
  onText: (text, meta) => { texts.push({ text, durationMs: meta.durationMs, reason: meta.reason }); resolveDone(); },
  onDrop: (seg, r) => drops.push({ reason: r.reason, ms: seg.durationMs }),
});
const FRAME = 320; // 16k 采样率下 20ms 一帧
for (let off = 0; off < pcm.length; off += FRAME) presence.push(pcm.subarray(off, Math.min(off + FRAME, pcm.length)));
presence.flush();
await Promise.race([done, new Promise((r) => setTimeout(() => r("timeout"), 90000))]);
const stats = presence.stats();
const sttText = texts[0]?.text || "";

let ans = null;
try {
  const mod = await import(introPath);
  const a = await mod.answer(sttText, "probe", "meeting");
  ans = { id: a.id, kind: a.kind || null, speechHead: String(a.speech || "").slice(0, 40) };
} catch (e) {
  ans = { error: String((e && e.message) || e) };
}
const ok = Boolean(sttText) && Boolean(ans) && ans.id === "wanxing";
const out = { ok, sttText, answer: ans, texts, drops, stats, mode: status.mode, wav: wavPath, at: new Date().toISOString() };
console.log("E2E_RESULT", JSON.stringify(out));
process.exit(ok ? 0 : 5);
