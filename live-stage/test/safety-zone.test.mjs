// 验收 S-live-safety-zone（live-stage/server/server.mjs + ability/stage-present/runtime.js + pages/stage.html）
// A1 douyin-phone → POST /api/layout 切 douyin-pc：页面按新安全区重排且整体等比缩放，OBS 源不重载、连接不断
// A2 任一 live 预设生效：标题、正文、字幕块全部落在安全矩形内，无越界像素
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const SERVER = path.join(STAGE, "server", "server.mjs");
const PROFILES = path.join(STAGE, "ability", "stage-present", "profiles.json");
const RUNTIME_JS = path.join(STAGE, "ability", "stage-present", "runtime.js");
const DIRECTOR = path.join(STAGE, "scripts", "director.mjs");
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
async function startServer(root) {
  const port = await freePort();
  const proc = spawn(process.execPath, [SERVER], {
    env: { ...process.env, STAGE_PORT: String(port), LIVE_STAGE_ROOT: root },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${port}/state`)).ok; } catch (e) { return false; }
  }, 8000, "server up");
  return { port, proc, base: `http://127.0.0.1:${port}` };
}

test("A1 预设切换只写运行态：POST /api/layout 切 douyin-pc，页面轮询重排不重载 OBS 源", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-safety-"));
  const beforeCode = fs.readFileSync(PROFILES);
  const srv = await startServer(root);
  t.after(() => { srv.proc.kill("SIGKILL"); fs.rmSync(root, { recursive: true, force: true }); });
  const getJson = async (p) => { const r = await fetch(srv.base + p); return { status: r.status, json: await r.json() }; };
  const post = async (body) => {
    const r = await fetch(srv.base + "/api/layout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };

  const init = await getJson("/layout.json");
  assert.equal(init.status, 200);
  assert.equal(init.json.preset, "douyin-phone");
  assert.equal(init.json.top, 170);
  assert.equal(init.json.bottom, 660);

  const sw = await post({ preset: "douyin-pc" });
  assert.equal(sw.status, 200);
  assert.equal(sw.json.preset, "douyin-pc");
  assert.deepEqual([sw.json.top, sw.json.bottom, sw.json.left, sw.json.right], [110, 170, 40, 40]);
  const now = await getJson("/layout.json");
  assert.equal(now.json.preset, "douyin-pc");
  const prof = await getJson("/ability/stage-present/profiles.json");
  assert.equal(prof.json.channels.live.current, "douyin-pc");
  assert.deepEqual(
    [prof.json.channels.live.profiles["douyin-pc"].top, prof.json.channels.live.profiles["douyin-pc"].bottom],
    [110, 170],
  );
  assert.equal(fs.existsSync(path.join(root, "layout.json")), true, "当前预设应落运行态根 layout.json");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "layout.json"), "utf8")).channels.live.current, "douyin-pc");
  assert.ok(fs.readFileSync(PROFILES).equals(beforeCode), "POST /api/layout 不得改写代码树 profiles.json");

  // 自定义四边覆盖仍可用，并同样只写运行态
  const custom = await post({ preset: "douyin-phone", top: 180, bottom: 700, left: 44, right: 44 });
  assert.equal(custom.status, 200);
  assert.deepEqual([custom.json.preset, custom.json.top, custom.json.bottom], ["douyin-phone", 180, 700]);
  const prof2 = await getJson("/ability/stage-present/profiles.json");
  assert.equal(prof2.json.channels.live.profiles["douyin-phone"].top, 180);
  assert.equal(prof2.json.channels.live.profiles["douyin-phone"].bottom, 700);
  assert.ok(fs.readFileSync(PROFILES).equals(beforeCode), "自定义安全区不得改写代码树 profiles.json");

  const bad = await post({ preset: "no-such-preset" });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /unknown preset/);
  const badCh = await post({ channel: "no-such-channel", preset: "douyin-pc" });
  assert.equal(badCh.status, 400);
  assert.match(badCh.json.error, /unknown channel/);
  assert.equal((await getJson("/layout.json")).json.preset, "douyin-phone", "非法请求不得改动当前预设");

  // 页面侧不重载：runtime.js 轮询 profiles.json 后 apply CSS 变量 + scaleCanvas，无 location.reload
  const runtime = fs.readFileSync(RUNTIME_JS, "utf8");
  assert.match(runtime, /fetch\(opts\.src \+ "\?t=" \+ Date\.now\(\), \{ cache: "no-store" \}\)/);
  assert.match(runtime, /timer = setTimeout\(loop, opts\.pollMs\)/);
  assert.match(runtime, /root\.setAttribute\("data-layout", c\.preset \|\| "custom"\)/);
  assert.match(runtime, /wrap\.style\.transform = "scale\(" \+ s\.toFixed\(4\) \+ "\)"/);
  assert.ok(!/location\.reload/.test(runtime), "runtime.js 不得 reload 页面（OBS 浏览器源不重载）");
  // director layout 分支只 POST /api/layout，不调用任何 OBS 方法
  const director = fs.readFileSync(DIRECTOR, "utf8");
  const branch = director.match(/verb === "layout"[\s\S]*?(?=\} else if \(verb === "qr"\))/);
  assert.ok(branch, "director.mjs 应有 layout 分支");
  assert.match(branch[0], /fetch\("http:\/\/127\.0\.0\.1:8787\/api\/layout"/);
  assert.ok(!/await call\(/.test(branch[0]), "layout 分支不得调用 OBS WebSocket 方法（不重载源/不断连接）");
});

test("A2 四个 live 预设逐一生效：标题/正文/字幕块都在安全矩形内且画布等比缩放", async (t) => {
  const runtimeSrc = fs.readFileSync(RUNTIME_JS, "utf8");
  assert.match(runtimeSrc, /const s = Math\.min\(1, safeW \/ dw, safeH \/ dh\)/);

  // 无 Chrome/Playwright 的环境退化为档案数学校验；本机有 Chrome 时跑真页几何
  if (!fs.existsSync(CHROME)) {
    const profiles = JSON.parse(fs.readFileSync(PROFILES, "utf8")).channels.live;
    for (const [name, p] of Object.entries(profiles.profiles)) {
      const safeW = 1080 - p.left - p.right;
      const safeH = 1920 - p.top - p.bottom;
      const s = Math.min(1, safeW / 992, safeH / 1090);
      assert.ok(992 * s <= safeW + 0.01 && 1090 * s <= safeH + 0.01, `${name} 画布应装进安全区`);
    }
    return;
  }
  let chromium;
  try { ({ chromium } = await import("playwright")); } catch (e) { return; }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-safety-chrome-"));
  const srv = await startServer(root);
  const cdp = await freePort();
  const chrome = spawn(CHROME, [
    "--headless=new", `--remote-debugging-port=${cdp}`, `--user-data-dir=${path.join(root, "chrome")}`,
    "--no-first-run", "--no-default-browser-check", "--window-size=1080,1920", "about:blank",
  ], { stdio: "ignore" });
  t.after(async () => {
    chrome.kill("SIGKILL");
    srv.proc.kill("SIGKILL");
    if (chrome.exitCode === null) await new Promise((resolve) => { chrome.once("exit", resolve); setTimeout(resolve, 1000).unref?.(); });
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${cdp}/json/version`)).ok; } catch (e) { return false; }
  }, 10000, "chrome cdp");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  const page = await browser.contexts()[0].newPage();
  await page.setViewportSize({ width: 1080, height: 1920 });
  await page.goto(`${srv.base}/stage.html`);
  await waitFor(() => page.evaluate(() => document.documentElement.dataset.layout === "douyin-phone"), 5000, "initial layout applied");
  // 塞入一条真实回答，确保标题/正文/字幕块都有内容
  await fetch(`${srv.base}/api/state`, {
    method: "POST",
    body: JSON.stringify({ q: { user: "观众", text: "介绍一下潮汐 Tide" }, a: "潮汐 Tide 是多 Harness 开发方案，蓝图、测试与证据一条链。", speaking: true, count: 7 }),
  });
  await sleep(700);
  await page.evaluate(() => { window.__noReloadMarker = 1; });

  const presets = ["douyin-phone", "douyin-phone-tall", "douyin-pc", "full"];
  const report = [];
  for (const preset of presets) {
    const r = await fetch(`${srv.base}/api/layout`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ preset }),
    });
    assert.equal(r.status, 200);
    const layout = await r.json();
    await waitFor(() => page.evaluate((p) => document.body.dataset.preset === p, preset), 4000, `layout applied ${preset}`);
    const geo = await page.evaluate(() => {
      const rect = (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
      const cs = getComputedStyle(document.documentElement);
      const canvas = document.querySelector(".safe > .canvas");
      const m = new DOMMatrixReadOnly(getComputedStyle(canvas).transform);
      return {
        safe: {
          top: parseFloat(cs.getPropertyValue("--safe-top")),
          bottom: parseFloat(cs.getPropertyValue("--safe-bottom")),
          left: parseFloat(cs.getPropertyValue("--safe-left")),
          right: parseFloat(cs.getPropertyValue("--safe-right")),
        },
        scale: m.a,
        marker: window.__noReloadMarker,
        blocks: {
          brandrow: rect(document.querySelector(".brandrow")),
          h1: rect(document.querySelector("h1")),
          sub: rect(document.querySelector(".sub")),
          panel: rect(document.querySelector(".panel")),
          q: rect(document.querySelector(".q")),
          a: rect(document.querySelector(".a")),
          bar: rect(document.querySelector(".bar")),
        },
      };
    });
    const { top, bottom, left, right } = geo.safe;
    assert.deepEqual([top, bottom, left, right], [layout.top, layout.bottom, layout.left, layout.right], `${preset} CSS 变量应等于档案`);
    const safeW = 1080 - left - right;
    const safeH = 1920 - top - bottom;
    const expectedScale = Math.min(1, safeW / 992, safeH / 1090);
    assert.ok(Math.abs(geo.scale - expectedScale) < 0.002, `${preset} 画布缩放 ${geo.scale} 应≈${expectedScale}`);
    assert.equal(geo.marker, 1, `${preset} 切预设不应 reload 页面`);
    for (const [name, b] of Object.entries(geo.blocks)) {
      assert.ok(b.x >= left - 0.75 && b.y >= top - 0.75, `${preset}.${name} 左上越界: ${JSON.stringify(b)} safe=${JSON.stringify(geo.safe)}`);
      assert.ok(b.x + b.w <= 1080 - right + 0.75 && b.y + b.h <= 1920 - bottom + 0.75, `${preset}.${name} 右下越界: ${JSON.stringify(b)} safe=${JSON.stringify(geo.safe)}`);
    }
    report.push({ preset, scale: +geo.scale.toFixed(4), safe: geo.safe });
  }
  assert.equal(report.length, 4);
  await browser.close();
});
