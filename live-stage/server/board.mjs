// 小研 · 语料看板（live-stage intro-corpus board）
// 单文件 Node HTTP 服务：读/改 content/ 的语料，走 lint 门禁 + 版本快照 + 语音预生成。
// 仓内版：根目录相对 server/.. 解析（LIVE_STAGE_ROOT 覆盖运行态根）；用法: node live-stage/server/board.mjs（BOARD_PORT 默认 8788, 监听 0.0.0.0）
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const ROOT = process.env.LIVE_STAGE_ROOT || STAGE;
const CONTENT = process.env.LIVE_CONTENT || path.join(ROOT, "content");
const PORT = Number(process.env.BOARD_PORT || 8788);
const HOST = process.env.BOARD_HOST || "0.0.0.0";
const FOLLOWUPS = process.env.LIVE_FOLLOWUPS || path.join(ROOT, "followups.jsonl");
const NODE = process.execPath;
const NO_PREGEN = process.env.BOARD_NO_PREGEN === "1";

const CORPORA = path.join(CONTENT, "corpora");
const ACTIVE_PATH = path.join(CONTENT, "active.json");
const RECIPES_PATH = path.join(CONTENT, "recipes.json");
const SCENES_DIR = path.join(CONTENT, "scenes");
const CHANGELOG = path.join(CONTENT, "CHANGELOG.md");
const TTS_CACHE = path.join(ROOT, "cache", "tts");
const BOARD_HTML = [path.join(STAGE, "pages", "board.html"), path.join(ROOT, "board.html"), path.join(STAGE, "board.html")].find((p) => fs.existsSync(p)) || path.join(STAGE, "pages", "board.html");
const LINT = [path.join(STAGE, "scripts", "lint.mjs"), path.join(ROOT, "lint.mjs")].find((p) => fs.existsSync(p)) || path.join(STAGE, "scripts", "lint.mjs");
const PREGEN = [path.join(STAGE, "scripts", "pregen.mjs"), path.join(ROOT, "pregen.mjs")].find((p) => fs.existsSync(p)) || path.join(STAGE, "scripts", "pregen.mjs");

const readText = (p) => fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
const readJson = (p) => JSON.parse(readText(p));
const writeJson = (p, obj) => fs.writeFileSync(p, JSON.stringify(obj, null, 2) + "\n", "utf8");
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }); // YYYY-MM-DD

function bump(ver, level) {
  const m = String(ver || "1.0.0").match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return "1.1.0";
  let [ma, mi, pa] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (level === "major") { ma++; mi = 0; pa = 0; }
  else if (level === "minor") { mi++; pa = 0; }
  else pa++;
  return `${ma}.${mi}.${pa}`;
}
function baseName(file) {
  return file.replace(/\.json$/, "").replace(/(?:[.-]v?)\d+(?:\.\d+)*$/, "");
}
function activeScenes() { return readJson(ACTIVE_PATH); }
function listCorpora() {
  return fs.readdirSync(CORPORA).filter((f) => f.endsWith(".json")).sort().map((file) => {
    try {
      const c = readJson(path.join(CORPORA, file));
      return { file, corpus: c.corpus, scene: c.scene, version: c.version, updatedAt: c.updatedAt || null, count: (c.items || []).length };
    } catch (e) { return { file, error: String(e.message || e) }; }
  });
}
function readFollowups() {
  if (!fs.existsSync(FOLLOWUPS)) return [];
  return readText(FOLLOWUPS).split(/\r?\n/).filter(Boolean).map((l, i) => { try { return JSON.parse(l); } catch { return { no: i + 1, text: l }; } });
}
function writeFollowups(list) {
  fs.writeFileSync(FOLLOWUPS, list.map((x) => JSON.stringify(x)).join("\n") + (list.length ? "\n" : ""), "utf8");
}
function ttsCount() {
  try { return fs.readdirSync(TTS_CACHE).filter((f) => f.endsWith(".mp3")).length; } catch { return 0; }
}
function lint(scene) {
  const r = spawnSync(NODE, [LINT, scene], {
    cwd: STAGE, encoding: "utf8", timeout: 20000,
    env: { ...process.env, LIVE_STAGE_ROOT: ROOT, LIVE_CONTENT: CONTENT, LIVE_FOLLOWUPS: FOLLOWUPS },
  });
  const out = ((r.stdout || "") + (r.stderr || "")).trim();
  return { ok: r.status === 0, out };
}

// ---- 语音预生成（后台） ----
let pregenState = { running: false, startedAt: 0, finishedAt: 0, tail: "", ok: null };
function startPregen() {
  if (NO_PREGEN) { pregenState = { running: false, startedAt: Date.now(), finishedAt: Date.now(), tail: "pregen skipped (test)", ok: true }; return; }
  if (pregenState.running) return;
  pregenState = { running: true, startedAt: Date.now(), finishedAt: 0, tail: "", ok: null };
  try {
    const out = fs.openSync(path.join(ROOT, "out", "board-pregen.log"), "a");
    const child = spawn(NODE, [PREGEN], {
      cwd: STAGE, stdio: ["ignore", out, out],
      env: { ...process.env, LIVE_STAGE_ROOT: ROOT, LIVE_CONTENT: CONTENT },
    });
    child.on("exit", (code) => { pregenState.running = false; pregenState.finishedAt = Date.now(); pregenState.ok = code === 0; });
    child.on("error", (e) => { pregenState.running = false; pregenState.finishedAt = Date.now(); pregenState.ok = false; pregenState.tail = String(e.message || e); });
  } catch (e) {
    pregenState.running = false; pregenState.finishedAt = Date.now(); pregenState.ok = false; pregenState.tail = String(e.message || e);
  }
}

function normItem(raw, fallbackId) {
  const s = (v) => String(v == null ? "" : v).trim();
  const arr = (v) => (Array.isArray(v) ? v : String(v || "").split(/[\n,，、]/)).map((x) => String(x).trim()).filter(Boolean);
  const m = raw.match || {};
  const it = {
    id: s(raw.id) || fallbackId || "",
    cat: s(raw.cat) || "capability",
    tier: s(raw.tier) === "core" ? "core" : "normal",
    body: s(raw.body),
    match: { k: arr(m.k), ent: arr(m.ent), not: arr(m.not) },
  };
  if (s(raw.hook)) it.hook = s(raw.hook);
  if (s(raw.cta)) it.cta = s(raw.cta);
  if (s(raw.bodyFull)) it.bodyFull = s(raw.bodyFull);
  if (s(raw.intent)) it.intent = s(raw.intent);
  // 保留原条目里我们没展示的字段（如 demo）
  for (const k of Object.keys(raw)) {
    if (["id", "cat", "tier", "hook", "body", "bodyFull", "cta", "match", "intent"].includes(k)) continue;
    if (raw[k] !== undefined && raw[k] !== null && raw[k] !== "") it[k] = raw[k];
  }
  return it;
}

function saveItem(payload) {
  // payload: { scene, mode, id, item, followupNo? }
  const scene = payload.scene === "hall" ? "hall" : "live";
  const mode = payload.mode === "create" ? "create" : "update";
  const active0 = activeScenes();
  const curFile = active0[scene];
  if (!curFile) return { ok: false, error: "no active file for scene " + scene };
  const curPath = path.join(CORPORA, curFile);
  const corpus = readJson(curPath);
  const origActiveRaw = readText(ACTIVE_PATH);
  const items = corpus.items.slice();
  const item = normItem(payload.item || {}, undefined);
  if (!item.id) return { ok: false, error: "id 不能为空" };
  if (!item.body) return { ok: false, error: "body 不能为空" };
  let level = "patch";
  if (mode === "create") {
    if (items.some((x) => x.id === item.id)) return { ok: false, error: "id 已存在: " + item.id };
    items.push(item);
    level = "minor";
  } else {
    const idx = items.findIndex((x) => x.id === (payload.origId || item.id));
    if (idx < 0) return { ok: false, error: "找不到条目 " + (payload.origId || item.id) };
    const old = items[idx];
    if (item.id !== old.id && items.some((x) => x.id === item.id)) return { ok: false, error: "新 id 已存在: " + item.id };
    // 只改措辞 → patch；改 match/cat/tier → minor
    const structural = old.cat !== item.cat || (old.tier || "normal") !== item.tier
      || JSON.stringify(old.match || {}) !== JSON.stringify(item.match || {})
      || (old.intent || "") !== (item.intent || "")
      || old.id !== item.id;
    if (structural) level = "minor";
    items[idx] = item;
  }
  const nextVer = bump(corpus.version, level);
  const next = { ...corpus, version: nextVer, updatedAt: today(), items };
  const base = baseName(curFile);
  const nextFile = `${base}-v${nextVer}.json`;
  if (nextFile === curFile) return { ok: false, error: "版本号没有变化，无法快照" };
  const nextPath = path.join(CORPORA, nextFile);
  writeJson(nextPath, next);
  // 切换 active；直播语料被 meeting 复用（active.meeting === 旧 live 文件）时一起跟随
  const active1 = { ...active0, [scene]: nextFile };
  if (scene === "live" && active0.meeting === curFile) active1.meeting = nextFile;
  writeJson(ACTIVE_PATH, active1);
  const lintRes = lint(scene);
  if (!lintRes.ok) {
    // 回滚
    try { fs.unlinkSync(nextPath); } catch {}
    fs.writeFileSync(ACTIVE_PATH, origActiveRaw, "utf8");
    return { ok: false, error: "lint 未通过，已回滚", lint: lintRes.out };
  }
  // CHANGELOG
  try {
    const note = mode === "create" ? `新增条目 ${item.id}（来自${payload.followupNo ? "待补 #" + payload.followupNo : "看板"}）` : `修改条目 ${item.id}（${level}）`;
    fs.appendFileSync(CHANGELOG, `\n## ${scene} v${nextVer} — ${today()}\n- ${note}\n`, "utf8");
  } catch {}
  // 待补回流：从 followups 移除
  if (payload.followupNo != null) {
    const list = readFollowups().filter((x) => Number(x.no) !== Number(payload.followupNo));
    writeFollowups(list);
  }
  startPregen();
  return { ok: true, version: nextVer, file: nextFile, lint: lintRes.out, pregen: !NO_PREGEN };
}

function switchVersion(payload) {
  const scene = payload.scene === "hall" ? "hall" : "live";
  const file = String(payload.file || "");
  if (!fs.existsSync(path.join(CORPORA, file))) return { ok: false, error: "文件不存在: " + file };
  if (scene === "live") {
    const c = readJson(path.join(CORPORA, file));
    if (c.corpus && c.corpus !== "live") return { ok: false, error: "不是直播语料: " + file + " (" + c.corpus + ")" };
  }
  const active0 = activeScenes();
  const old = active0[scene];
  active0[scene] = file;
  if (scene === "live" && active0.meeting === old) active0.meeting = file;
  writeJson(ACTIVE_PATH, active0);
  const l = lint(scene);
  if (!l.ok) { active0[scene] = old; if (scene === "live" && active0.meeting === file) active0.meeting = old; writeJson(ACTIVE_PATH, active0); return { ok: false, error: "lint 未通过，未切换", lint: l.out }; }
  return { ok: true, scene, file, lint: l.out };
}

function dismissFollowup(payload) {
  const list = readFollowups().filter((x) => Number(x.no) !== Number(payload.no));
  if (!payload.no) return { ok: false, error: "缺 no" };
  writeFollowups(list);
  return { ok: true, count: list.length };
}

function state() {
  const active = activeScenes();
  const corpora = listCorpora();
  const load = (file) => { try { return readJson(path.join(CORPORA, file)); } catch { return null; } };
  const liveActive = active.live ? load(active.live) : null;
  const hallActive = active.hall ? load(active.hall) : null;
  let recipes = { version: "", recipes: {} };
  try { recipes = readJson(RECIPES_PATH); } catch {}
  const scenes = {};
  for (const f of ["meeting.json", "hall.json"]) { try { scenes[f.replace(".json", "")] = readJson(path.join(SCENES_DIR, f)); } catch {} }
  let changelog = ""; try { changelog = readText(CHANGELOG); } catch {}
  return {
    ok: true, now: new Date().toISOString(),
    active, corpora,
    live: liveActive, hall: hallActive,
    recipes, scenes,
    followups: readFollowups(),
    tts: ttsCount(),
    changelog,
    pregen: pregenState,
    lintLive: null,
  };
}

function send(res, code, body, type) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  res.writeHead(code, { "content-type": type || "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(buf);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ""; let n = 0;
    req.on("data", (c) => { n += c.length; if (n > 2_000_000) { reject(new Error("body too large")); req.destroy(); return; } data += c; });
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(new Error("bad json: " + e.message)); } });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;
    if (req.method === "GET" && (p === "/" || p === "/board" || p === "/index.html")) {
      return send(res, 200, fs.readFileSync(BOARD_HTML), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && p === "/api/state") return send(res, 200, JSON.stringify(state()));
    if (req.method === "GET" && p === "/api/lint") {
      const scene = url.searchParams.get("scene") === "hall" ? "hall" : "live";
      const l = lint(scene);
      return send(res, 200, JSON.stringify({ ok: l.ok, out: l.out }));
    }
    if (req.method === "POST" && p === "/api/item") { const b = await readBody(req); return send(res, 200, JSON.stringify(saveItem(b))); }
    if (req.method === "POST" && p === "/api/switch") { const b = await readBody(req); return send(res, 200, JSON.stringify(switchVersion(b))); }
    if (req.method === "POST" && p === "/api/followup/dismiss") { const b = await readBody(req); return send(res, 200, JSON.stringify(dismissFollowup(b))); }
    if (req.method === "POST" && p === "/api/pregen") { startPregen(); return send(res, 200, JSON.stringify({ ok: true })); }
    if (req.method === "GET" && p === "/api/pregen-state") return send(res, 200, JSON.stringify(pregenState));
    return send(res, 404, JSON.stringify({ ok: false, error: "not found" }));
  } catch (e) {
    return send(res, 500, JSON.stringify({ ok: false, error: String(e && e.message || e) }));
  }
});
server.listen(PORT, HOST, () => console.log(`board on http://${HOST}:${PORT} content=${CONTENT}`));
