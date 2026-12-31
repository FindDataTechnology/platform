// 介绍能力运行时 v1：固定语料 + 配方组合，不再现场生成
// 结构：corpus（场景化问答库，带版本）+ recipes（介绍骨架）→ 每条回答 = hook + body + cta
import fs from "node:fs";
import path from "node:path";
import { CONTENT_ROOT, STAGE_ROOT, resolveActiveVersion } from "./corpus-version.mjs";

// 默认根相对仓根（live-stage/）解析：server/ 的上一层就是 live-stage/，不写任何机器绝对路径。
const ROOT = process.env.LIVE_CONTENT || CONTENT_ROOT;
// 运行态（待补记录）跟 LIVE_STAGE_ROOT 走：默认仓内 live-stage/，临时根不污染代码树。
const FOLLOWUPS = process.env.LIVE_FOLLOWUPS || path.join(process.env.LIVE_STAGE_ROOT || STAGE_ROOT, "followups.jsonl");

const ENT_BONUS = 12;
const MIN_SCORE = 3;
const GENERIC = ["介绍", "讲讲", "说说", "讲一下", "讲下", "有什么", "能做什么", "都有什么", "干啥的", "产品", "演示", "展示", "解决方案", "方案"];
const DETAIL = ["详细", "具体", "展开", "多说", "深入", "细讲", "讲讲原理"];

const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, "");

// 语音上游（STT）对品牌专名的同音听写误差：命中前先把实测过的听写变体归一成规范写法。
// 2026-12-31 真机实测：问「请问万星是什么？」→ STT 转写为「请问晚星是什么？」→ 关键词「万星」命中不了，
// 掉进待补 fallback。表里只收真机实测出现的变体，不做无依据猜测（避免误命中）。
const ASR_HOMOPHONES = [["晚星", "万星"]];
const fixAsr = (s) => ASR_HOMOPHONES.reduce((acc, [heard, canonical]) => acc.split(heard).join(canonical), s);

let cache = { key: "", data: null };

export function load(scene) {
  const key = scene || "live";
  // 版本解析统一走 corpus-version：坏版本名如实抛错并列出可用版本，不静默回落。
  const { corpus, file } = resolveActiveVersion(key, { contentRoot: ROOT });
  const recipes = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes.json"), "utf8"));
  return { corpus, recipes, file, overlay: loadOverlay(key) };
}

// 场景声层：频道差异只声明、不复制语料。
// 语料事实（讲什么）留在 corpus 里共享；措辞差异（对谁讲、怎么称呼、往哪引导）放 scenes/<scene>.json。
// 声明式规则三种：replace（逐条替换字段）、cta（按 cat 换收尾，用于直播腔收尾）、drop（该场景不提这条）。
// 没命中任何规则的文本逐字节不动——直播频道的既有读音因此完全不变，TTS 缓存不失效。
export function loadOverlay(scene) {
  try {
    const p = path.join(ROOT, "scenes", String(scene || "live") + ".json");
    if (!fs.existsSync(p)) return null;
    const o = JSON.parse(fs.readFileSync(p, "utf8"));
    return o && o.scene ? o : null;
  } catch (e) {
    return null;
  }
}

function applyOverlay(item, overlay) {
  if (!overlay) return item;
  if ((overlay.drop || []).includes(item.id)) return null;
  const out = { ...item };
  const rep = (overlay.replace || {})[item.id] || {};
  for (const f of ["hook", "body", "bodyFull", "cta"]) {
    if (typeof rep[f] === "string") out[f] = rep[f];
  }
  const byCat = (overlay.cta || {})[item.cat];
  if (typeof byCat === "string" && rep.cta === undefined) out.cta = byCat;
  else if (Array.isArray(byCat) && rep.cta === undefined) out.cta = byCat[hash(out.id) % byCat.length];
  return out;
}

function hash(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.codePointAt(0)) % 100000;
  return h;
}

export function activeCorpus(scene) {
  const { corpus, file } = load(scene);
  return { corpus: corpus.corpus, scene: corpus.scene, version: corpus.version, file, items: corpus.items.length };
}

function pick(items, t) {
  let best = null;
  let bestScore = 0;
  for (const it of items) {
    const m = it.match || {};
    if ((m.not || []).some((n) => t.includes(norm(n)))) continue;
    let base = 0;
    for (const k of m.k || []) { const kk = norm(k); if (kk && t.includes(kk)) base += kk.length; }
    const anchored = (m.ent || []).some((e) => { const ee = norm(e); return ee && t.includes(ee); });
    const score = base + (anchored ? ENT_BONUS : 0);
    if (!anchored && base < 2) continue;
    if (score > bestScore) { bestScore = score; best = it; }
  }
  return bestScore >= MIN_SCORE ? best : null;
}

function clean(s) {
  const str = String(s || "").trim();
  if (!str) return "";
  return /[。！？…]$/.test(str) ? str : str + "。";
}

// 变体选择：同一个对象永远选同一条（保证语音缓存可命中），不同对象分散到不同措辞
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

function compose(item, recipes, t, meta) {
  const r = (recipes.recipes || {})[item.cat] || recipes.recipes.fallback;
  const detail = DETAIL.some((d) => t.includes(norm(d)));
  const body = detail ? (item.bodyFull || item.body) : item.body;
  const hook = item.hook !== undefined ? item.hook : pickVariant(r.hook, item.id, body);
  const cta = item.cta !== undefined ? item.cta : pickVariant(r.cta, (item.id || "") + "|cta");
  const speech = [clean(hook), clean(body), clean(cta)].filter(Boolean).join("");

  let intent = item.intent || null;
  const demo = item.demo || r.demo;            // 条目级 demo 优先于配方
  if (!intent && demo) {
    if (demo.kind === "browse") intent = "browse:" + (demo.script || "home");
    else if (demo.kind === "web") intent = "web:" + (demo.script || "home");
    else if (demo.kind === "qr") intent = "qr";
    else if (demo.kind === "video") intent = "video:" + (demo.id || "");
  }
  return {
    speech,
    bodyOnly: body,
    intent,
    id: item.id,
    cat: item.cat,
    tier: item.tier,
    recipe: item.cat,
    kind: meta.kind || "object",
    version: meta.version,
    file: meta.file,
  };
}

export function registerFollowup(text, user) {
  const wanted = norm(text);
  let lines = [];
  try { lines = fs.readFileSync(FOLLOWUPS, "utf8").split(/\r?\n/).filter(Boolean); } catch (e) {}
  // 同一问题重复问不产生重复待补记录：按归一化文本（大小写/空白不敏感）查已有条目，返回原编号。
  if (wanted) {
    for (let i = 0; i < lines.length; i++) {
      try {
        const rec = JSON.parse(lines[i]);
        if (rec && norm(rec.text) === wanted) return Number(rec.no) || i + 1;
      } catch (e) {}
    }
  }
  const no = lines.length + 1;
  try { fs.appendFileSync(FOLLOWUPS, JSON.stringify({ no, ts: Date.now(), user: user || "", text: String(text || "") }) + "\n", "utf8"); } catch (e) {}
  return no;
}

// 只探测不落账：opts.probe=true 时命中照常返回，未命中返回 { kind: "miss" }（不登记待补）。
// 用于 brain 在大模型分派前先问一句「固定语料能不能接住」，没接住才交给 LLM。
export function answer(text, user, scene, opts) {
  const { corpus, recipes, file, overlay } = load(scene);
  const t = fixAsr(norm(text));
  if (!t) return null;
  const meta = { version: corpus.version, file, sceneName: overlay ? overlay.scene : (scene || "live") };

  // 先把场景声层落到条目上，再走同一套命中逻辑：命中判定用的是共享语料，措辞用的是本频道声明。
  const items = corpus.items.map((i) => applyOverlay(i, overlay)).filter(Boolean);
  const fbOverlay = overlay && overlay.fallback && typeof overlay.fallback === "object" ? overlay.fallback : null;

  const core = pick(items.filter((i) => i.tier === "core"), t);
  if (core) return compose(core, recipes, t, meta);

  const normal = pick(items.filter((i) => i.tier !== "core"), t);
  if (normal) return compose(normal, recipes, t, meta);

  if (GENERIC.some((g) => t.includes(norm(g)))) {
    const o = items.find((i) => i.id === "lines") || items.find((i) => i.id === "overview");
    if (o) return compose(o, recipes, t, { ...meta, kind: "lines-fallback" });
  }

  if (opts && opts.probe) return { speech: "", intent: null, id: null, kind: "miss", version: corpus.version, file };

  const no = registerFollowup(text, user);
  const fb = (recipes.recipes || {}).fallback || {};
  const fbHook = (fbOverlay && fbOverlay.hook) || fb.hook;
  const fbCta = (fbOverlay && fbOverlay.cta) || fb.cta;
  const fbBody = (fbOverlay && fbOverlay.body) || `我手头没有核实过的答案，不瞎编，已经记成待补第 ${no} 号。`;
  return {
    speech: [clean(fbHook), String(fbBody).replace(/\{no\}/g, no), clean(fbCta)].filter(Boolean).join(""),
    intent: null,
    id: null,
    cat: "fallback",
    tier: "none",
    recipe: "fallback",
    kind: "followup",
    followupNo: no,
    version: corpus.version,
    file,
  };
}

// 大模型分派后按 id 组稿：LLM 只负责「选哪条 / 要不要自己答」，措辞仍走固定语料，读音与 TTS 缓存都不失效。
export function composeById(scene, id, text) {
  const { corpus, recipes, file, overlay } = load(scene);
  const items = corpus.items.map((i) => applyOverlay(i, overlay)).filter(Boolean);
  const it = items.find((i) => i.id === id);
  if (!it) return null;
  const t = fixAsr(norm(text || ""));
  return compose(it, recipes, t, { version: corpus.version, file, sceneName: overlay ? overlay.scene : (scene || "live") });
}

// 给大模型分派器看的目录（43 条）：id｜分类｜层级｜关键词｜开场句｜正文。也当兜底生成的「已核实资料」。
export function catalog(scene) {
  const { corpus, overlay } = load(scene);
  const items = corpus.items.map((i) => applyOverlay(i, overlay)).filter(Boolean);
  return {
    version: corpus.version,
    items: items.map((i) => ({
      id: i.id,
      cat: i.cat,
      tier: i.tier,
      k: (i.match && i.match.k) || [],
      hook: i.hook || "",
      body: i.body || "",
      intent: i.intent || "",
    })),
  };
}
