// 验收 S-live-real-kb A1：固定语料没接住、知库里有答案的问题 → 播出的回答带知库出处（点名命中的条目）。
// 同时覆盖 A2 的大脑级回退：知库不可达 → 如实回落待补话术，不把本地兜底说成知库答案。
// 真跑路径：真起 live-stage/server/brain.mjs 子进程（LIVE_DRY=1）→ 真读 live-stage/content 语料 → 走 probe miss →
// 真调 layered intro-corpus/knowledge.mjs 打回环 MCP HTTP 服务（tools/call memory_query）→ 真写 state.json / followups.jsonl。
// 只有知库 MCP 端点是回环 mock（127.0.0.1 随机端口），故 evidenceMode=mixed。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const BRAIN = path.join(STAGE, "server", "brain.mjs");

const KB_TITLE = "直播答疑口径";
const KB_BODY = "遇到没把握的问题先说会去核对，核实过的口径才播出去，不现场编。";
const QUESTION = "遇到不懂的弹幕怎么处理"; // 固定语料 probe 实测 miss（不在 43 条语料里）

async function waitFor(fn, timeoutMs, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const v = fn();
      if (v) return v;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return null;
}

function startBrain(tmp, extraEnv) {
  const danmaku = path.join(tmp, "danmaku.jsonl");
  const statePath = path.join(tmp, "state.json");
  fs.writeFileSync(danmaku, "");
  const child = spawn(process.execPath, [BRAIN], {
    env: {
      ...process.env,
      LIVE_DRY: "1",
      LIVE_STAGE_ROOT: tmp,
      LIVE_DANMAKU: danmaku,
      LIVE_STATE: statePath,
      LIVE_PERSONA: path.join(tmp, "persona.json"),
      LIVE_OUT: path.join(tmp, "out"),
      LIVE_FOLLOWUPS: path.join(tmp, "followups.jsonl"),
      LLM_ENABLED: "0", // 本用例只验知库链路，不碰大模型网关
      LLM_ENV: path.join(tmp, "no-llm.env"),
      LLM_AUDIT: path.join(tmp, "out", "llm-audit.jsonl"),
      KNOWLEDGE_TIMEOUT_MS: "2000",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  return {
    child,
    log: () => log,
    ask: async (idx, q) => {
      fs.appendFileSync(danmaku, JSON.stringify({ user: "tester", text: q }) + "\n");
      return waitFor(() => {
        const s = JSON.parse(fs.readFileSync(statePath, "utf8"));
        return s && s.count === idx && s.speaking === false && s.q && s.q.text === q ? s : null;
      }, 10000);
    },
  };
}

test("知库有答案（不在固定语料内）→ 播出带知库出处的回答，点名命中条目", async () => {
  let calls = 0;
  const srv = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      calls += 1;
      const body = JSON.parse(b || "{}");
      assert.equal(body.method, "tools/call");
      assert.equal(body.params.name, "memory_query");
      assert.equal(body.params.arguments.q, QUESTION);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: { structuredContent: { results: [{ title: KB_TITLE, body: KB_BODY }] } } }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/mcp/fd-memory`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-brain-kb-"));
  const brain = startBrain(tmp, { KNOWLEDGE_ENABLED: "1", KNOWLEDGE_MCP_URL: url });
  try {
    const started = await waitFor(() => /brain v5 started/.test(brain.log()), 10000);
    assert.ok(started, "brain 未在 10s 内启动：" + brain.log().slice(0, 600));
    const st = await brain.ask(1, QUESTION);
    assert.ok(st, "10s 内没有写回 state：" + brain.log().slice(-600));
    assert.equal(calls >= 1, true, "应真打到知库 MCP 端点");
    assert.equal(st.kind, "knowledge", "应标记为知库回答：" + JSON.stringify(st).slice(0, 200));
    assert.equal(st.obj, "kb:" + KB_TITLE, "应点名命中的知库条目");
    assert.ok(st.a.includes(KB_BODY), "口播正文应来自知库命中条目：" + st.a);
    assert.ok(st.a.includes("知库条目「" + KB_TITLE + "」"), "播出的话必须带出处（点名知库条目）：" + st.a);
    assert.equal(st.followupNo ?? null, null, "知库答上的问题不登记待补");
    assert.match(brain.log(), /\[kb\] 命中 fd-memory/);
  } finally {
    brain.child.kill();
    await new Promise((r) => setTimeout(r, 100));
    fs.rmSync(tmp, { recursive: true, force: true });
    srv.close();
  }
});

test("知库不可达 → 如实回落待补话术并登记待补，不把本地兜底说成知库答案", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-brain-kb-down-"));
  const brain = startBrain(tmp, { KNOWLEDGE_ENABLED: "1", KNOWLEDGE_MCP_URL: "http://127.0.0.1:1/mcp" });
  try {
    const started = await waitFor(() => /brain v5 started/.test(brain.log()), 10000);
    assert.ok(started, "brain 未在 10s 内启动：" + brain.log().slice(0, 600));
    const st = await brain.ask(1, QUESTION);
    assert.ok(st, "10s 内没有写回 state：" + brain.log().slice(-600));
    assert.equal(st.kind, "followup", "知库不可达应回落固定待补话术：" + JSON.stringify(st).slice(0, 200));
    assert.equal(st.followupNo, 1);
    assert.match(st.a, /待补第 1 号/);
    assert.ok(!/知库/.test(st.a), "本地兜底话术不得声称来自知库：" + st.a);
    const lines = fs.readFileSync(path.join(tmp, "followups.jsonl"), "utf8").split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0]).text, QUESTION);
  } finally {
    brain.child.kill();
    await new Promise((r) => setTimeout(r, 100));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
