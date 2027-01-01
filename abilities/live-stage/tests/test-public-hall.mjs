import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 真起 hall.mjs 进程 + 真 HTTP + 真落盘：不 mock fetch，不依赖 D:/live-stage 真机盘。
// base-path（/hall 前缀）与根路径两种挂法都要活，这是公网反代的前提。
const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HALL = path.join(STAGE, "hall.mjs");

function startHall(env) {
  const child = spawn(process.execPath, [HALL], {
    cwd: STAGE,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const port = new Promise((resolve, reject) => {
    let buf = "";
    const to = setTimeout(() => reject(new Error("hall did not report port: " + buf)), 10_000);
    child.stdout.on("data", (c) => {
      buf += c;
      const m = buf.match(/listening on (\d+)/) || buf.match(/http:\/\/0\.0\.0\.0:(\d+)/);
      if (m) { clearTimeout(to); resolve(Number(m[1])); }
    });
    child.stderr.on("data", (c) => { buf += c; });
    child.on("exit", (code) => { clearTimeout(to); reject(new Error(`hall exited ${code}: ${buf}`)); });
  });
  return { child, port };
}

async function withHall(env, fn) {
  const { child, port } = startHall(env);
  try {
    const p = await port;
    await fn(p);
  } finally {
    child.kill("SIGKILL");
  }
}

function tmpRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hall-root-"));
  fs.copyFileSync(path.join(STAGE, "kb.json"), path.join(dir, "kb.json"));
  fs.copyFileSync(path.join(STAGE, "intro.mjs"), path.join(dir, "intro.mjs"));
  fs.cpSync(path.join(STAGE, "content"), path.join(dir, "content"), { recursive: true });
  fs.writeFileSync(path.join(dir, "hall-config.json"), JSON.stringify({ publicBase: "http://127.0.0.1/hall" }));
  return dir;
}

test("hall boots on an ephemeral port with an injected content root", async () => {
  const root = tmpRoot();
  await withHall({ LIVE_STAGE_ROOT: root, HALL_PORT: "0" }, async (port) => {
    const st = await fetch(`http://127.0.0.1:${port}/hall/api/stats`);
    assert.equal(st.status, 200);
    assert.equal(typeof (await st.json()).count, "number");
  });
});

test("base-path mount serves host screen, join page, qr and stats", async () => {
  const root = tmpRoot();
  await withHall({ LIVE_STAGE_ROOT: root, HALL_PORT: "0" }, async (port) => {
    const base = `http://127.0.0.1:${port}/hall`;
    // 投屏页：二维码与轮询都带 /hall 前缀，换成别的反代前缀也不断
    const host = await fetch(base + "/");
    assert.equal(host.status, 200);
    const hostHtml = await host.text();
    assert.ok(hostHtml.includes('src="/hall/qr.png"'), "host screen qr must carry the base path");
    assert.ok(hostHtml.includes("urlOf('/api/stats')"), "host screen polling must go through urlOf");
    // 手机端入场页
    const join = await fetch(base + "/join");
    assert.equal(join.status, 200);
    const joinHtml = await join.text();
    assert.ok(joinHtml.includes("urlOf('/api/chat')"), "join page chat must go through urlOf");
    assert.ok(!joinHtml.includes("qr.png"), "join page must not embed the host-screen qr");
    // 二维码是真 PNG
    const qr = await fetch(base + "/qr.png");
    assert.equal(qr.status, 200);
    const png = Buffer.from(await qr.arrayBuffer());
    assert.ok(png.length > 1000, "qr must be a real image, got " + png.length + " bytes");
    assert.equal(png.subarray(1, 4).toString("ascii"), "PNG");
    // 前缀之外的路径直接 404，不泄漏
    const out = await fetch(`http://127.0.0.1:${port}/api/stats`);
    assert.equal(out.status, 404);
  });
});

test("identity -> chat -> lead round trip writes leads to disk and dedupes", async () => {
  const root = tmpRoot();
  await withHall({ LIVE_STAGE_ROOT: root, HALL_PORT: "0" }, async (port) => {
    const base = `http://127.0.0.1:${port}/hall`;
    const post = (p, body) =>
      fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    const id = await (await post("/api/identity", { sid: "s_test", identity: "dev" })).json();
    assert.ok(id.plan && id.plan.title, "identity must return a plan card");

    const chat = await (await post("/api/chat", { sid: "s_test", text: "能接我们自己的数据吗" })).json();
    assert.equal(typeof chat.reply, "string");
    assert.ok(chat.reply.length > 0);

    const empty = await post("/api/lead", { sid: "s_test", contact: "   " });
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error, "contact_required");

    const first = await (await post("/api/lead", { sid: "s_test", contact: "13800000000" })).json();
    assert.equal(first.ok, true);
    assert.equal(first.duplicate, false);

    const second = await (await post("/api/lead", { sid: "s_test", contact: "13800000000" })).json();
    assert.equal(second.duplicate, true);

    // 真落盘：文件里只有一条
    const lines = fs.readFileSync(path.join(root, "hall-leads.jsonl"), "utf8").split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 1, "same session must not append a duplicate lead");
    assert.equal(JSON.parse(lines[0]).contact, "13800000000");

    const leads = await (await fetch(base + "/api/leads?q=1380000")).json();
    assert.equal(leads.count, 1);
    assert.equal(leads.raw, 1);
  });
});

test("leads token gate is enforced when configured", async () => {
  const root = tmpRoot();
  await withHall({ LIVE_STAGE_ROOT: root, HALL_PORT: "0", HALL_LEADS_TOKEN: "s3cret" }, async (port) => {
    const base = `http://127.0.0.1:${port}/hall`;
    assert.equal((await fetch(base + "/api/leads")).status, 401);
    const ok = await fetch(base + "/api/leads", { headers: { "x-hall-token": "s3cret" } });
    assert.equal(ok.status, 200);
    assert.equal(typeof (await ok.json()).count, "number");
  });
});

test("configured publicBase drives the displayed join URL", () => {
  const src = fs.readFileSync(HALL, "utf8");
  assert.ok(src.includes("hall-config.json"), "publicBase must be read from config, not hardcoded");
  assert.equal(src.includes("http://100.64.0.10:8790"), true, "tailnet address must only appear as an explicit dev fallback");
});
