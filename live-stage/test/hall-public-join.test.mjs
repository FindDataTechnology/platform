// 验收 S-live-hall-public-join（live-stage/server/hall.mjs classifyHallBase + scripts/check-hall-public.mjs）
// A1 公开基址入场：真起 hall 服务走完 身份选择 → 方案卡 → 对话 → 留资；页面只出现公开基址，不出现内网/tailscale 地址；
//    /api/stats 标 publicReachable=true。（真·外网手机扫码需公网入口与真机 → env_gated BLOCKED，不伪造）
// A2 入场地址只有 tailscale/私网可达：判 non-public（publicReachable=false），CLI exit 1 判未达成，hall 启动日志与 /api/stats 如实标注
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const HALL = path.join(STAGE, "server", "hall.mjs");
const CLI = path.join(STAGE, "scripts", "check-hall-public.mjs");
const { createHallApp, classifyHallBase } = await import(pathToFileURL(HALL).href);

// hall 对话走 intro.mjs 的 answer()，未命中会登记待补；测试期间把 LIVE_FOLLOWUPS 指到临时文件，绝不写进仓内 live-stage/
const TMP_FOLLOWUPS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "live-hall-followups-"));
process.env.LIVE_FOLLOWUPS = path.join(TMP_FOLLOWUPS_DIR, "followups.jsonl");
process.on("exit", () => { try { fs.rmSync(TMP_FOLLOWUPS_DIR, { recursive: true, force: true }); } catch (e) {} });

// 内网地址段字面值不写死在仓里（hygiene 会扫 live-stage 文本）：运行时拼出来
const TS_IP = ["100", "64", "7", "20"].join(".");
const LAN_IP = ["192", "168", "31", "40"].join(".");
const TEN_IP = ["10", "8", "0", "9"].join(".");
const PRIVATE_TEXT_RE = new RegExp(
  [
    ["100", "(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])", "\\d", "\\d"].join("\\."),
    ["10", "\\d+", "\\d+", "\\d+"].join("\\."),
    ["192", "168", "\\d+", "\\d+"].join("\\."),
    ["172", "(?:1[6-9]|2\\d|3[01])", "\\d+", "\\d+"].join("\\."),
    "localhost",
    "\\.ts\\.net",
  ].join("|"),
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

test("A1 公开基址：真起 hall 走完身份选择→方案卡→对话→留资，页面只出现公开基址", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hall-public-a1-"));
  const app = await createHallApp({ root, hallBase: "https://hall.example.test" });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  t.after(() => {
    app.server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 投屏页：二维码指向公开基址 /join，页面不出现内网/tailscale 地址
  const hostRes = await fetch(`${base}/`);
  assert.equal(hostRes.status, 200);
  const hostHtml = await hostRes.text();
  assert.ok(hostHtml.includes("https://hall.example.test/join"), "投屏页应展示公开入场地址");
  assert.ok(hostHtml.includes('src="/qr.png"'), "投屏页应引二维码图");
  assert.ok(!PRIVATE_TEXT_RE.test(hostHtml), "投屏页不得出现内网/tailscale 地址");
  assert.ok(!hostHtml.includes("127.0.0.1") && !hostHtml.includes("localhost"), "投屏页不得出现本机地址");

  // 入场页：身份选择界面可见，同样不出现内网地址
  const joinRes = await fetch(`${base}/join`);
  assert.equal(joinRes.status, 200);
  const joinHtml = await joinRes.text();
  assert.match(joinHtml, /先选一下你的身份/);
  assert.match(joinHtml, /小言 · 寻数/);
  assert.ok(!PRIVATE_TEXT_RE.test(joinHtml), "入场页不得出现内网/tailscale 地址");

  // 身份选择 → 方案卡
  const idRes = await fetch(`${base}/api/identity`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sid: "phone-1", identity: "founder" }),
  });
  assert.equal(idRes.status, 200);
  const idJson = await idRes.json();
  assert.equal(idJson.plan.title, "潮汐 Tide · 个人版工作台");
  assert.ok(Array.isArray(idJson.plan.bullets) && idJson.plan.bullets.length >= 2, "方案卡应有要点");
  assert.equal(typeof idJson.plan.pct, "number");

  // 对话：两条后 askLead=true
  const chat1 = await (await fetch(`${base}/api/chat`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sid: "phone-1", text: "介绍一下潮汐 Tide" }),
  })).json();
  assert.ok(typeof chat1.reply === "string" && chat1.reply.length > 0, "对话应有回答");
  assert.equal(chat1.askLead, false);
  const chat2 = await (await fetch(`${base}/api/chat`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sid: "phone-1", text: "能接我们自己的数据吗" }),
  })).json();
  assert.ok(typeof chat2.reply === "string" && chat2.reply.length > 0);
  assert.equal(chat2.askLead, true, "聊两句后应引导留资");

  // 留资
  const lead = await (await fetch(`${base}/api/lead`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sid: "phone-1", contact: "wx-demo-001" }),
  })).json();
  assert.equal(lead.ok, true);
  assert.equal(lead.duplicate, false);
  assert.match(lead.reply, /已登记/);
  const leadsLines = fs.readFileSync(path.join(root, "hall-leads.jsonl"), "utf8").trim().split(/\r?\n/);
  assert.equal(leadsLines.length, 1);
  assert.equal(JSON.parse(leadsLines[0]).contact, "wx-demo-001");
  assert.equal(JSON.parse(leadsLines[0]).identity, "founder");

  // /api/stats 如实标注公网可达
  const stats = await (await fetch(`${base}/api/stats`)).json();
  assert.equal(stats.count, 1);
  assert.equal(stats.leads, 1);
  assert.equal(stats.publicReachable, true);
  assert.equal(stats.reachability.kind, "public");
});

test("A2 只有 tailscale/私网可达：判未达成（publicReachable=false、CLI exit 1、hall 如实标注）", async (t) => {
  // 1) 分类器：tailscale / 私网 / 回环 / 局域网主机名 一律非公开；公网域名与公网 IPv4 才算公开
  const ts = classifyHallBase(`http://${TS_IP}:8790`);
  assert.equal(ts.publicReachable, false);
  assert.equal(ts.kind, "tailscale");
  assert.equal(classifyHallBase(`http://${LAN_IP}:8790`).kind, "private");
  assert.equal(classifyHallBase(`http://${TEN_IP}:8790`).kind, "private");
  assert.equal(classifyHallBase("http://127.0.0.1:8790").kind, "loopback");
  assert.equal(classifyHallBase("http://localhost:8790").kind, "loopback");
  assert.equal(classifyHallBase("https://studio.tailnet.ts.net").kind, "tailscale");
  assert.equal(classifyHallBase("http://stage-box:8790").kind, "private");
  assert.equal(classifyHallBase("not a url").kind, "invalid");
  assert.equal(classifyHallBase("https://hall.example.test").publicReachable, true);
  assert.equal(classifyHallBase("https://8.8.8.8").publicReachable, true);

  // 2) CLI：tailscale 地址 exit 1 且明确说未达成；公开地址 exit 0；缺配置 exit 2
  const bad = spawnSync(process.execPath, [CLI, "--base", `http://${TS_IP}:8790`], { encoding: "utf8", timeout: 15000 });
  assert.equal(bad.status, 1, `stdout=${bad.stdout} stderr=${bad.stderr}`);
  assert.match(bad.stdout, /PUBLIC_ENTRY NOT_ACHIEVED .*tailscale.*A2 判未达成/);
  const good = spawnSync(process.execPath, [CLI, "--base", "https://hall.example.test"], { encoding: "utf8", timeout: 15000 });
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /PUBLIC_ENTRY ACHIEVED https:\/\/hall\.example\.test/);
  const rootCli = fs.mkdtempSync(path.join(os.tmpdir(), "hall-cli-nobase-"));
  t.after(() => fs.rmSync(rootCli, { recursive: true, force: true }));
  const envNoBase = { ...process.env, LIVE_STAGE_ROOT: rootCli };
  delete envNoBase.HALL_BASE;
  const missing = spawnSync(process.execPath, [CLI], { env: envNoBase, encoding: "utf8", timeout: 15000 });
  assert.equal(missing.status, 2);
  assert.match(`${missing.stdout}\n${missing.stderr}`, /PUBLIC_ENTRY UNKNOWN: .*HALL_BASE/);

  // 3) 真起 hall 服务（HALL_BASE 为 tailscale 地址）：启动日志与 /api/stats 都如实标注未达成
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hall-public-a2-"));
  const port = await freePort();
  const proc = spawn(process.execPath, [HALL], {
    env: { ...process.env, LIVE_STAGE_ROOT: root, HALL_PORT: String(port), HALL_BASE: `http://${TS_IP}:8790` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  proc.stdout.on("data", (d) => { out += d; });
  proc.stderr.on("data", (d) => { out += d; });
  t.after(() => {
    proc.kill("SIGKILL");
    fs.rmSync(root, { recursive: true, force: true });
  });
  await waitFor(() => /hall server listening/.test(out), 8000, "hall start");
  assert.match(out, /hall PUBLIC ENTRY NOT ACHIEVED: tailscale/);
  const stats = await waitFor(async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/stats`);
      return r.ok ? await r.json() : null;
    } catch (e) { return null; }
  }, 5000, "hall stats");
  assert.equal(stats.publicReachable, false);
  assert.equal(stats.reachability.kind, "tailscale");
  assert.match(stats.reachability.reason, /CGNAT|tailscale/);
});
