// 验收 S-live-browse-real-page（live-stage/scripts/director.mjs + browse.mjs）
// A1 意图命中 browse 并带栏目名 → OBS 切到 browser 场景，真实 Chrome 打开该栏目并点击/滚动，截图落盘，不回落
// A2 浏览器不可用或目标页打不开 → 明确回退字幕舞台(demo)并如实打日志，绝不把空白 browser 场景当成已上屏
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const DIRECTOR = path.join(STAGE, "scripts", "director.mjs");
const BROWSE = path.join(STAGE, "scripts", "browse.mjs");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((res, rej) => {
    const s = net.createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
async function waitFor(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(80);
  }
  throw new Error("timeout waiting for " + label);
}

// 回环 OBS WebSocket 假服务（op0 Hello → op1 Identify → op6/op7 请求应答），记录 director 发来的每次调用
async function startFakeObs() {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((res) => wss.once("listening", res));
  const port = wss.address().port;
  const calls = [];
  wss.on("connection", (ws) => {
    ws.send(JSON.stringify({ op: 0, d: { rpcVersion: 1, obsWebSocketVersion: "5.0.0", identified: false } }));
    ws.on("message", (buf) => {
      const m = JSON.parse(String(buf));
      if (m.op === 1) { ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } })); return; } // Identify → Identified
      if (m.op === 6) {
        calls.push({ type: m.d.requestType, data: m.d.requestData || {} });
        ws.send(JSON.stringify({ op: 7, d: { requestType: m.d.requestType, requestId: m.d.requestId, requestStatus: { result: true, code: 100 }, responseData: {} } }));
      }
    });
  });
  return {
    port,
    calls,
    scenes: () => calls.filter((c) => c.type === "SetCurrentProgramScene").map((c) => c.data.sceneName),
    close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }),
  };
}

// 必须异步起 director：假 OBS 服务就跑在本测试进程的事件循环里，spawnSync 会把事件循环冻住而互相等死
function runDirector(verb, arg, env) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [DIRECTOR, verb, arg || ""], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    proc.stdout.on("data", (d) => { stdout += d; });
    proc.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => { timedOut = true; try { proc.kill("SIGKILL"); } catch (e) {} }, 90000);
    proc.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status: timedOut ? null : status, stdout, stderr });
    });
  });
}

async function startChrome(root, cdp) {
  const proc = spawn(CHROME, [
    "--headless=new", `--remote-debugging-port=${cdp}`, `--user-data-dir=${path.join(root, "chrome")}`,
    "--no-first-run", "--no-default-browser-check", "--window-size=1080,1920", "about:blank",
  ], { stdio: "ignore" });
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${cdp}/json/version`)).ok; } catch (e) { return false; }
  }, 10000, "chrome cdp");
  return proc;
}

async function startSite() {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset="utf-8"><title>栏目页</title>
<body style="margin:0">
<div style="height:2400px;padding:24px;background:#eef">
  <h1>真实浏览器栏目页</h1>
  <button id="btn" style="font-size:24px;padding:12px 24px"
    onclick="document.body.dataset.clicked='1';const d=document.createElement('div');d.textContent='展开的方案卡';document.body.appendChild(d)">看平台体系</button>
</div></body>`);
  });
  await new Promise((res) => srv.listen(0, "127.0.0.1", res));
  return { port: srv.address().port, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

test("A1 意图命中 browse → OBS 切 browser 场景，真实 Chrome 打开栏目页并点击/滚动、截图落盘、不回落", async (t) => {
  if (!fs.existsSync(CHROME)) { t.skip("本机无 Chrome"); return; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-browse-a1-"));
  const obs = await startFakeObs();
  const site = await startSite();
  const cdp = await freePort();
  const chrome = await startChrome(root, cdp);
  t.after(async () => {
    chrome.kill("SIGKILL");
    await site.close();
    await obs.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const scriptsFile = path.join(root, "scripts.json");
  fs.writeFileSync(scriptsFile, JSON.stringify({
    home: [
      { goto: site.base + "/" },
      { wait: 300 },
      { click: "看平台体系" },
      { wait: 300 },
      { scroll: 620 },
      { wait: 250 },
      { shot: "browse-test.png" },
    ],
  }));
  const r = await runDirector("browse", "home", {
    OBS_URL: `ws://127.0.0.1:${obs.port}`,
    CDP_PORT: String(cdp),
    BROWSE_SCRIPTS: scriptsFile,
    LIVE_STAGE_ROOT: root,
  });
  assert.equal(r.status, 0, "director 应正常退出: " + r.stdout + r.stderr);
  assert.match(r.stdout, /BROWSE home :: /);
  assert.match(r.stdout, /goto http:\/\/127\.0\.0\.1:\d+\//);
  assert.match(r.stdout, /click 看平台体系/);
  assert.match(r.stdout, /scroll 620/);
  assert.match(r.stdout, /shot browse-test\.png/);
  assert.ok(!/fallback -> stage/.test(r.stdout), "A1 成功路径不得回落字幕舞台: " + r.stdout);
  assert.ok(!/UNREACHABLE|BROWSE FAIL/.test(r.stdout), "A1 不应有失败标记: " + r.stdout);

  // OBS：先切 browser 场景，且最终停在 browser（没有切去 demo）
  const scenes = obs.scenes();
  assert.ok(scenes.includes("browser"), "必须切到 browser 场景: " + JSON.stringify(scenes));
  assert.equal(scenes[scenes.length - 1], "browser", "成功时最终场景应是 browser: " + JSON.stringify(scenes));
  assert.ok(!scenes.includes("demo"), "成功时不得回落字幕舞台");

  // 截图真落盘且是 PNG
  const shot = path.join(root, "out", "browse-test.png");
  assert.ok(fs.existsSync(shot), "截图应落运行态根 out/");
  const buf = fs.readFileSync(shot);
  assert.ok(buf.length > 500 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47, "browse-test.png 应是有效 PNG");

  // 真 Chrome 里的页面状态：已点击出方案卡、已向下滚动
  const { chromium } = await import("playwright");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  try {
    const pages = browser.contexts()[0].pages();
    const page = pages.find((p) => p.url().startsWith(site.base)) || pages[0];
    const st = await page.evaluate(() => ({
      scrollY: window.scrollY,
      clicked: document.body.dataset.clicked || "",
      hasCard: document.body.innerText.includes("展开的方案卡"),
    }));
    assert.ok(st.scrollY > 0, "真实 Chrome 应已滚动（scrollY>0），实际 " + st.scrollY);
    assert.equal(st.clicked, "1", "真实 Chrome 应已点击「看平台体系」");
    assert.equal(st.hasCard, true, "点击后页面应出现方案卡");
  } finally {
    await browser.close();
  }
});

test("A2 浏览器不可用（Chrome CDP 连不上）→ 明确回退字幕舞台并如实打日志", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-browse-a2a-"));
  const obs = await startFakeObs();
  const deadCdp = await freePort();
  try {
    // browse.mjs 自身：CDP 连不上 → 退出码 1
    const direct = spawnSync(process.execPath, [BROWSE, "home"], {
      encoding: "utf8",
      timeout: 30000,
      env: { ...process.env, CDP_PORT: String(deadCdp), LIVE_STAGE_ROOT: root },
    });
    assert.equal(direct.status, 1, "CDP 不可用 browse.mjs 应退出码 1: " + direct.stdout + direct.stderr);
    assert.match(direct.stdout, /BROWSE FAIL home/);

    const r = await runDirector("browse", "home", {
      OBS_URL: `ws://127.0.0.1:${obs.port}`,
      CDP_PORT: String(deadCdp),
      LIVE_STAGE_ROOT: root,
    });
    assert.equal(r.status, 0, "director 自己应正常收尾: " + r.stdout + r.stderr);
    assert.match(r.stdout, /BROWSE FAIL home/, "日志要如实记录失败: " + r.stdout);
    assert.match(r.stdout, /fallback -> stage \(browser unavailable\)/, "必须明确回退字幕舞台并说明原因: " + r.stdout);
    const scenes = obs.scenes();
    assert.ok(scenes.includes("browser"), "曾切到 browser 场景: " + JSON.stringify(scenes));
    assert.equal(scenes[scenes.length - 1], "demo", "失败后最终场景必须是字幕舞台 demo: " + JSON.stringify(scenes));
  } finally {
    await obs.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A2 目标页打不开（真 Chrome 导航到无人监听的端口）→ 退出码 4，回退字幕舞台", async (t) => {
  if (!fs.existsSync(CHROME)) { t.skip("本机无 Chrome"); return; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-browse-a2b-"));
  const obs = await startFakeObs();
  const cdp = await freePort();
  const chrome = await startChrome(root, cdp);
  const deadPort = await freePort();
  t.after(async () => {
    chrome.kill("SIGKILL");
    await obs.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const scriptsFile = path.join(root, "scripts.json");
  fs.writeFileSync(scriptsFile, JSON.stringify({
    home: [{ goto: `http://127.0.0.1:${deadPort}/never` }, { scroll: 620 }],
  }));
  const r = await runDirector("browse", "home", {
    OBS_URL: `ws://127.0.0.1:${obs.port}`,
    CDP_PORT: String(cdp),
    BROWSE_SCRIPTS: scriptsFile,
    LIVE_STAGE_ROOT: root,
  });
  assert.equal(r.status, 0, "director 自己应正常收尾: " + r.stdout + r.stderr);
  assert.match(r.stdout, /UNREACHABLE http:\/\/127\.0\.0\.1:\d+\/never/, "日志要如实记录目标页打不开: " + r.stdout);
  assert.match(r.stdout, /fallback -> stage \(target unreachable\)/, "目标页打不开必须回退字幕舞台: " + r.stdout);
  const scenes = obs.scenes();
  assert.equal(scenes[scenes.length - 1], "demo", "目标页打不开后最终场景必须是字幕舞台 demo: " + JSON.stringify(scenes));
});
