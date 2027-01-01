// 验收 S-live-stage-server-runnable（live-stage/server/server.mjs 在分层仓内可起）
// A1 STAGE_PORT + LIVE_STAGE_ROOT=临时目录起真子进程：静态面按代码树（pages/ scripts/ ability/）解析，/state 默认值可读，POST /api/state 写运行态根
// A2 源码无 D:/ 盘符路径、无内网 IP 字面值
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const SERVER = path.join(STAGE, "server", "server.mjs");
const CASTER = path.join(STAGE, "server", "caster.mjs");
const BROWSE = path.join(STAGE, "scripts", "browse.mjs");

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

test("A1 舞台服务在分层仓内真起：静态面按代码树解析、运行态写 LIVE_STAGE_ROOT", async () => {
  const port = await freePort();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-stage-srv-"));
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, STAGE_PORT: String(port), LIVE_STAGE_ROOT: root },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const base = `http://127.0.0.1:${port}`;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, text: await r.text() }; };
  try {
    const deadline = Date.now() + 10000;
    let up = false;
    while (Date.now() < deadline) {
      try { const r = await fetch(base + "/state"); if (r.ok) { up = true; break; } } catch (e) {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(up, "舞台服务 10s 内未起：" + out.slice(0, 400));

    const html = await get("/stage.html");
    assert.equal(html.status, 200);
    assert.ok(html.text.includes("/layout.js"), "stage.html 应引用 /layout.js");
    const rootPage = await get("/");
    assert.equal(rootPage.status, 200, "/ 回落到 pages/stage.html");

    const layout = await get("/layout.json");
    assert.equal(layout.status, 200);
    const lj = JSON.parse(layout.text);
    assert.ok(lj.preset && lj.preset !== "undefined", "/layout.json 应读出 live 频道当前预设");
    assert.ok(!lj.error, "/layout.json 不应带 error：" + layout.text.slice(0, 120));

    const prof = await get("/ability/stage-present/profiles.json");
    assert.equal(prof.status, 200);
    assert.ok(JSON.parse(prof.text).channels, "profiles.json 走代码树 ability/stage-present/");

    const layoutJs = await get("/layout.js");
    assert.equal(layoutJs.status, 200, "/layout.js 走代码树 scripts/layout.js");
    const runtime = await get("/ability/stage-present/runtime.js");
    assert.equal(runtime.status, 200, "runtime.js 走代码树 ability/stage-present/");

    const st = await get("/state");
    assert.equal(st.status, 200);
    assert.equal(JSON.parse(st.text).q, null);

    const post = await fetch(base + "/api/state", { method: "POST", body: JSON.stringify({ q: "smoke", count: 1 }) });
    assert.equal(post.status, 204);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "state.json"), "utf8")).q, "smoke", "POST /api/state 写运行态根而非代码树");
    assert.equal(fs.existsSync(path.join(STAGE, "state.json")), false, "不得把运行态写进代码树");
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 100));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A2 server.mjs 无 D:/ 盘符路径、无内网 IP 字面值", () => {
  const src = fs.readFileSync(SERVER, "utf8");
  assert.ok(!/D:\//.test(src), "server.mjs 不得再写 D:/ 盘符路径");
  const PRIVATE_IP_LITERAL = /(?<![\d.])(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d|10\.\d{1,3}\.\d|192\.168\.\d|172\.(?:1[6-9]|2\d|3[01])\.\d)/;
  assert.equal(PRIVATE_IP_LITERAL.test(src), false, "server.mjs 含内网地址字面值");
});

// A3 浏览器场景抓帧器 caster.mjs 去 D:/live-stage：运行态根跟 LIVE_STAGE_ROOT，CDP 端口可覆盖（本机实测见 README/验收记录）
test("A3 caster.mjs 无盘符路径：运行态根跟 LIVE_STAGE_ROOT、CDP 端口可覆盖", () => {
  const src = fs.readFileSync(CASTER, "utf8");
  assert.ok(!/D:\//.test(src), "caster.mjs 不得再写 D:/ 盘符路径");
  assert.match(src, /process\.env\.LIVE_STAGE_ROOT/, "运行态根要跟 LIVE_STAGE_ROOT");
  assert.match(src, /process\.env\.CDP_PORT \|\| "9222"/, "CDP 端口默认 9222 且可覆盖");
  const PRIVATE_IP_LITERAL = /(?<![\d.])(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d|10\.\d{1,3}\.\d|192\.168\.\d|172\.(?:1[6-9]|2\d|3[01])\.\d)/;
  assert.equal(PRIVATE_IP_LITERAL.test(src), false, "caster.mjs 含内网地址字面值");
});

// A4 浏览器操控 browse.mjs：脚本清单从仓内 scripts/scripts.json 读（换 cwd 也找得到），源码无 D:/ 盘符路径
test("A4 browse.mjs 从仓内 scripts/scripts.json 读清单（cwd=临时目录仍可），无 D:/ 盘符路径", () => {
  const r = spawnSync(process.execPath, [BROWSE], { cwd: os.tmpdir(), encoding: "utf8", timeout: 20000 });
  const out = `${r.stdout || ""}\n${r.stderr || ""}`;
  assert.equal(r.status, 2, `无参应退出码 2（unknown script）：${out.slice(0, 200)}`);
  assert.match(out, /unknown script: undefined \(have home,products,showcase,repos,diag,domains,research\)/, "应列出仓内 scripts/scripts.json 的脚本名");
  const src = fs.readFileSync(BROWSE, "utf8");
  assert.ok(!/D:\//.test(src), "browse.mjs 不得再写 D:/ 盘符路径");
  assert.match(src, /process\.env\.CDP_PORT \|\| "9222"/, "CDP 端口默认 9222 且可覆盖");
});
