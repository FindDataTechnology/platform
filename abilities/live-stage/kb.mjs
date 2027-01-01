// 知识库检索：kb.json 里每条的 k 是关键词，按命中关键词的总长度打分，取最高分
// 返回 { a, intent, score } 或 null
import fs from "node:fs";

const KB_URL = new URL("./kb.json", import.meta.url);
let KB = [];
try { KB = JSON.parse(fs.readFileSync(KB_URL, "utf8")); } catch (_e) { KB = []; }

export function kbCount() { return KB.length; }

export function decide(text) {
  const t = String(text || "").toLowerCase().replace(/\s+/g, "");
  if (!t) return null;
  let best = null;
  let bestScore = 0;
  for (const item of KB) {
    let score = 0;
    for (const k of item.k) {
      const kk = String(k).toLowerCase();
      if (kk && t.includes(kk)) score += kk.length;
    }
    if (score > bestScore) { bestScore = score; best = item; }
  }
  if (!best || bestScore < 2) return null;
  return { a: best.a, intent: best.intent || null, score: bestScore };
}
