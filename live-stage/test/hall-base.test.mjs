// 验收 ls-no-intranet-fallback（live-stage/server/hall.mjs 的公开基址解析）
// A1 HALL_BASE 已设时以其为准（去掉尾部斜杠）
// A2 HALL_BASE 未设但 hall-config.json 有 publicBase 时以其为准
// A3 两者都没有时 resolveHallBase 抛错并点名缺哪个配置项；服务进程非零退出、不监听端口
// A4 任何分支都不得返回内网地址字面值
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const HALL = path.join(STAGE, "server", "hall.mjs");

const { resolveHallBase } = await import(pathToFileURL(HALL).href);

// 内网地址字面值（RFC1918 + CGNAT 100.64/10）：源码里一个都不许出现。
const PRIVATE_IP_LITERAL =
  /(?<![\d.])(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d|10\.\d{1,3}\.\d|192\.168\.\d|172\.(?:1[6-9]|2\d|3[01])\.\d)/;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

function probePort(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port });
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
    sock.setTimeout(800, () => done(false));
  });
}

test("A1 HALL_BASE 已设时以其为准并去掉尾部斜杠", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hall-base-a1-"));
  try {
    assert.equal(
      resolveHallBase({ env: { HALL_BASE: "https://live.example.test/" }, root }),
      "https://live.example.test",
    );
    assert.equal(
      resolveHallBase({ env: { HALL_BASE: " https://live.example.test/base/// " }, root }),
      "https://live.example.test/base",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A2 HALL_BASE 未设时读 hall-config.json 的 publicBase（去尾部斜杠）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hall-base-a2-"));
  try {
    fs.writeFileSync(
      path.join(root, "hall-config.json"),
      JSON.stringify({ publicBase: "https://cfg.example.test/base/" }),
      "utf8",
    );
    assert.equal(resolveHallBase({ env: {}, root }), "https://cfg.example.test/base");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A3 两者都没有：resolveHallBase 抛错并点名配置项", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hall-base-a3-"));
  try {
    assert.throws(
      () => resolveHallBase({ env: {}, root }),
      (e) => /HALL_BASE/.test(e.message) && /hall-config\.json/.test(e.message) && /publicBase/.test(e.message),
    );
    // hall-config.json 存在但没有 publicBase 也算缺
    fs.writeFileSync(path.join(root, "hall-config.json"), JSON.stringify({}), "utf8");
    assert.throws(() => resolveHallBase({ env: {}, root }), /HALL_BASE/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A3 缺配置直接起服务：非零退出、点名缺哪个配置项、且不监听端口", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hall-nobase-"));
  const port = await freePort();
  const env = { ...process.env, HALL_PORT: String(port), LIVE_STAGE_ROOT: root };
  delete env.HALL_BASE;
  try {
    const r = spawnSync(process.execPath, [HALL], { env, encoding: "utf8", timeout: 20000 });
    assert.notEqual(r.status, 0, "缺配置必须非零退出");
    const out = `${r.stdout || ""}\n${r.stderr || ""}`;
    assert.match(out, /HALL_BASE/, "错误信息要点名缺 HALL_BASE");
    assert.match(out, /hall-config\.json/, "错误信息要点名 hall-config.json / publicBase");
    assert.ok(!/hall server listening/.test(out), "缺配置时不得进入监听");
    assert.equal(await probePort(port), false, "缺配置时不得监听端口");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A4 源码无内网地址字面值，任何分支都不回落内网地址", () => {
  const src = fs.readFileSync(HALL, "utf8");
  const hit = src.split(/\r?\n/).findIndex((line) => PRIVATE_IP_LITERAL.test(line));
  assert.equal(hit, -1, `hall.mjs 含内网地址字面值（行 ${hit + 1}）`);

  // 配置写什么就返回什么；缺配置只抛错，不返回任何地址
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hall-base-a4-"));
  try {
    const pub = "https://stage.example.test";
    assert.equal(resolveHallBase({ env: { HALL_BASE: pub }, root }), pub);
    assert.equal(PRIVATE_IP_LITERAL.test(resolveHallBase({ env: { HALL_BASE: pub }, root })), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A5 分层仓内真起一次服务（冒烟）：createHallApp(root=临时运行态根) 必须能动态 import 门面（门面/语料按代码树解析，
//    不跟 LIVE_STAGE_ROOT 漂移）；/api/stats 200、投屏页带公开基址、带 basePath 时越界路径 404。
test("A5 createHallApp 在分层仓内可起：门面按代码树解析，/api/stats 200、投屏页带公开基址、越界 404", async () => {
  const { createHallApp } = await import(pathToFileURL(HALL).href);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hall-app-a5-"));
  const base = "http://127.0.0.1:9/probe";
  let app;
  try {
    app = await createHallApp({ root, hallBase: base });
    await new Promise((res, rej) => { app.server.once("error", rej); app.server.listen(0, "127.0.0.1", res); });
    const port = app.server.address().port;
    const get = async (p) => { const r = await fetch(`http://127.0.0.1:${port}${p}`); return { status: r.status, text: await r.text() }; };

    const stats = await get("/probe/api/stats");
    assert.equal(stats.status, 200);
    assert.deepEqual(JSON.parse(stats.text), {
      count: 0,
      leads: 0,
      publicReachable: false,
      reachability: { kind: "loopback", reason: "回环地址" },
    });

    const host = await get("/probe/");
    assert.equal(host.status, 200);
    assert.ok(host.text.includes(base + "/join"), "投屏页要展示带公开基址的入场链接");

    const outside = await get("/api/stats");
    assert.equal(outside.status, 404, "带 basePath 时 basePath 之外的路径 404");
  } finally {
    try { if (app && app.server.listening) await new Promise((res) => app.server.close(res)); } catch (e) {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
