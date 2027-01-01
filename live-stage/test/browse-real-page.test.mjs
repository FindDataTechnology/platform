// 验收 S-live-browse-real-page（live-stage/scripts/browse.mjs + director.mjs + server/caster.mjs + pages/cast.html + brain.mjs）
// A1 命中 browse 意图 → OBS 切 browser 场景，真实 Chrome 打开栏目并滚动，实时画面经 cast 页上屏
// A2 浏览器不可用 / 目标页打不开 → 明确回退字幕舞台并如实说明，不把空白页当成已上屏
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const INTRO = path.join(STAGE, "server", "intro.mjs");
const SERVER = path.join(STAGE, "server", "server.mjs");
const CASTER = path.join(STAGE, "server", "caster.mjs");
const BRAIN = path.join(STAGE, "server", "brain.mjs");
const BROWSE = path.join(STAGE, "scripts", "browse.mjs");
const DIRECTOR = path.join(STAGE, "scripts", "director.mjs");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 清理临时目录：Chrome 子进程刚被 kill 时还在收尾写盘，直接 rmSync 会偶发 ENOTEMPTY，重试即可。
async function rmTemp(dir) {
  for (let i = 0; i < 12; i++) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (e) { await sleep(120); }
  }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
}
const freePort = () =>
  new Promise((res, rej) => {
    const s = net.createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
  });
async function waitFor(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(120);
  }
  throw new Error("timeout waiting for " + label);
}

function startFixtureSite() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/long") {
        const rows = Array.from({ length: 40 }, (_, i) => `<p style="height:120px;font-size:28px">第 ${i + 1} 段 · 真实页面滚动验收</p>`).join("");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><head><title>Fixture Column</title></head><body style="margin:0"><h1>真实栏目 · Fixture</h1>${rows}</body></html>`);
        return;
      }
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

async function launchChrome(root) {
  const cdp = await freePort();
  const chrome = spawn(CHROME, [
    "--headless=new", `--remote-debugging-port=${cdp}`, `--user-data-dir=${path.join(root, "chrome")}`,
    "--no-first-run", "--no-default-browser-check", "--window-size=1080,1920", "about:blank",
  ], { stdio: "ignore" });
  try {
    await waitFor(async () => {
      try { return (await fetch(`http://127.0.0.1:${cdp}/json/version`)).ok; } catch (e) { return false; }
    }, 60000, "chrome cdp");
  } catch (e) {
    // 超时必须回收 Chrome，否则子进程句柄会挂住 node --test worker，拖到整个 run-node 超时。
    try { chrome.kill("SIGKILL"); } catch (e2) {}
    throw e;
  }
  return { chrome, cdp };
}

// 注意：必须异步起子进程——spawnSync 会堵死本进程事件循环，fixture 站点（同进程 HTTP）就无法回响应
function runBrowse(cdpPort, scriptsFile, name, root) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BROWSE, name], {
      cwd: os.tmpdir(),
      env: { ...process.env, CDP_PORT: String(cdpPort), LIVE_STAGE_ROOT: root, LIVE_BROWSE_SCRIPTS: scriptsFile },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch (e) {} }, 40000);
    p.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

test("A1 命中 browse:showcase → 真 Chrome 打开栏目并滚动，caster 画面经 cast.html 上屏", { timeout: 120000 }, async (t) => {
  // 真语料命中意图与脚本清单
  const { answer } = await import(pathToFileURL(INTRO).href);
  const hit = answer("看板数据长什么样", "观众", "live");
  assert.equal(hit.intent, "browse:showcase");
  const realScripts = JSON.parse(fs.readFileSync(path.join(STAGE, "scripts", "scripts.json"), "utf8"));
  assert.ok(Array.isArray(realScripts.showcase) && realScripts.showcase.some((s) => s.goto && String(s.goto).includes("/showcase/")));
  assert.ok(realScripts.showcase.some((s) => s.scroll > 0));
  const brainSrc = fs.readFileSync(BRAIN, "utf8");
  assert.match(brainSrc, /SCENE_OF = \{ browse: "browser"/);
  assert.match(brainSrc, /spawn\("node", \[DIRECTOR, "browse", arg\]/);
  const castHtml = fs.readFileSync(path.join(STAGE, "pages", "cast.html"), "utf8");
  assert.match(castHtml, /img\.src = "\/cast\.jpg\?t=" \+ Date\.now\(\)/);
  assert.match(castHtml, /setInterval\([\s\S]*?400/);
  const dirSrc = fs.readFileSync(DIRECTOR, "utf8");
  assert.match(dirSrc, /verb === "browse"[\s\S]*?SetCurrentProgramScene", \{ sceneName: "browser" \}/);
  assert.match(dirSrc, /spawnSync\("node", \[BROWSE, arg \|\| "home"\]/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-browse-"));
  const site = await startFixtureSite();
  const scriptsFile = path.join(root, "browse-scripts.json");
  fs.writeFileSync(scriptsFile, JSON.stringify({
    fixture: [
      { goto: `http://127.0.0.1:${site.port}/long` },
      { wait: 300 },
      { scroll: 800 },
      { wait: 400 },
      { shot: "browse-fixture.png" },
    ],
  }));
  if (!fs.existsSync(CHROME)) {
    site.srv.close();
    fs.rmSync(root, { recursive: true, force: true });
    return;
  }
  const { chrome, cdp } = await launchChrome(root);
  const castProc = spawn(process.execPath, [CASTER], {
    env: { ...process.env, LIVE_STAGE_ROOT: root, CDP_PORT: String(cdp) }, stdio: ["ignore", "pipe", "pipe"],
  });
  let castOut = "";
  castProc.stdout.on("data", (d) => { castOut += d; });
  const srvPort = await freePort();
  const srv = spawn(process.execPath, [SERVER], {
    env: { ...process.env, LIVE_STAGE_ROOT: root, STAGE_PORT: String(srvPort) }, stdio: "ignore",
  });
  t.after(async () => {
    chrome.kill("SIGKILL");
    castProc.kill("SIGKILL");
    srv.kill("SIGKILL");
    site.srv.close();
    await sleep(150);
    await rmTemp(root);
  });

  await waitFor(() => fs.existsSync(path.join(root, "out", "cast.jpg")), 8000, "caster first frame");
  const r = await runBrowse(cdp, scriptsFile, "fixture", root);
  assert.equal(r.status, 0, `browse exit=${r.status} stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stdout, /BROWSE fixture ::.*goto http:\/\/127\.0\.0\.1:\d+\/long.*scroll 800.*shot browse-fixture\.png/);
  const shot = path.join(root, "out", "browse-fixture.png");
  assert.ok(fs.existsSync(shot) && fs.statSync(shot).size > 2000, "browse 应产出真实截图");

  // 页面真的滚动了，且 caster 把新页面帧写进 cast.jpg / cast.json
  const { chromium } = await import("playwright");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const page = browser.contexts()[0].pages()[0];
  const nav = await page.evaluate(() => ({ url: location.href, y: window.scrollY, h: document.body.scrollHeight }));
  assert.match(nav.url, /\/long$/);
  assert.ok(nav.y > 300, `真实页面应已滚动，scrollY=${nav.y}`);
  assert.ok(nav.h > nav.y);
  await waitFor(async () => {
    const f = path.join(root, "out", "cast.json");
    if (!fs.existsSync(f)) return false;
    try {
      const j = JSON.parse(fs.readFileSync(f, "utf8"));
      return j.url && j.url.includes("/long") && j.frames > 0;
    } catch (e) { return false; }
  }, 6000, "cast.json updated with fixture url");
  assert.match(castOut, /connected; page=/);
  assert.match(castOut, /screencast started/);

  // 实时画面经服务器 cast 面上屏：cast.html / cast.jpg / cast.json 均可用
  const html = await fetch(`http://127.0.0.1:${srvPort}/cast.html`);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /LIVE · AI 正在操作浏览器/);
  const frame = await fetch(`http://127.0.0.1:${srvPort}/cast.jpg`);
  assert.equal(frame.status, 200);
  assert.equal(frame.headers.get("content-type"), "image/jpeg");
  const buf = Buffer.from(await frame.arrayBuffer());
  assert.ok(buf.length > 1000 && buf[0] === 0xff && buf[1] === 0xd8, "cast.jpg 应是真实 JPEG 帧");
  const cj = await (await fetch(`http://127.0.0.1:${srvPort}/cast.json`)).json();
  assert.match(cj.url, /\/long$/);
  assert.ok(cj.frames > 0);
  await Promise.race([browser.close().catch(() => {}), sleep(3000)]);
});

test("A2 浏览器不可用/目标页打不开：非零退出，brain 回字幕舞台并如实说明", { timeout: 120000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-browse-fail-"));
  const scriptsFile = path.join(root, "browse-scripts.json");
  fs.writeFileSync(scriptsFile, JSON.stringify({
    bad: [{ goto: "http://127.0.0.1:1/missing" }],
    missing: [{ goto: "http://127.0.0.1:2/missing" }],
  }));

  // 1) 浏览器不可用（CDP 端口关着）：browse 退出 1，不由空白页伪装成功
  const closed = await freePort();
  const noChrome = await runBrowse(closed, scriptsFile, "bad", root);
  assert.equal(noChrome.status, 1, `stdout=${noChrome.stdout}`);
  assert.match(noChrome.stdout, /BROWSE FAIL bad ::/);

  // 2) 目标页 404：真实 Chrome 跑，3 次尝试后 PAGE_FAIL exit 4（不是 exit 0 继续滚动）
  if (fs.existsSync(CHROME)) {
    const site = await startFixtureSite();
    fs.writeFileSync(scriptsFile, JSON.stringify({ missing: [{ goto: `http://127.0.0.1:${site.port}/missing` }] }));
    const { chrome, cdp } = await launchChrome(root);
    t.after(() => { chrome.kill("SIGKILL"); site.srv.close(); });
    const badPage = await runBrowse(cdp, scriptsFile, "missing", root);
    assert.equal(badPage.status, 4, `stdout=${badPage.stdout}`);
    assert.match(badPage.stdout, /BROWSE missing ::.*HTTP 404 try1.*PAGE_FAIL .*http_404/);
  }

  // 3) director 对任意 browse 非零退出都切回 demo 字幕舞台
  const dirSrc = fs.readFileSync(DIRECTOR, "utf8");
  const branch = dirSrc.match(/verb === "browse"[\s\S]*?(?=\} else if \(verb === "video"\))/);
  assert.ok(branch, "director 应有 browse 分支");
  assert.match(branch[0], /if \(r\.status !== 0\)[\s\S]*?SetCurrentProgramScene", \{ sceneName: "demo" \}[\s\S]*?fallback -> stage/);
  assert.ok(!/sceneName: "web"/.test(branch[0]), "失败不得回退到 web 首页冒充已上屏");

  // 4) brain 真子进程：browse 进程 exit=7 → 写如实说明 + 调 director stage，不等 hold
  const { answer } = await import(pathToFileURL(INTRO).href);
  const hit = answer("看板数据长什么样", "观众", "live");
  assert.equal(hit.intent, "browse:showcase");
  const bin = path.join(root, "bin");
  const cacheDir = path.join(root, "cache", "tts");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const logFile = path.join(root, "director.log");
  const fakeNode = path.join(bin, "node");
  fs.writeFileSync(fakeNode, '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$DIRECTOR_LOG"\ncase "$*" in *" browse "*) exit 7;; *) exit 0;; esac\n');
  fs.chmodSync(fakeNode, 0o755);
  const key = crypto.createHash("md5").update("zh-CN-XiaoxiaoNeural|" + hit.speech).digest("hex") + ".mp3";
  fs.writeFileSync(path.join(cacheDir, key), Buffer.alloc(Math.round((hit.speech.length / 5) * 6000), 1));
  fs.writeFileSync(path.join(root, "danmaku.jsonl"), "");
  const brain = spawn(process.execPath, [BRAIN], {
    env: { ...process.env, LIVE_STAGE_ROOT: root, PATH: `${bin}:${process.env.PATH}`, DIRECTOR_LOG: logFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let brainOut = "";
  brain.stdout.on("data", (c) => { brainOut += c; });
  brain.stderr.on("data", (c) => { brainOut += c; });
  t.after(() => brain.kill("SIGKILL"));
  await waitFor(() => fs.existsSync(path.join(root, "state.json")), 4000, "brain boot");
  fs.appendFileSync(path.join(root, "danmaku.jsonl"), JSON.stringify({ user: "观众", text: "看板数据长什么样" }) + "\n");
  const readCalls = () => {
    if (!fs.existsSync(logFile)) return [];
    return fs.readFileSync(logFile, "utf8").split(/\r?\n/).filter(Boolean).map((l) => {
      const i = l.indexOf("director.mjs ");
      return i >= 0 ? l.slice(i + "director.mjs ".length).trim() : l;
    });
  };
  await waitFor(() => readCalls().some((c) => c.startsWith("browse showcase")) && readCalls().includes("stage"), 6000, "browse fail + stage fallback");
  const calls = readCalls();
  const iScene = calls.findIndex((c) => c === "scene browser");
  const iBrowse = calls.findIndex((c) => c.startsWith("browse showcase"));
  const iStage = calls.findIndex((c) => c === "stage");
  assert.ok(iScene >= 0 && iBrowse > iScene && iStage > iBrowse, `调用顺序应为 scene browser → browse showcase → stage：${calls.join(" | ")}`);
  assert.match(brainOut, /\[stage\] browse failed showcase exit=7 -> fallback stage/);
  await waitFor(() => {
    try { return JSON.parse(fs.readFileSync(path.join(root, "state.json"), "utf8")).kind === "browse-fallback"; } catch (e) { return false; }
  }, 2000, "fallback state");
  const st = JSON.parse(fs.readFileSync(path.join(root, "state.json"), "utf8"));
  assert.equal(st.speaking, false);
  assert.match(st.a, /真实页面这会儿没打开/);
  assert.match(st.a, /不拿空白页当已经上屏/);
  assert.equal(st.q.text, "看板数据长什么样");
  assert.equal(st.obj, "showcase");
  assert.equal(st.fallbackCode, 7);
  t.after(async () => { await sleep(200); await rmTemp(root); });
});
