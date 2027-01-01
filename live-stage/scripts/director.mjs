// 舞台导演：由主播的 [[intent:verb:arg]] 触发，用 OBS WebSocket 控制画面
// 用法: node director.mjs <verb> [arg]
//   web <pageKey|url>  切到 web 场景并把浏览器源指向该地址
//   browse <script>    切到 browser 场景，并在真实 Chrome 里执行 scripts.json 的脚本
//   video <id|stop>    放映片库里的一段片子（video 场景 + VideoPlayer 浏览器源）；无参数/stop 只停播不切场景
//   qr                 切到 qr 场景（入场二维码）
//   stage              切回字幕舞台 (demo)
//   host               切到主播位 (host)
//   scene <name>       直接切到某个 OBS 场景
//   shot <file>        对当前场景截图
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// 分层仓：pages.json / browse.mjs 按代码树（本文件同级）解析；截图落运行态根 LIVE_STAGE_ROOT/out。
const HERE = path.dirname(fileURLToPath(import.meta.url));   // live-stage/scripts
const STAGE_ROOT = path.resolve(HERE, "..");
const RUN_ROOT = process.env.LIVE_STAGE_ROOT || STAGE_ROOT;
const OUT = path.join(RUN_ROOT, "out");
const DEFAULT_SHOT = path.join(OUT, "director.png");
const BROWSE = path.join(HERE, "browse.mjs");

const PASSWORD = process.env.OBS_PASSWORD || "finddata-live-2026";
const PAGES_FILE = path.join(HERE, "pages.json");
const VIDEOS_FILE = path.join(RUN_ROOT, "videos", "videos.json");   // 片库登记 + 片源文件，切场景前先校验
const [verb, arg] = process.argv.slice(2);

let pages = {};
try { pages = JSON.parse(fs.readFileSync(PAGES_FILE, "utf8")); } catch (e) { pages = {}; }

const ws = new WebSocket("ws://127.0.0.1:4455");
let seq = 0;
const pending = new Map();
const sha = (s) => crypto.createHash("sha256").update(s).digest("base64");
const call = (method, params = {}, ms = 20000) =>
  new Promise((res, rej) => {
    const id = `r${++seq}`;
    const t = setTimeout(() => { pending.delete(id); rej(new Error("timeout " + method)); }, ms);
    pending.set(id, { res, rej, t });
    ws.send(JSON.stringify({ op: 6, d: { requestType: method, requestId: id, requestData: params } }));
  });

ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.op === 0) {
    const { rpcVersion, authentication } = m.d;
    const ident = { rpcVersion };
    if (authentication) ident.authentication = sha(sha(PASSWORD + authentication.salt) + authentication.challenge);
    ws.send(JSON.stringify({ op: 1, d: ident }));
  } else if (m.op === 2) {
    run().then(() => ws.close()).catch((e) => { console.log("ERR " + e.message); ws.close(); });
  } else if (m.op === 7) {
    const { requestId, requestStatus, responseData } = m.d;
    const p = pending.get(requestId); if (!p) return;
    pending.delete(requestId); clearTimeout(p.t);
    if (requestStatus.result) p.res(responseData || {});
    else p.rej(new Error(requestStatus.code + " " + requestStatus.comment));
  }
});
ws.addEventListener("error", (e) => { console.log("ws error " + (e.message || e.type)); process.exit(3); });

async function run() {
  if (verb === "web") {
    const url = pages[arg] || arg || pages.home;
    await call("SetInputSettings", { inputName: "WebBrowser", inputSettings: { url, width: 1080, height: 1920, fps: 30 }, overlay: true });
    await call("SetCurrentProgramScene", { sceneName: "web" });
    console.log("web -> " + url);
  } else if (verb === "browse") {
    // 先切到 browser 场景（浏览器实时画面），再在真实 Chrome 里执行操作
    await call("SetCurrentProgramScene", { sceneName: "browser" });
    const r = spawnSync("node", [BROWSE, arg || "home"], { encoding: "utf8", timeout: 100000 });
    console.log("browse " + arg + " -> " + (r.stdout || "").trim().slice(0, 300) + " " + (r.stderr || "").trim().slice(0, 200));
    if (r.status !== 0) {                      // 浏览器不可用 / 页面打不开 / 被拦：绝不把空白页留在直播画面里
      await call("SetCurrentProgramScene", { sceneName: "demo" });
      console.log("fallback -> stage (browse " + arg + " exit=" + r.status + ")");
    }
  } else if (verb === "video") {
    if (!arg || arg === "stop") {
      try { await call("SetInputSettings", { inputName: "VideoPlayer", inputSettings: { url: "about:blank" }, overlay: true }); } catch (e) { console.log("video stop skip " + e.message); }
      console.log("video -> stop");
    } else {
      // 放片前先校验片库登记与片源文件：不存在/未登记的 id 绝不切到空片场（退出码非 0，brain 会收回舞台）
      let items = {};
      try { items = JSON.parse(fs.readFileSync(VIDEOS_FILE, "utf8")).items || {}; } catch (e) { items = {}; }
      const meta = items[arg];
      const vfile = meta && meta.file ? path.join(RUN_ROOT, "videos", String(meta.file)) : "";
      if (!meta || !vfile || !fs.existsSync(vfile)) {
        console.log("video missing: " + arg + (meta ? " file=" + meta.file : " (未在 videos.json 登记)"));
        process.exitCode = 2;
        return;
      }
      const url = `http://127.0.0.1:8787/video.html?id=${encodeURIComponent(arg)}&t=${Date.now()}`;
      await call("SetInputSettings", { inputName: "VideoPlayer", inputSettings: { url, width: 1080, height: 1920, fps: 30 }, overlay: true });
      await call("SetCurrentProgramScene", { sceneName: "video" });
      console.log("video -> " + arg + " " + url);
    }
  } else if (verb === "layout") {
    // 切安全区布局（不动 OBS：三个直播页 1 秒内自己重排）
    const r = await fetch("http://127.0.0.1:8787/api/layout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(arg ? { preset: arg } : {}),
    });
    const j = await r.json();
    console.log("layout -> " + JSON.stringify(j));
  } else if (verb === "qr") {
    await call("SetCurrentProgramScene", { sceneName: "qr" });
    console.log("scene -> qr");
  } else if (verb === "stage") {
    try { await call("SetInputSettings", { inputName: "VideoPlayer", inputSettings: { url: "about:blank" }, overlay: true }); } catch (e) {}
    await call("SetCurrentProgramScene", { sceneName: "demo" });
    console.log("scene -> demo (字幕舞台)");
  } else if (verb === "host") {
    await call("SetCurrentProgramScene", { sceneName: "host" });
    console.log("scene -> host");
  } else if (verb === "scene") {
    await call("SetCurrentProgramScene", { sceneName: arg });
    console.log("scene -> " + arg);
  } else if (verb === "shot") {
    const sc = await call("GetSceneList");
    await call("SaveSourceScreenshot", { sourceName: sc.currentProgramSceneName, imageFormat: "png", imageFilePath: arg || DEFAULT_SHOT, width: 540, height: 960 });
    console.log("shot " + sc.currentProgramSceneName + " -> " + (arg || DEFAULT_SHOT));
  } else {
    console.log("unknown verb: " + verb);
  }
}
