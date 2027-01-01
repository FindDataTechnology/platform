// 讲解对象检索 v1：把「产品介绍」变成可调用的对象
// 对象结构见 catalog.json：{id, k(触发词), ent(实体名，命中加权), not(排除词), a(讲解话术), intent(演示动作)}
// 三层应答：命中对象 → 泛讲解意图回落总览对象 → 都不中则登记待补（绝不空口承诺）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));   // live-stage/scripts
const RUN_ROOT = process.env.LIVE_STAGE_ROOT || path.resolve(HERE, "..");
const CATALOG = new URL("./catalog.json", import.meta.url);
const FOLLOWUPS = path.join(RUN_ROOT, "followups.jsonl");

let OBJ = [];
try { OBJ = JSON.parse(fs.readFileSync(CATALOG, "utf8")); } catch (e) { OBJ = []; }

const ENT_BONUS = 12;
const MIN_SCORE = 3;
// 泛讲解意图：没有命中具体对象时，不再兜底，直接讲总览
const GENERIC = ["介绍", "讲讲", "说说", "讲一下", "讲下", "有什么", "能做什么", "都有什么", "干啥的", "产品"];

const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, "");
const byId = (id) => OBJ.find((o) => o.id === id) || null;

export function kbCount() { return OBJ.length; }
export function listIds() { return OBJ.map((o) => o.id); }

export function find(text) {
  const t = norm(text);
  if (!t) return null;
  let best = null;
  let bestScore = 0;
  for (const o of OBJ) {
    if (o.not && o.not.some((n) => t.includes(norm(n)))) continue;
    let base = 0;
    for (const k of o.k || []) { const kk = norm(k); if (kk && t.includes(kk)) base += kk.length; }
    const anchored = (o.ent || []).some((e) => { const ee = norm(e); return ee && t.includes(ee); });
    const score = base + (anchored ? ENT_BONUS : 0);
    if (!anchored && base < 2) continue;
    if (score > bestScore) { bestScore = score; best = o; }
  }
  if (!best || bestScore < MIN_SCORE) return null;
  return { obj: best, score: bestScore };
}

function nextFollowupNo() {
  try {
    const n = fs.readFileSync(FOLLOWUPS, "utf8").split(/\r?\n/).filter(Boolean).length;
    return n + 1;
  } catch (e) { return 1; }
}

// 登记待补问题：只有真登记了，话术里才允许说「记下了」
export function registerFollowup(text, user) {
  const no = nextFollowupNo();
  const rec = { no, ts: Date.now(), user: user || "", text: String(text || "") };
  try { fs.appendFileSync(FOLLOWUPS, JSON.stringify(rec) + "\n", "utf8"); } catch (e) {}
  return { no, rec };
}

// 默认只讲「短版」：直播里一口气念三十秒是灾难，细节等观众追问
const DETAIL = ["详细", "具体", "展开", "多说", "深入", "细讲", "讲讲原理"];
// 只在没有手写短版时才兜底：按句读切，绝不从句子中间切（切一半听起来像断线）
function brief(s, max) {
  max = max || 70;
  const str = String(s || "").trim();
  if (str.length <= max) return str;
  let out = "";
  for (const part of str.split(/(?<=[。；！？])/)) {
    const p = part.trim();
    if (!p) continue;
    if ((out + p).length > max && out) break;
    out += p;
    if (out.length >= max) break;
  }
  return out || str;      // 第一句就超长时宁可念完整，也不切半句
}

export function answer(text, user) {
  const hit = find(text);
  if (hit) {
    const full = hit.obj.a;
    const wantDetail = DETAIL.some((d) => norm(text).includes(norm(d)));
    const short = hit.obj.s ? hit.obj.s : brief(full);
    const speech = wantDetail ? full : short;
    return { speech, full, intent: hit.obj.intent || null, id: hit.obj.id, score: hit.score, kind: "object" };
  }

  const t = norm(text);
  if (GENERIC.some((g) => t.includes(norm(g)))) {
    // 「介绍一下你们产品」这类：优先讲产品线清单（还带演示动作），比讲抽象定位有用
    const o = byId("lines") || byId("overview");
    if (o) return { speech: o.s || brief(o.a), full: o.a, intent: o.intent || null, id: o.id, score: 0, kind: "lines-fallback" };
  }

  const { no } = registerFollowup(text, user);
  return {
    speech: `这个问题我手头没有核实过的答案，我不瞎编。已经记成待补第 ${no} 号，复盘时会补进知识库。你可以问得再具体一点，或者说一句给我演示一下，我直接打开产品给你看。`,
    intent: null,
    id: null,
    score: 0,
    kind: "followup",
    followupNo: no,
  };
}
