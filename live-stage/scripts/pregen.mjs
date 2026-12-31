// 预制语音：把语料里所有固定话术（短版/长版）提前合成，直播时直接播，不再现算
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { synth, cacheKey } from "../server/tts.mjs";
import { load } from "../server/intro.mjs";

// 分层仓：唯一实现（tts/intro）在 server/，音频缓存跟运行态根 LIVE_STAGE_ROOT。
const HERE = path.dirname(fileURLToPath(import.meta.url));   // live-stage/scripts
const ROOT = process.env.LIVE_STAGE_ROOT || path.resolve(HERE, "..");
const CACHE = path.join(ROOT, "cache", "tts");
const voice = process.argv[2] || "zh-CN-XiaoxiaoNeural";
fs.mkdirSync(CACHE, { recursive: true });

const { corpus, recipes } = load("live");
const R = recipes.recipes || {};
function pickVariant(v, key, avoid) {
  let list = Array.isArray(v) && v.length ? v.slice() : [v || ""];
  if (avoid) {
    const a = String(avoid).slice(0, 2);
    const ok = list.filter((x) => !String(x).startsWith(a));
    if (ok.length) list = ok;
  }
  let h = 0;
  for (const ch of String(key)) h = (h * 31 + ch.codePointAt(0)) % 100000;
  return list[h % list.length];
}

const clean = (s) => { const t = String(s || "").trim(); return !t ? "" : (/[。！？…]$/.test(t) ? t : t + "。"); };

const texts = new Set();
for (const it of corpus.items) {
  const r = R[it.cat] || R.fallback || {};
  const hook = it.hook !== undefined ? it.hook : pickVariant(r.hook, it.id, it.body);
  const cta = it.cta !== undefined ? it.cta : pickVariant(r.cta, (it.id || "") + "|cta");
  texts.add([clean(hook), clean(it.body), clean(cta)].filter(Boolean).join(""));
  if (it.bodyFull && it.bodyFull !== it.body) texts.add([clean(hook), clean(it.bodyFull), clean(cta)].filter(Boolean).join(""));
}

const key = (t) => cacheKey(t, voice);
let made = 0, skip = 0, fail = 0;
const tmp = path.join(CACHE, "_tmp");
for (const t of texts) {
  const f = path.join(CACHE, key(t));
  if (fs.existsSync(f) && fs.statSync(f).size > 4096) { skip++; continue; }
  const r = await synth(t, voice, tmp, 3);
  if (!r) { fail++; console.log(`FAIL :: ${t.slice(0, 30)}`); continue; }
  fs.copyFileSync(r.audioFilePath, f);
  made++;
  console.log(`pregen ${made} ${r.size}B tries=${r.tries} :: ${t.slice(0, 26)}`);
}
console.log(`DONE voice=${voice} made=${made} skip=${skip} fail=${fail} total=${texts.size}`);
