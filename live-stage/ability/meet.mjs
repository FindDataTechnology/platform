// 智语参会 · Jitsi 会议通道适配器（venue=meeting 的第一个真实实现）
// 用法: node meet.mjs <room 或完整 URL> [--name 小研] [--post] [--no-hear]
//   --post    = 同时把回答发到会议聊天
//   --no-hear = 只读会议聊天文字，不做语音转写
// 做四件事：①进场（以「小研 · 寻数星研」身份入会，虚拟麦克风=本脚本 TTS 音频）②听（会议聊天文字 + 远端语音经 meeting-presence 转写）→ 用固定语料 intro.answer 作答 ③说（TTS 念出）④上屏（共享一块由 canvas 实时绘制的会议看板）
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { answer } from "./intro-corpus/index.mjs";
import { synth, cacheKey } from "./voice-tts/index.mjs";
import { createSegmenter, transcribe, sttStatus, PAGE_TAP, createAnswerGuard } from "./meeting-presence/index.mjs";

// 分层仓：本文件在 ability/，门面同级；运行态（out/、cache/tts）跟 LIVE_STAGE_ROOT。
const HERE = path.dirname(fileURLToPath(import.meta.url));   // live-stage/ability
const STAGE_ROOT = path.resolve(HERE, "..");
const RUN_ROOT = process.env.LIVE_STAGE_ROOT || STAGE_ROOT;
const OUT = path.join(RUN_ROOT, "out");
const CACHE = path.join(RUN_ROOT, "cache", "tts");
const STATE_FILE = path.join(OUT, "meeting-state.json");
const LOG = path.join(OUT, "meet.log");
const VOICE = process.env.MEET_VOICE || "zh-CN-XiaoxiaoNeural";
const args = process.argv.slice(2);
const room = args.find((a) => !a.startsWith("--")) || "finddata-xiaoyan-demo";
const NAME = (args.includes("--name") ? args[args.indexOf("--name") + 1] : "小研 · 寻数星研").trim();
const POST_CHAT = args.includes("--post");
const SHARE = !args.includes("--no-share");
const base = room.startsWith("http") ? room : "https://meet.ffmuc.net/" + room;
const URL_ = base + "#config.startWithAudioMuted=false&config.startWithVideoMuted=true&config.prejoinConfig.enabled=false&config.disableDeepLinking=true&config.enableWelcomePage=false";

fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => { const l = `[${new Date().toISOString().slice(11, 19)}] ${a.join(" ")}`; console.log(l); try { fs.appendFileSync(LOG, l + "\n"); } catch (e) {} };

const state = { q: null, a: "", speaking: false, count: 0, channel: "meeting", name: NAME, ts: 0, hear: null };
const writeState = () => { try { fs.writeFileSync(STATE_FILE, JSON.stringify({ ...state, ts: Date.now() })); } catch (e) {} };

// 听：聊天文字之外再开一路——远端人的语音经 meeting-presence 切段转写，与聊天进同一个 answer 队列。
// 端点没配就显式停在 chat-only（state.hear 会写出来），不假装听懂。
const STT = sttStatus({});
const HEAR = !args.includes("--no-hear") && STT.enabled;
state.hear = { mode: STT.mode, endpoint: STT.endpoint || null, segments: 0, texts: 0, dropped: 0, pending: 0 };
log("hear", HEAR ? "stt+chat via " + STT.endpoint : "chat-only (" + (STT.reason || "disabled by --no-hear") + ")");

const BOARD_CONFIG = (() => {
  try {
    const profiles = JSON.parse(fs.readFileSync(path.join(STAGE_ROOT, "ability", "stage-present", "profiles.json"), "utf8"));
    return profiles.channels.meeting.board;
  } catch (e) { return null; }
})();
if (!BOARD_CONFIG) throw new Error("meeting board config missing in ability/stage-present/profiles.json");

const INIT = `(() => {
  const BOARD = __BOARD__;
  const FORCE_NAME = __NAME__;
  try {
    const _g = Storage.prototype.getItem, _s = Storage.prototype.setItem;
    Storage.prototype.getItem = function (k) { const v = _g.call(this, k); if (k === "features/base/settings") { try { return JSON.stringify(Object.assign(JSON.parse(v || "{}"), { displayName: FORCE_NAME })); } catch (e) {} } return v; };
    Storage.prototype.setItem = function (k, v) { if (k === "features/base/settings") { try { v = JSON.stringify(Object.assign(JSON.parse(v || "{}"), { displayName: FORCE_NAME })); } catch (e) {} } return _s.call(this, k, v); };
  } catch (e) {}
  const AC = window.AudioContext || window.webkitAudioContext;
  const mic = { ctx: null, dest: null, stream: null, playing: false };
  function ensure() {
    if (!mic.ctx) {
      mic.ctx = new AC({ sampleRate: 48000 });
      mic.dest = mic.ctx.createMediaStreamDestination();
      mic.stream = mic.dest.stream;
      mic.ctx.onstatechange = () => {};
    }
    return mic;
  }
  function blackTrack() {
    const c = document.createElement("canvas"); c.width = 640; c.height = 360;
    const x = c.getContext("2d"); x.fillStyle = "#08110f"; x.fillRect(0, 0, 640, 360);
    x.fillStyle = "#2ee6b0"; x.font = "bold 44px 'Microsoft YaHei', sans-serif"; x.fillText("小研 · 寻数星研", 40, 190);
    return c.captureStream(2).getVideoTracks()[0];
  }
  const md = navigator.mediaDevices;
  const proto = MediaDevices.prototype;
  const nativeGUM = proto.getUserMedia;
  const patchedGUM = async function (c = {}) {
    const m = ensure(); const tracks = [];
    if (c.audio) tracks.push(...m.stream.getAudioTracks());
    if (c.video) tracks.push(blackTrack());
    if (tracks.length) return new MediaStream(tracks);
    return nativeGUM ? nativeGUM.call(md, c) : new MediaStream();
  };
  proto.getUserMedia = patchedGUM; md.getUserMedia = patchedGUM;
  const patchedED = async () => ([
    { deviceId: "xiaoyan-mic", kind: "audioinput", label: "小研虚拟麦克风", groupId: "xy" },
    { deviceId: "xiaoyan-spk", kind: "audiooutput", label: "默认扬声器", groupId: "xy" }
  ]);
  proto.enumerateDevices = patchedED; md.enumerateDevices = patchedED;
  window.__mic = mic;
  window.__micPlay = async (dataUrl) => {
    const m = ensure();
    if (m.ctx.state === "suspended") { try { await m.ctx.resume(); } catch (e) {} }
    const ab = await (await fetch(dataUrl)).arrayBuffer();
    const audio = await m.ctx.decodeAudioData(ab);
    return await new Promise((res) => {
      const src = m.ctx.createBufferSource(); src.buffer = audio; src.connect(m.dest);
      mic.playing = true;
      const done = () => { mic.playing = false; res(audio.duration); };
      src.onended = done;
      const to = setTimeout(done, Math.ceil(audio.duration * 1000) + 1000);
      src.start();
      mic._stop = () => { clearTimeout(to); try { src.stop(); } catch (e) {} done(); };
    });
  };
  // 上屏：虚拟屏幕 = 一块 1920x1080 画布，实时画会议看板（slogan + 当前问答）
  const board = { q: null, a: "", speaking: false, count: 0 };
  window.__board = board;
  const patchedGDM = async () => {
    const c = document.createElement("canvas"); c.width = 1920; c.height = 1080;
    const g = c.getContext("2d");
    const F = (w, s) => w + " " + s + "px 'Microsoft YaHei', 'PingFang SC', sans-serif";
    function wrap(text, x, y, maxW, lh) {
      let line = "", yy = y;
      for (const ch of String(text || "")) {
        if (g.measureText(line + ch).width > maxW) { g.fillText(line, x, yy); yy += lh; line = ch; } else line += ch;
      }
      if (line) g.fillText(line, x, yy);
      return yy;
    }
    function draw() {
      g.fillStyle = "#07100f"; g.fillRect(0, 0, 1920, 1080);
      const grd = g.createRadialGradient(300, 100, 50, 300, 100, 900);
      grd.addColorStop(0, "rgba(30,90,80,0.35)"); grd.addColorStop(1, "rgba(7,16,15,0)");
      g.fillStyle = grd; g.fillRect(0, 0, 1920, 1080);
      g.textBaseline = "alphabetic";
      g.fillStyle = "#2ee6b0"; g.font = F(600, 40); g.fillText(BOARD.brand, 104, 168);
      g.font = F(700, 92);
      let sy = 300;
      BOARD.slogan.forEach((line, i) => {
        g.fillStyle = i === BOARD.accentLine ? "#2ee6b0" : "#ffffff";
        g.fillText(line, 104, sy); sy += 110;
      });
      g.fillStyle = "#9fb5b0"; g.font = F(400, 36);
      BOARD.subtitle.forEach((line, i) => g.fillText(line, 104, 606 + i * 54));
      g.font = F(500, 34);
      const chips = BOARD.chips;
      let cx = 104, cy = 730;
      for (const t of chips) {
        const w = g.measureText(t).width + 56;
        if (cx + w > 900) { cx = 104; cy += 68; }
        g.strokeStyle = "rgba(46,230,176,0.5)"; g.lineWidth = 3;
        g.beginPath(); g.roundRect(cx, cy - 46, w, 62, 12); g.stroke();
        g.fillStyle = "#dff7f0"; g.fillText(t, cx + 28, cy - 4);
        cx += w + 22;
      }
      // 右侧问答面板
      g.fillStyle = "rgba(14,26,24,0.92)"; g.strokeStyle = "rgba(46,230,176,0.35)"; g.lineWidth = 3;
      g.beginPath(); g.roundRect(960, 150, 856, 820, 24); g.fill(); g.stroke();
      g.fillStyle = "#2ee6b0"; g.font = F(600, 34); g.fillText("提问", 1000, 220);
      g.fillStyle = "#ffffff"; g.font = F(600, 44);
      const q = board.q ? (board.q.user ? board.q.user + "：" : "") + board.q.text : "等大家来问…";
      let y = wrap(q, 1000, 286, 780, 56);
      g.strokeStyle = "rgba(46,230,176,0.25)"; g.beginPath(); g.moveTo(1000, y + 26); g.lineTo(1780, y + 26); g.stroke();
      g.fillStyle = "#eaf6f3"; g.font = F(500, 44);
      wrap(board.a || "", 1000, y + 96, 780, 62);
      g.fillStyle = board.speaking ? "#ff6b6b" : "rgba(255,255,255,0.4)";
      g.font = F(500, 30); g.fillText(board.speaking ? "● 讲解中" : "○ 在会", 1600, 220);
      g.fillStyle = "rgba(255,255,255,0.35)"; g.font = F(400, 28);
      g.fillText("finddata · 频道 meeting · 共享画布 1920×1080", 104, 1020);
    }
    draw(); const timer = setInterval(draw, 400);
    const st = c.captureStream(5);
    st.getVideoTracks()[0].addEventListener("ended", () => clearInterval(timer));
    return st;
  };
  proto.getDisplayMedia = patchedGDM; md.getDisplayMedia = patchedGDM;
})();`;

const b = await chromium.connectOverCDP("http://127.0.0.1:9222");
const ctx = b.contexts()[0];
// 清掉同一房间残留的旧参会页，避免幽灵参会者
for (const p of ctx.pages()) { if (p.url().includes("meet.ffmuc.net")) { await p.close().catch(() => {}); } }
const page = await ctx.newPage();
await page.setViewportSize({ width: 1280, height: 800 });
// 截远端音轨的脚本必须和 INIT 一起在页面启动前注入：Jitsi 可能在 prejoin 之后就建好 PeerConnection，
// 晚注入会漏掉「会上线的那条 track」，表现为听得见自己却听不见别人。
await page.addInitScript(PAGE_TAP);
await page.addInitScript(INIT.replace("__NAME__", JSON.stringify(NAME)).replace("__BOARD__", JSON.stringify(BOARD_CONFIG)));
await page.goto(URL_, { waitUntil: "domcontentloaded", timeout: 90000 }).catch((e) => log("goto", e.message));
log("opened", URL_.slice(0, 80));

async function enterName() {
  for (let i = 0; i < 40; i++) {
    let inp = null;
    const all = page.locator('input[type="text"], input:not([type])');
    const n = await all.count().catch(() => 0);
    for (let k = 0; k < n; k++) { const c = all.nth(k); if (await c.isVisible().catch(() => false)) { inp = c; break; } }
    if (inp) {
      await inp.fill(NAME);
      const ok = page.locator('button:has-text("OK")').first();
      if (await ok.count()) await ok.click().catch(() => {});
      await inp.press("Enter").catch(() => {});
      log("name set", NAME);
      return true;
    }
    await page.waitForTimeout(500);
  }
  log("name dialog not found");
  return false;
}

async function openChat() {
  const has = () => page.evaluate(() => [...document.querySelectorAll("textarea, [contenteditable='true']")].some((x) => x.offsetParent !== null)).catch(() => false);
  if (await has()) return true;
  const b1 = page.locator('[aria-label="Open chat"]').first();
  if (await b1.count()) await b1.click({ force: true }).catch(() => {});
  await page.waitForTimeout(1000);
  if (await has()) return true;
  await page.locator("body").click({ position: { x: 600, y: 400 } }).catch(() => {});
  await page.keyboard.press("c"); // Jitsi 快捷键：聊天
  await page.waitForTimeout(1200);
  return await has();
}

async function readChat() {
  return await page.evaluate(() => [...document.querySelectorAll(".chatmessage")].map((n) => {
    const local = /(^|\s)local(\s|$)/.test(n.className);
    const dn = n.querySelector(".display-name");
    const um = n.querySelector(".usermessage");
    const ts = n.querySelector(".timestamp");
    let text = "";
    if (um) { const c = um.cloneNode(true); c.querySelectorAll(".sr-only, .timestamp").forEach((x) => x.remove()); text = (c.textContent || "").trim(); }
    return { local, name: dn ? dn.textContent.trim() : "", text, ts: ts ? ts.textContent.trim() : "" };
  })).catch(() => []);
}
const keyOf = (m) => m.ts + "|" + m.name + "|" + m.text;

async function postChat(text) {
  if (!POST_CHAT) return;
  try {
    const box = page.locator('textarea[placeholder="Type a message"]').first();
    if (await box.count() && await box.isVisible().catch(() => false)) { await box.click(); await box.type(text, { delay: 5 }); await page.keyboard.press("Enter"); log("posted to chat"); }
  } catch (e) { log("postChat", e.message); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (pr, ms, fb) => Promise.race([pr.catch((e) => { log("eval err", e.message); return fb; }), sleep(ms).then(() => fb)]);

async function speak(text) {
  const key = cacheKey(text, VOICE);
  let file = path.join(CACHE, key);
  if (!fs.existsSync(file)) {
    log("tts synth", text.length, "字");
    const r = await synth(text, VOICE, CACHE).catch((e) => { log("tts err", e.message); return null; });
    if (!r) { log("tts failed"); return 0; }
    file = r.audioFilePath;
    log("tts ok", path.basename(file));
  }
  const b64 = fs.readFileSync(file).toString("base64");
  state.speaking = true; writeState();
  // 只下发播放指令，不等回包：播放时长用字数估，进程内计时，页面卡住也不拖死队列
  await withTimeout(page.evaluate(({ a, url }) => {
    window.__board.speaking = true; window.__board.a = a;
    Promise.resolve(window.__micPlay(url)).catch(() => {});
    return true;
  }, { a: text, url: "data:audio/mpeg;base64," + b64 }), 5000, false);
  const durMs = Math.ceil((text.length / 4.2 + 1.2) * 1000);
  await sleep(durMs);
  state.speaking = false; writeState();
  withTimeout(page.evaluate(() => { window.__board.speaking = false; }), 3000, null);
  return durMs / 1000;
}

async function ensureSharing() {
  if (!SHARE) return;
  try {
    const s = page.locator('[aria-label="Start sharing your screen"]').first();
    if (await s.count() && await s.isVisible().catch(() => false)) {
      await s.click().catch(() => {});
      await page.waitForTimeout(1500);
      log("share clicked");
    }
  } catch (e) { log("share", e.message); }
}

await enterName();
await page.waitForTimeout(2500);
// 若系统把麦克风置为静音，主动点一下「Unmute microphone」
async function ensureUnmuted() {
  for (let i = 0; i < 8; i++) {
    const muted = await page.locator('[aria-label="Unmute microphone"]').count().catch(() => 0);
    if (!muted) break;
    await page.locator("body").click({ position: { x: 600, y: 400 } }).catch(() => {});
    await page.keyboard.press("m"); // Jitsi 快捷键：切换麦克风
    log("unmute key m");
    await page.waitForTimeout(2000);
  }
  const st = await page.evaluate(() => ({ ctx: window.__mic && window.__mic.ctx && window.__mic.ctx.state })).catch(() => ({}));
  log("mic", JSON.stringify(st));
}
await ensureUnmuted();
await openChat();
await ensureSharing();
{
  const m = await page.evaluate(() => { try { return APP.conference.listMembers().map((x) => x.displayName || x.id); } catch (e) { return String(e); } });
  log("members", JSON.stringify(m));
}

let seen = new Set();
{
  const init = await readChat();
  for (const m of init) seen.add(keyOf(m));
  log("chat init", init.length);
}

const queue = [];
let busy = false;
// 同一答案冷却（90s）：语音会被 VAD 切成多段、同一句话可能转成多个片段；没有这道闸 24s 的回答会被连讲几遍。
const guard = createAnswerGuard({ cooldownMs: 90_000 });
async function drain() {
  if (busy) return; busy = true;
  try {
  while (queue.length) {
    const item = queue.shift();
    const r = answer(item.text, item.user, "meeting");
    if (!guard.allow(r)) { log("repeat skipped", r.id, "|", item.text.slice(0, 30)); continue; }
    log("Q:", item.user, "|", item.text);
    state.q = { user: item.user, text: item.text };
    state.a = ""; writeState();
    await page.evaluate((q) => { window.__board.q = q; window.__board.a = ""; }, state.q).catch(() => {});
    const speech = (r && r.speech || "").trim();
    log("A:", speech.slice(0, 60), "| id=", r && r.id, "v", r && r.version);
    state.a = speech; state.count = (state.count || 0) + 1; writeState();
    if (POST_CHAT) await postChat(speech);
    const dur = await speak(speech);
    log("spoke", dur);
  }
  } catch (e) { log("drain err", e && e.message); }
  busy = false;
}

setInterval(async () => {
  try {
    const msgs = await readChat();
    for (const m of msgs) {
      const k = keyOf(m);
      if (seen.has(k)) continue;
      seen.add(k);
      if (m.local) continue;            // 自己发的（或上一轮回答回帖）不回答
      if (!m.text) continue;
      queue.push({ user: m.name || "参会者", text: m.text });
    }
    await drain();
  } catch (e) { /* page may be navigating */ }
}, 1500);

// ── 听：远端语音 → 分段 → WAV → 转写 → 同一个 queue ─────────────────────────
// 为什么不在页面里转写：页面里只有 MediaStream，编码成 webm 会被上游 400 并让共享音频账号退轮转一分钟。
// 所以页面只降采样交 Int16 帧，切段与 WAV 封装在这里做（与 LiveKit 通道同一份 segmenter）。
if (HEAR) {
  const segmenter = createSegmenter();
  let lastText = "";
  let lastAt = 0;
  let busy = 0;

  const timer = setInterval(async () => {
    if (busy) return;
    busy = 1;
    try {
      const batch = await page.evaluate(() => (window.__hearDrain ? window.__hearDrain() : []));
      for (const arr of batch) {
        const seg = segmenter.push(Int16Array.from(arr));
        if (!seg) continue;
        state.hear.segments++;
        // 并发上限 2：转写比说话慢很多，堆太多会把内存与上游配额一起吃掉
        while (state.hear.pending >= 2) await sleep(120);
        state.hear.pending = (state.hear.pending || 0) + 1;
        transcribe(seg.wav, {}).then((r) => {
          if (!r.ok) {
            state.hear.dropped++;
            log("hear drop", r.reason, seg.durationMs + "ms");
            return;
          }
          const text = r.text.trim();
          // 同一句话在相邻段重复出现（VAD 在句中切了两刀）：只认第一段，避免答两遍
          const now = Date.now();
          if (text === lastText && now - lastAt < 8000) return;
          lastText = text; lastAt = now;
          state.hear.texts++;
          log("hear:", text.slice(0, 40), `(${seg.durationMs}ms)`);
          queue.push({ user: "参会者（语音）", text });
          drain();
        }).catch((e) => { state.hear.dropped++; log("hear err", e && e.message); })
          .finally(() => { state.hear.pending--; });
      }
      writeState();
    } catch (e) { /* 页面跳转期间 evaluate 会失败，下一轮继续 */ }
    busy = 0;
  }, 250);

  // 进程收尾：把缓冲里最后半句也切出来，别让人说完的话掉在地上
  const shutdown = () => {
    clearInterval(timer);
    try { const last = segmenter.flush(); if (last) state.hear.segments++; } catch (e) {}
    writeState();
  };
  process.on("SIGINT", () => { shutdown(); process.exit(0); });
  process.on("SIGTERM", () => { shutdown(); process.exit(0); });
  log("hear loop started (16k mono, silence=700ms, minSpeech=300ms)");
}

log("meet agent running as", NAME, "room", base, "| hear:", state.hear.mode);
setInterval(() => { writeState(); }, 5000);
