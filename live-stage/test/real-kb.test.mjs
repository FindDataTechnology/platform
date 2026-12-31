// 验收 S-live-real-kb（live-stage/server/intro.mjs answerAsync + ability/intro-corpus/knowledge.mjs + server/brain.mjs）
// A1 固定语料之外、真知库里有答案的问题 → 播出回答带知库出处（条目名 + 命中页面/条目），固定语料仍优先
// A2 知库不可达 / 无命中 / 未开启 → 如实回退本地口径并标注来源等级（sourceLevel=local-corpus + kbFallback），不冒充知库答案
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const FACADE = path.join(STAGE, "ability", "intro-corpus", "index.mjs");
const FACADE_URL = pathToFileURL(FACADE).href;
const BRAIN = path.join(STAGE, "server", "brain.mjs");

const QUESTION = "永忆里的经验包靠什么格式跨机携带";
const KB_HIT = {
  id: "mem-exp-001",
  title: "经验包 experience-bundle/1",
  content: "用 fd-experience-memory bridge 导出与导入，按 experience-bundle/1 跨 Harness 带走经验。",
  page: "zhiku/experience/index",
  score: 0.91,
};
const VOICE = "zh-CN-XiaoxiaoNeural";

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
function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "live-kb-" + tag + "-"));
}

// 异步起子进程：fixture HTTP 服务器在同一进程事件循环里，不能用 spawnSync 堵死它
function runNode(code, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", code], {
      cwd: os.tmpdir(),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch (e) {} }, 30000);
    p.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

function startKb(results) {
  const state = { requests: [] };
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => { body += d; });
      req.on("end", () => {
        let j = null;
        try { j = JSON.parse(body); } catch (e) {}
        state.requests.push({ url: req.url, body: j });
        const reply = {
          jsonrpc: "2.0",
          id: (j && j.id) || 1,
          result: { structuredContent: { results: Array.isArray(results) ? results : [] } },
        };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(reply));
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      resolve({ srv, port, state, url: `http://127.0.0.1:${port}/mcp/fd-memory` });
    });
  });
}

function writeTtsCache(rootBrain, speech) {
  const cacheDir = path.join(rootBrain, "cache", "tts");
  fs.mkdirSync(cacheDir, { recursive: true });
  const key = crypto.createHash("md5").update(VOICE + "|" + speech).digest("hex") + ".mp3";
  fs.writeFileSync(path.join(cacheDir, key), Buffer.alloc(Math.round((speech.length / 5) * 6000), 1));
}

function spawnBrain(rootBrain, extraEnv) {
  fs.mkdirSync(path.join(rootBrain, "out"), { recursive: true });
  fs.writeFileSync(path.join(rootBrain, "danmaku.jsonl"), "");
  const brain = spawn(process.execPath, [BRAIN], {
    env: { ...process.env, LIVE_STAGE_ROOT: rootBrain, LIVE_FOLLOWUPS: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  brain.stdout.on("data", (d) => { out += d; });
  brain.stderr.on("data", (d) => { out += d; });
  return { brain, getOut: () => out };
}

test("A1 固定语料未命中 → 真知库补答带出处（条目 + 命中页面），固定语料仍优先", async (t) => {
  const kb = await startKb([KB_HIT]);
  const roots = { probe: tmpRoot("probe"), call: tmpRoot("call"), brain: tmpRoot("brain") };
  t.after(() => {
    kb.srv.close();
    for (const r of Object.values(roots)) fs.rmSync(r, { recursive: true, force: true });
  });

  // 该问题不在固定语料里：本地 answer 只能记待补
  const probe = await runNode(`
    const { answer } = await import(${JSON.stringify(FACADE_URL)});
    process.stdout.write(JSON.stringify(answer(${JSON.stringify(QUESTION)}, "观众", "live")));
  `, { LIVE_STAGE_ROOT: roots.probe, LIVE_FOLLOWUPS: "", KNOWLEDGE_ENABLED: "", KNOWLEDGE_MCP_URL: "" });
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(JSON.parse(probe.stdout).kind, "followup", "该问题不应命中固定语料（A1 前提）");

  // 同一进程里连着问两次：知库问题走知库；固定语料问题走本地且不查知库
  const call = await runNode(`
    const { answerAsync } = await import(${JSON.stringify(FACADE_URL)});
    const opts = { enabled: true, url: ${JSON.stringify(kb.url)}, timeoutMs: 3000 };
    const out = {};
    out.kb = await answerAsync(${JSON.stringify(QUESTION)}, "观众", "live", opts);
    out.local = await answerAsync("有宣传片吗", "观众", "live", opts);
    process.stdout.write(JSON.stringify(out));
  `, { LIVE_STAGE_ROOT: roots.call, LIVE_FOLLOWUPS: "", KNOWLEDGE_ENABLED: "", KNOWLEDGE_MCP_URL: "" });
  assert.equal(call.status, 0, call.stderr);
  const out = JSON.parse(call.stdout);

  const r = out.kb;
  assert.equal(r.kind, "kb");
  assert.equal(r.sourceLevel, "kb");
  assert.equal(r.source, "fd-memory");
  assert.equal(r.intent, null);
  assert.ok(r.speech.includes("知库"), `回答应说清来自知库：${r.speech}`);
  assert.ok(r.speech.includes(KB_HIT.title), `回答应点名命中条目：${r.speech}`);
  assert.ok(r.speech.includes(KB_HIT.page), `回答应点名命中页面：${r.speech}`);
  assert.deepEqual(r.kbRef, { title: KB_HIT.title, page: KB_HIT.page, entry: KB_HIT.id });
  assert.equal(r.kbHits.length, 1);
  assert.equal(r.kbHits[0].rank, 1);

  // 知库端点确实收到一次 memory_query JSON-RPC；固定语料命中时不查知库
  assert.equal(kb.state.requests.length, 1, "只有固定语料未命中的问题才查知库");
  const rb = kb.state.requests[0].body;
  assert.equal(rb.method, "tools/call");
  assert.equal(rb.params.name, "memory_query");
  assert.equal(rb.params.arguments.q, QUESTION);
  assert.equal(rb.params.arguments.limit, 3);

  assert.equal(out.local.kind, "object");
  assert.equal(out.local.id, "promo-video");
  assert.equal(out.local.sourceLevel, "local-corpus");
  const followups = path.join(roots.call, "followups.jsonl");
  assert.ok(!fs.existsSync(followups) || fs.readFileSync(followups, "utf8").trim() === "", "知库答上的问题不该登记待补");

  // 真 brain 子进程：弹幕问同一问题 → 播出的回答来自知库（state.json 带出处与来源等级）
  writeTtsCache(roots.brain, r.speech);
  const before = kb.state.requests.length;
  const { brain, getOut } = spawnBrain(roots.brain, { KNOWLEDGE_ENABLED: "1", KNOWLEDGE_MCP_URL: kb.url });
  t.after(() => brain.kill("SIGKILL"));
  await waitFor(() => fs.existsSync(path.join(roots.brain, "state.json")), 4000, "brain boot");
  fs.appendFileSync(path.join(roots.brain, "danmaku.jsonl"), JSON.stringify({ user: "观众", text: QUESTION }) + "\n");
  await waitFor(() => {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(roots.brain, "state.json"), "utf8"));
      return s.kind === "kb" && s.speaking === false && typeof s.a === "string" && s.a.includes(KB_HIT.title);
    } catch (e) { return false; }
  }, 8000, "brain kb answer");
  const st = JSON.parse(fs.readFileSync(path.join(roots.brain, "state.json"), "utf8"));
  assert.equal(st.a, r.speech);
  assert.equal(st.sourceLevel, "kb");
  assert.equal(st.source, "fd-memory");
  assert.deepEqual(st.kbRef, { title: KB_HIT.title, page: KB_HIT.page, entry: KB_HIT.id });
  assert.equal(st.kbFallback, null);
  assert.ok(kb.state.requests.length > before, "brain 应真的调用知库端点");
  assert.match(getOut(), /src=kb/);
});

test("A2 知库不可达 / 无命中 / 未开启 → 如实回退本地口径并标注来源等级，不冒充知库答案", async (t) => {
  const closed = await freePort();
  const unreachUrl = `http://127.0.0.1:${closed}/mcp/fd-memory`;
  const noHitKb = await startKb([]);
  const roots = { unreach: tmpRoot("unreach"), nohit: tmpRoot("nohit"), off: tmpRoot("off"), brain: tmpRoot("brain2") };
  t.after(() => {
    noHitKb.srv.close();
    for (const r of Object.values(roots)) fs.rmSync(r, { recursive: true, force: true });
  });

  // 1) 知库端口关着：fetch 失败 → 本地兜底 + 如实标注
  const r1 = await runNode(`
    const { answerAsync } = await import(${JSON.stringify(FACADE_URL)});
    const r = await answerAsync(${JSON.stringify(QUESTION)}, "观众", "live", { enabled: true, url: ${JSON.stringify(unreachUrl)}, timeoutMs: 1500 });
    process.stdout.write(JSON.stringify(r));
  `, { LIVE_STAGE_ROOT: roots.unreach, LIVE_FOLLOWUPS: "", KNOWLEDGE_ENABLED: "", KNOWLEDGE_MCP_URL: "" });
  assert.equal(r1.status, 0, r1.stderr);
  const u = JSON.parse(r1.stdout);
  assert.equal(u.kind, "followup");
  assert.equal(u.intent, null);
  assert.equal(u.followupNo, 1);
  assert.equal(u.sourceLevel, "local-corpus");
  assert.ok(u.source === undefined || u.source === null, "回退时不得标知库 source");
  assert.ok(u.kbRef === undefined || u.kbRef === null, "回退时不得带知库出处");
  assert.ok(typeof u.kbFallback === "string" && u.kbFallback && u.kbFallback !== "disabled" && u.kbFallback !== "no_hits", `应记录失败原因：${u.kbFallback}`);
  assert.match(u.speech, /没有核实过的答案/);
  assert.match(u.speech, /知库这会儿没连上/);
  assert.match(u.speech, /本地语料兜底/);
  assert.match(u.speech, /不算知库答案/);
  assert.ok(!/刚从知库里查到|出处是知库/.test(u.speech), "不得把本地兜底说成知库答案");
  const fl = path.join(roots.unreach, "followups.jsonl");
  assert.equal(fs.readFileSync(fl, "utf8").trim().split(/\r?\n/).length, 1, "回退时应如实登记待补");

  // 2) 知库可达但无命中 → 同样本地兜底，理由 no_hits
  const r2 = await runNode(`
    const { answerAsync } = await import(${JSON.stringify(FACADE_URL)});
    const r = await answerAsync(${JSON.stringify(QUESTION)}, "观众", "live", { enabled: true, url: ${JSON.stringify(noHitKb.url)}, timeoutMs: 1500 });
    process.stdout.write(JSON.stringify(r));
  `, { LIVE_STAGE_ROOT: roots.nohit, LIVE_FOLLOWUPS: "", KNOWLEDGE_ENABLED: "", KNOWLEDGE_MCP_URL: "" });
  assert.equal(r2.status, 0, r2.stderr);
  const n = JSON.parse(r2.stdout);
  assert.equal(n.kind, "followup");
  assert.equal(n.sourceLevel, "local-corpus");
  assert.equal(n.kbFallback, "no_hits");
  assert.match(n.speech, /知库里这条没查到/);
  assert.match(n.speech, /本地语料兜底/);
  assert.match(n.speech, /不算知库答案/);
  assert.equal(noHitKb.state.requests.length, 1, "无命中前确实查过一次知库");

  // 3) 未开启知库（默认）：安静回退本地，不查端点、话术不提知库
  const r3 = await runNode(`
    const { answerAsync } = await import(${JSON.stringify(FACADE_URL)});
    const r = await answerAsync(${JSON.stringify(QUESTION)}, "观众", "live", {});
    process.stdout.write(JSON.stringify(r));
  `, { LIVE_STAGE_ROOT: roots.off, LIVE_FOLLOWUPS: "", KNOWLEDGE_ENABLED: "", KNOWLEDGE_MCP_URL: "" });
  assert.equal(r3.status, 0, r3.stderr);
  const o = JSON.parse(r3.stdout);
  assert.equal(o.kind, "followup");
  assert.equal(o.sourceLevel, "local-corpus");
  assert.equal(o.kbFallback, "disabled");
  assert.match(o.speech, /没有核实过的答案/);
  assert.ok(!/知库/.test(o.speech), `未开启时话术不该提知库：${o.speech}`);
  assert.equal(noHitKb.state.requests.length, 1, "未开启不应访问知库端点");

  // 4) 真 brain 子进程：知库不可达时弹幕进来 → 回退本地口径，state 标注来源等级与原因
  writeTtsCache(roots.brain, u.speech);
  const { brain, getOut } = spawnBrain(roots.brain, { KNOWLEDGE_ENABLED: "1", KNOWLEDGE_MCP_URL: unreachUrl });
  t.after(() => brain.kill("SIGKILL"));
  await waitFor(() => fs.existsSync(path.join(roots.brain, "state.json")), 4000, "brain boot");
  fs.appendFileSync(path.join(roots.brain, "danmaku.jsonl"), JSON.stringify({ user: "观众", text: QUESTION }) + "\n");
  await waitFor(() => {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(roots.brain, "state.json"), "utf8"));
      return s.kind === "followup" && s.speaking === false && typeof s.a === "string" && s.a.includes("没有核实过的答案");
    } catch (e) { return false; }
  }, 8000, "brain local fallback");
  const st = JSON.parse(fs.readFileSync(path.join(roots.brain, "state.json"), "utf8"));
  assert.equal(st.a, u.speech);
  assert.equal(st.sourceLevel, "local-corpus");
  assert.equal(st.source, null);
  assert.equal(st.kbRef, null);
  assert.ok(typeof st.kbFallback === "string" && st.kbFallback && st.kbFallback !== "disabled");
  assert.match(st.a, /本地语料兜底/);
  assert.match(st.a, /不算知库答案/);
  assert.ok(!/刚从知库里查到|出处是知库/.test(st.a));
  assert.match(getOut(), /src=local-corpus/);
  const bfl = fs.readFileSync(path.join(roots.brain, "followups.jsonl"), "utf8").trim();
  assert.equal(bfl.split(/\r?\n/).length, 1);
  assert.equal(JSON.parse(bfl).text, QUESTION);
});
