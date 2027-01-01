// 直播大脑 v5
// 变化：
// 1) 讲解走「对象检索」(explain.mjs + catalog.json)，命中即讲，泛讲解意图回落总览，彻底不中才登记待补（不再空口承诺）
// 2) 出声优先：先切场景(快) → 立刻 TTS → 声音出来后再把慢动作(浏览/滚动)丢到后台，绝不因为演示卡住声音
// 3) 慢动作可抢占、有硬超时(45s)，到点无条件回字幕舞台
// 4) v6（2026-12-31）：关键词没接住的弹幕交给大模型分派/兜底（llm-router.mjs），失败一律回落固定待补话术；LIVE_DRY=1 只走分派不出声
// 5) v7（2027-01-01）：大模型先分派（第一道闸）——大模型读整本语料目录决定 corpus/llm/followup；
//    大模型不可用（未配置/熔断/报错）才回落固定语料关键词探测 → 知库 → 待补。避免关键词误命中盖过大模型判断。
// 5) v7（2027-01-01）：关键词没接住且 KNOWLEDGE_ENABLED=1 时先查永忆/知库（intro-corpus/knowledge.mjs），命中就播出带出处的回答；不可达/没命中继续走大模型分派或待补
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { synth as ttsSynth, cacheKey as ttsKey, plausible } from "../ability/voice-tts/index.mjs";
import { answer as introAnswer, answerAsync as introAnswerAsync, activeCorpus, composeById, catalog } from "../ability/intro-corpus/index.mjs";
import { route as llmRoute, audit as llmAudit } from "./llm-router.mjs";

// 分层仓：代码/配置按代码树（live-stage/）解析，运行态（danmaku/state/out/cache/videos/persona）跟 LIVE_STAGE_ROOT。
const HERE = path.dirname(fileURLToPath(import.meta.url));   // live-stage/server
const STAGE_ROOT = path.resolve(HERE, "..");                 // live-stage
const ROOT = process.env.LIVE_STAGE_ROOT || STAGE_ROOT;
const DMK = process.env.LIVE_DANMAKU || path.join(ROOT, "danmaku.jsonl");
const STATE = process.env.LIVE_STATE || path.join(ROOT, "state.json");
const PERSONA = process.env.LIVE_PERSONA || path.join(ROOT, "persona.json");
const OUT = process.env.LIVE_OUT || path.join(ROOT, "out");
const PLAY = path.join(STAGE_ROOT, "ops", "play.ps1");
const DIRECTOR = path.join(STAGE_ROOT, "scripts", "director.mjs");
const DEFAULT_PERSONA = { voice: "zh-CN-XiaoxiaoNeural", name: "小研", corpus: "live" };

const VOICES = {
  晓晓: "zh-CN-XiaoxiaoNeural",
  晓伊: "zh-CN-XiaoyiNeural",
  云希: "zh-CN-YunxiNeural",
  云夏: "zh-CN-YunxiaNeural",
  云扬: "zh-CN-YunyangNeural",
  云健: "zh-CN-YunjianNeural",
};

// 演示场景停留（毫秒）：声音播完后再留一段时间给观众看画面
const HOLD = { browse: 12000, qr: 20000, web: 4000, video: 15000 };
const SCENE_OF = { browse: "browser", qr: "qr", web: "web", demo: "demo", host: "host" };
const SLOW_LIMIT = 45000;
const DRY = process.env.LIVE_DRY === "1";   // 只走分派/组稿并打日志，不合成语音、不切舞台（测试用）
const VIDEOS = path.join(ROOT, "videos", "videos.json");
// llm-router 的 via 取值里，这几个代表「大模型这次不可用」→ 回落关键词/知库/待补；其余（llm / llm-insufficient / llm-bad-*）代表大模型已给出判定
const LLM_DOWN_VIA = ["error", "circuit-open", "disabled", "unconfigured"];

function videoSeconds(id) {
  try { const j = JSON.parse(fs.readFileSync(VIDEOS, "utf8")); return Number((j.items || {})[id]?.seconds) || 15; } catch (e) { return 15; }
}

fs.mkdirSync(OUT, { recursive: true });

let count = 0;
let seen = 0;
let busy = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readPersona() {
  try { return { ...DEFAULT_PERSONA, ...JSON.parse(fs.readFileSync(PERSONA, "utf8")) }; }
  catch (e) { return { ...DEFAULT_PERSONA }; }
}
function writePersona(p) { fs.writeFileSync(PERSONA, JSON.stringify(p, null, 2), "utf8"); }

function writeState(q, a, speakingFlag, extra) {
  const s = { q, a, speaking: speakingFlag, count, updatedAt: Date.now(), persona: readPersona(), corpus: corpusInfo(), ...(extra || {}) };
  const json = JSON.stringify(s);
  const tmp = STATE + ".tmp";
  // Windows 上 state.json 被别的进程读着时 rename 会 EPERM：重试几次，再不行直接覆盖写——
  // 绝不把异常抛给调用方（否则 speaking=true 卡住、后面的 slowAction 也被跳过）
  for (let i = 0; i < 3; i++) {
    try { fs.writeFileSync(tmp, json); fs.renameSync(tmp, STATE); return; } catch (e) {}
  }
  try { fs.writeFileSync(STATE, json); } catch (e) { console.log("[state] " + e.message); }
}

function corpusInfo() {
  try { return activeCorpus(readPersona().corpus || "live"); } catch (e) { return { error: String(e.message) }; }
}

// ---------- 舞台 ----------
let bg = null;          // {proc, verb, arg, startedAt}
let revertTimer = null;

function director(verb, arg) {
  const r = spawnSync("node", [DIRECTOR, verb, arg || ""], { encoding: "utf8", timeout: 60000 });
  const tail = ((r.stdout || "") + (r.stderr || "")).trim().slice(0, 160);
  console.log(`[director] ${verb} ${arg || ""} -> exit=${r.status} ${tail}`);
  return r.status === 0;
}

function killBg() {
  if (bg && bg.proc) {
    try { bg.proc.kill(); } catch (e) {}
    console.log("[stage] preempted previous action " + bg.verb + " " + bg.arg);
  }
  bg = null;
}

function scheduleRevert(afterMs) {
  if (revertTimer) clearTimeout(revertTimer);
  revertTimer = setTimeout(() => {
    revertTimer = null;
    if (bg) return;                     // 后台动作还在跑，等它自己收尾
    videoOn = false;                    // director stage 会顺手把片源清掉
    director("stage");
  }, Math.max(1500, afterMs));
}

// 快：只切场景，几百毫秒
function fastScene(intent) {
  const verb = String(intent).split(":")[0];
  if (verb === "video") return null;      // 放片要等念白结束，不能先切到空片场
  const scene = SCENE_OF[verb];
  if (scene) director("scene", scene);
  return scene;
}

// 切场景先于慢动作落盘：定时器还没跑到（缓存命中时 await 不真正让出事件循环）时，
// 由慢动作入口强制先切场景——保证 OBS 先到 browser 场景，再跑 browse 脚本。
let pendingScene = null;
let sceneTimer = null;
function flushScene() {
  if (sceneTimer) { clearTimeout(sceneTimer); sceneTimer = null; }
  if (!pendingScene) return;
  const it = pendingScene;
  pendingScene = null;
  try { fastScene(it); } catch (e) {}
}

// 片库放映：念白结束后才开片；到点（片长 + 尾巴）由 scheduleRevert 收回字幕舞台
let videoOn = false;
function stopVideo() {
  if (endWatch) { clearInterval(endWatch); endWatch = null; }
  if (!videoOn) return;
  videoOn = false;
  console.log("[stage] video stop");
  director("video", "stop");
}

// 片尾监听：video.html 报 ended=true 后，片尾卡停 1.5s 就收回字幕舞台（不等满 hold）
let endWatch = null;
function watchEnded(id, holdMs) {
  if (endWatch) clearInterval(endWatch);
  const stateFile = path.join(OUT, "video-state.json");
  const startedAt = Date.now();
  endWatch = setInterval(() => {
    if (!videoOn) { clearInterval(endWatch); endWatch = null; return; }
    if (Date.now() - startedAt > holdMs + 3000) { clearInterval(endWatch); endWatch = null; return; }
    try {
      const st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (st && st.id === id && st.ended && Date.now() - startedAt > 1500) {
        clearInterval(endWatch); endWatch = null;
        console.log("[stage] video ended " + id + " -> revert in 2500ms");
        scheduleRevert(2500);
      }
    } catch (e) {}
  }, 400);
}

// 浏览失败兜底：把真相写进字幕状态，不把空白页/报错说成已经上屏
function announceBrowseFailure(arg, code) {
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch (e) {}
  const msg = "真实页面这会儿没打开，可能是浏览器不可用或页面打不开。我先回到字幕舞台，不拿空白页当已经上屏。";
  writeState(prev && prev.q ? prev.q : null, msg, false, { kind: "browse-fallback", obj: arg, fallbackCode: code });
  console.log(`[stage] browse failed ${arg} exit=${code} -> fallback stage: ${msg}`);
}

// 慢：浏览脚本放后台，不阻塞说话，可被下一条抢占，有硬超时
function slowAction(intent) {
  const [verb, ...rest] = String(intent).split(":");
  const arg = rest.join(":");
  flushScene();                                   // 先切场景，再开慢动作（browse 必须先到 browser 场景）
  if (verb === "video") {
    killBg();
    stopVideo();
    const hold = Math.min(240000, Math.max(8000, videoSeconds(arg) * 1000 + 15000));
    videoOn = true;
    console.log(`[stage] video start ${arg} hold=${hold}ms`);
    const r = spawnSync("node", [DIRECTOR, "video", arg], { encoding: "utf8", timeout: 30000 });
    console.log("[director] video " + arg + " -> exit=" + r.status + " " + String(r.stdout || "").trim().slice(0, 120));
    if (r.status !== 0) { videoOn = false; scheduleRevert(2500); return; }
    scheduleRevert(hold);
    watchEnded(arg, hold);
    return;
  }
  stopVideo();
  if (verb !== "browse") {                        // 非浏览类只有切场景，不需要后台
    scheduleRevert(HOLD[verb] || 4000);
    return;
  }
  killBg();
  const logFile = path.join(OUT, "bg.log");
  const fd = fs.openSync(logFile, "a");
  const proc = spawn("node", [DIRECTOR, "browse", arg], { stdio: ["ignore", fd, fd], windowsHide: true });
  const startedAt = Date.now();
  bg = { proc, verb, arg, startedAt };
  console.log(`[stage] bg start browse ${arg}`);

  const cap = setTimeout(() => {
    if (bg && bg.proc === proc) {
      console.log("[stage] bg 超时 " + SLOW_LIMIT + "ms，强制收尾");
      try { proc.kill(); } catch (e) {}
      bg = null;
      director("stage");
    }
  }, SLOW_LIMIT);

  proc.on("exit", (code) => {
    clearTimeout(cap);
    if (!bg || bg.proc !== proc) return;           // 已被抢占
    bg = null;
    const used = Date.now() - startedAt;
    console.log(`[stage] bg done browse ${arg} exit=${code} ${used}ms`);
    if (code !== 0) {
      if (revertTimer) { clearTimeout(revertTimer); revertTimer = null; }
      announceBrowseFailure(arg, code);
      director("stage");
      return;
    }
    scheduleRevert(Math.max(0, (HOLD.browse || 12000) - used) + 1500);
  });
  proc.on("error", (e) => {
    clearTimeout(cap);
    bg = null;
    console.log("[stage] bg err " + e.message);
    announceBrowseFailure(arg, "spawn_error");
    director("stage");
  });

  // 兜底计时器：即使 exit 事件丢了也回舞台
  scheduleRevert(SLOW_LIMIT + 2000);
}

// ---------- 应答 ----------
// 2026-12-31 用户明确：大语言模型做「分类（分派）」和「兜底」两件事。
// 顺序：固定语料（关键词）先接（零延迟、TTS 全命中缓存）→ 没接住就交给大模型看完整目录分派：
//   corpus  → 选中某条语料，仍走固定语料组稿（措辞/读音/缓存不失效）
//   llm     → 语料确实没有，按「已核实资料」现场组织一段口播（不编造）
//   followup / 模型不可用 / 超时 / 输出不合法 → 回落固定待补话术并登记待补
// 每一次大模型分派都记到 out/llm-audit.jsonl，方便复盘「它当时为什么这么判」。
async function decide(text, persona) {
  if (/换.{0,2}(声音|音色|角色)/.test(text)) {
    const hit = Object.keys(VOICES).find((k) => text.includes(k));
    if (hit) {
      writePersona({ ...persona, voice: VOICES[hit] });
      return { speech: `好，我现在换成${hit}的声音，还行吗？`, intent: null, id: "voice", kind: "voice", sourceLevel: "local-voice" };
    }
    return { speech: "想听哪个声音？可以打在弹幕里说，换个声音，晓伊，或者云希。", intent: null, id: "voice", kind: "voice", sourceLevel: "local-voice" };
  }
  const scene = persona.corpus || "live";
  const shape = (r) => (r ? {
    speech: r.speech, intent: r.intent, id: r.id, kind: r.kind, tier: r.tier, recipe: r.recipe, version: r.version,
    followupNo: r.followupNo,
    sourceLevel: r.sourceLevel || "local-corpus", source: r.source || null,
    kbRef: r.kbRef || null, kbFallback: r.kbFallback || null,
  } : null);

  // 1) 大语言模型先分派（分类）：读整本语料目录，决定走哪条语料 / 它兜底答 / 登记待补。
  //    2027-01-01：关键词层有误命中（如「大模型和普通程序有什么区别」被「大模型」拉到 models 条），
  //    所以大模型可用时分派权交给它；大模型不可用（未配置/熔断/报错/读不到目录）才回落关键词 → 知库 → 待补。
  let cat = null;
  try { cat = catalog(scene); } catch (e) { console.log("[llm] 读目录失败 " + e.message); }
  let llm = null;
  if (cat) {
    llm = await llmRoute(text, cat);
    try {
      llmAudit({ text, route: llm.route, item: llm.item || null, answer: llm.answer || null, why: llm.why || null, via: llm.via, ms: llm.ms || 0, error: llm.error || null });
    } catch (e) {}
    console.log(`[llm] 分派 ${llm.route} via=${llm.via}${llm.item ? " item=" + llm.item : ""}${llm.why ? " why=" + llm.why : ""}${llm.error ? " err=" + llm.error : ""} ${llm.ms || 0}ms`);
    if (llm.route === "corpus" && llm.item) {
      const c = composeById(scene, llm.item, text);
      if (c) return { ...shape(c), kind: "llm-route", routedBy: "llm" };
    }
    if (llm.route === "llm" && llm.answer) {
      return { ...shape({ speech: llm.answer, intent: null, id: "llm", kind: "llm-answer", tier: "none", recipe: "llm", version: cat.version }), routedBy: "llm" };
    }
    // 大模型明确判了待补（via=llm）或输出无效（llm-insufficient / llm-bad-*）→ 直接登记待补，不再让关键词误命中盖过它的判断
    if (LLM_DOWN_VIA.indexOf(llm.via) < 0) {
      const fb = introAnswer(text, "", scene, { forceFollowup: true });
      return fb ? { ...shape(fb), routedBy: llm.via } : null;
    }
  }

  // 2) 大模型不可用 → 回落固定语料关键词（只探测，不登记待补）
  const probe = introAnswer(text, "", scene, { probe: true });
  if (probe && probe.kind && probe.kind !== "miss") return shape(probe);

  // 2.5) 关键词也没接住 → 显式开启知库（KNOWLEDGE_ENABLED=1）时查永忆/知库（探测模式；命中 kind=kb 带出处；默认关闭零网络）
  let kp = null;
  try {
    kp = await introAnswerAsync(text, "", scene, { probe: true });
    if (kp && kp.kind === "kb") {
      console.log(`[kb] 命中 ${kp.source} · ${(kp.kbRef && kp.kbRef.title) || "(无标题)"}`);
      return shape(kp);
    }
  } catch (e) { console.log("[kb] 查询异常 " + e.message); }

  // 3) 最终回落：走 intro.mjs answerAsync（固定待补话术 + 登记待补；知库开启但没命中时带 kbFallback 与如实说明）
  const fb = await introAnswerAsync(text, "", scene);
  return fb ? { ...shape(fb), routedBy: llm ? llm.via : "no-catalog" } : null;
}

const CACHE = path.join(ROOT, "cache", "tts");
const cacheKey = (text, voice) => ttsKey(text, voice);

async function prepareAudio(text, idx, voice, t0) {
  const cached = path.join(CACHE, cacheKey(text, voice));
  if (fs.existsSync(cached)) {
    const size = fs.statSync(cached).size;
    if (size > 4096 && plausible(text, size)) {
      console.log(`[tts] turn=${idx} CACHE HIT ${path.basename(cached)} ${size}B`);
      return cached;
    }
    console.log(`[tts] cache 不可信，重新合成 ${path.basename(cached)} ${size}B ${String(text).length}字`);
  }

  const turnDir = path.join(OUT, "turn-" + idx);
  const ttsT0 = Date.now();
  const r = await ttsSynth(text, voice, turnDir, 3);
  if (!r) { console.log(`[tts] turn=${idx} 三次都失败，本条只出字幕`); return null; }
  console.log(`[tts] turn=${idx} voice=${voice} ${r.size}B ${Date.now() - ttsT0}ms tries=${r.tries} -> ${r.audioFilePath}`);

  try {
    fs.mkdirSync(CACHE, { recursive: true });
    fs.copyFileSync(r.audioFilePath, cached);
    console.log(`[tts] cached ${path.basename(cached)}`);
  } catch (e) { console.log("[tts] cache write skip " + e.message); }
  return r.audioFilePath;
}

function playAudio(audioFilePath, idx, t0) {
  console.log(`[first-sound] #${idx} 约 ${Date.now() - t0}ms 后出声`);
  const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PLAY, "-Path", audioFilePath], { encoding: "utf8", timeout: 120000 });
  console.log(`[play] exit=${r.status} ${(r.stdout || "").trim().slice(0, 120)} ${(r.stderr || "").trim().slice(0, 120)}`);
}

async function handle(rec) {
  count++;
  const idx = count;
  const t0 = Date.now();
  const persona = readPersona();
  const d = await decide(rec.text, persona);
  const voice = readPersona().voice;
  console.log(`[danmaku] #${idx} ${rec.user}: ${rec.text} => ${d.speech}` +
    (d.intent ? `  [[${d.intent}]]` : "") + (d.kind ? ` <${d.kind}:${d.id || "-"}|${d.recipe || "-"}|v${d.version || "-"}>` : "") +
    `  src=${d.sourceLevel || "local-corpus"}`);
  const srcExtra = {
    sourceLevel: d.sourceLevel || "local-corpus",
    source: d.source || null,
    kbRef: d.kbRef || null,
    kbFallback: d.kbFallback || null,
  };
  writeState({ user: rec.user, text: rec.text }, d.speech, true, { kind: d.kind, obj: d.id, recipe: d.recipe, followupNo: d.followupNo || null, ...srcExtra });

  if (DRY) {
    writeState({ user: rec.user, text: rec.text }, d.speech, false, { kind: d.kind, obj: d.id, recipe: d.recipe, followupNo: d.followupNo || null, routedBy: d.routedBy || null });
    console.log(`[dry] #${idx} kind=${d.kind || "?"} id=${d.id || "-"} routedBy=${d.routedBy || "-"} ${Date.now() - t0}ms`);
    return;
  }


  // 1) 声音优先：切场景只是"发出就忘"，不再等它；音频命中缓存则几乎零等待
  if (d.intent) {
    pendingScene = d.intent;
    sceneTimer = setTimeout(() => { sceneTimer = null; flushScene(); }, 0);
  }

  let audio = null;
  try { audio = await prepareAudio(d.speech, idx, voice, t0); }
  catch (e) { console.log("[err] " + e.message); }

  // 2) 声音立刻出来
  if (audio) playAudio(audio, idx, t0);

  // 3) 慢动作丢后台（可抢占、有超时），念白立刻结束
  writeState({ user: rec.user, text: rec.text }, d.speech, false, { kind: d.kind, obj: d.id, recipe: d.recipe, followupNo: d.followupNo || null, ...srcExtra });
  if (d.intent) slowAction(d.intent);
  console.log(`[latency] #${idx} 念白结束 ${Date.now() - t0}ms (${d.kind || "?"})`);
}

function poll() {
  if (busy) return;
  try {
    if (!fs.existsSync(DMK)) return;
    const lines = fs.readFileSync(DMK, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length > seen) {
      const fresh = lines.slice(seen);
      seen = lines.length;
      busy = true;
      (async () => {
        for (const l of fresh) {
          try {
            const rec = JSON.parse(l);
            if (rec && rec.text) await handle(rec);
          } catch (e) { console.log("[rec] " + e.message); }
        }
        busy = false;
      })();
    }
  } catch (e) {
    console.log("[poll] " + e.message);
  }
}

try {
  if (fs.existsSync(DMK)) seen = fs.readFileSync(DMK, "utf8").split(/\r?\n/).filter(Boolean).length;
} catch (e) {}
writeState(null, "", false, { boot: true });
setInterval(poll, 700);
console.log("brain v5 started; skipping " + seen + " old lines; corpus=" + JSON.stringify(corpusInfo()) + " persona=" + JSON.stringify(readPersona()));
