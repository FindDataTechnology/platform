// 验收 S-live-answer-or-defer A2（大脑级真链路）：关键词没接住的弹幕交给大模型三路分派——
//   route=corpus → 选中的语料仍走固定三段组稿（kind=llm-route）
//   route=llm    → 依据语料正文兜底口播（kind=llm-answer）
//   route=followup → 固定待补话术并登记待补（同一问题只记一条）
// 真跑路径：真起 live-stage/server/brain.mjs 子进程（LIVE_DRY=1）→ 真读 live-stage/content 语料目录 →
// 真调分层 live-stage/server/llm-router.mjs（HTTP 打回环 mock 网关）→ 真写 state.json / out/llm-audit.jsonl / followups.jsonl。
// 只有大模型网关是回环 mock（127.0.0.1 随机端口），故 evidenceMode=mixed（与 test-llm-router.mjs 同一约定）。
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

const active = JSON.parse(fs.readFileSync(path.join(STAGE, "content", "active.json"), "utf8"));
const corpus = JSON.parse(fs.readFileSync(path.join(STAGE, "content", "corpora", active.live), "utf8"));
const byId = new Map(corpus.items.map((it) => [it.id, it]));
const clean = (s) => {
  const t = String(s || "").trim();
  if (!t) return "";
  return /[。！？…]$/.test(t) ? t : t + "。";
};

let hits = 0;
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hits += 1;
    const j = JSON.parse(body || "{}");
    const sys = j.messages?.[0]?.content || "";
    const text = String(j.messages?.[1]?.content || "").replace(/^弹幕：/, "");
    const send = (content) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    };
    if (sys.includes("弹幕分派器")) {
      // 只靠语义（mock 内置判定）分派：非关键词命中的口语说法 → 选语料 product-tour
      if (/瞅一眼/.test(text)) return send(JSON.stringify({ route: "corpus", item: "product-tour", why: "想看演示" }));
      if (/天空/.test(text)) return send(JSON.stringify({ route: "llm", why: "泛常识" }));
      // 关键词层会误命中（「大模型」→ models 条），大模型先分派时应判 llm
      if (/普通程序/.test(text)) return send(JSON.stringify({ route: "llm", why: "泛常识" }));
      return send(JSON.stringify({ route: "followup", why: "闲聊" }));
    }
    if (/天空/.test(text)) return send(JSON.stringify({ answer: "天空看起来是蓝的，是因为大气把阳光里的蓝光散射得最厉害。" }));
    if (/普通程序/.test(text)) return send(JSON.stringify({ answer: "大模型是概率生成，普通程序是确定逻辑，这是两回事。" }));
    return send(JSON.stringify({ fallback: true }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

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

test("关键词没接住的弹幕经分层 llm-router 三路分派：选语料 / 兜底口播 / 记待补（真子进程 LIVE_DRY + 回环 mock 网关）", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-brain-llm-"));
  const danmaku = path.join(tmp, "danmaku.jsonl");
  const statePath = path.join(tmp, "state.json");
  const followups = path.join(tmp, "followups.jsonl");
  fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
  fs.writeFileSync(danmaku, "");
  // 运行态配置：llm.env 落在 LIVE_STAGE_ROOT/config 下（分层 llm-router 的默认位置）
  fs.writeFileSync(
    path.join(tmp, "config", "llm.env"),
    `LLM_ENABLED=1\nLLM_BASE_URL=http://127.0.0.1:${port}\nLLM_API_KEY=test\nLLM_MODEL=mock\nLLM_TIMEOUT_MS=3000\n`
  );

  const child = spawn(process.execPath, [BRAIN], {
    env: {
      ...process.env,
      LIVE_DRY: "1",
      LIVE_STAGE_ROOT: tmp,
      LIVE_DANMAKU: danmaku,
      LIVE_STATE: statePath,
      LIVE_PERSONA: path.join(tmp, "persona.json"),
      LIVE_OUT: path.join(tmp, "out"),
      LIVE_FOLLOWUPS: followups,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));

  try {
    const started = await waitFor(() => /brain v5 started/.test(log), 10000);
    assert.ok(started, "brain 未在 10s 内启动：" + log.slice(0, 600));

    const say = async (idx, q) => {
      fs.appendFileSync(danmaku, JSON.stringify({ user: "tester", text: q }) + "\n");
      const st = await waitFor(() => {
        const s = JSON.parse(fs.readFileSync(statePath, "utf8"));
        return s && s.count === idx && s.speaking === false && s.q && s.q.text === q ? s : null;
      }, 10000);
      assert.ok(st, `第 ${idx} 条弹幕「${q}」10s 内没有写回 state：` + log.slice(-600));
      return st;
    };

    // 1) route=corpus：模型选了 product-tour，措辞仍走固定语料三段
    const q1 = "你们那个东西能给我瞅一眼不";
    const s1 = await say(1, q1);
    const pt = byId.get("product-tour");
    assert.equal(s1.kind, "llm-route", "应标记为 llm 分派选语料");
    assert.equal(s1.routedBy, "llm");
    assert.equal(s1.obj, "product-tour");
    assert.equal(s1.a, [clean(pt.hook), clean(pt.body), clean(pt.cta)].join(""), "播出的仍必须是该条目的三段固定话术");

    // 2) route=llm：语料答不了的泛问题由大模型依据已核实资料兜底口播
    const s2 = await say(2, "为什么天空是蓝色的");
    assert.equal(s2.kind, "llm-answer");
    assert.equal(s2.routedBy, "llm");
    assert.ok(s2.a.includes("蓝"), "兜底回答应来自模型输出：" + s2.a);
    assert.ok(/[。！？]$/.test(s2.a));

    // 3) route=followup：模型判定待补 → 固定待补话术 + 登记待补第 1 号
    const q3 = "今天天气怎么样";
    const s3 = await say(3, q3);
    assert.equal(s3.kind, "followup");
    assert.equal(s3.followupNo, 1);
    assert.match(s3.a, /待补第 1 号/);
    const lines = fs.readFileSync(followups, "utf8").split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 1, "待补只记一条");
    assert.equal(JSON.parse(lines[0]).text, q3);

    // 4) 大模型先分派（第一道闸）：含「大模型」关键词的弹幕不再被关键词层误拉到 models 条，交给大模型判 llm 兜底
    const q4 = "大模型和普通程序有什么区别";
    const s4 = await say(4, q4);
    assert.equal(s4.kind, "llm-answer", "应由大模型判 llm 而不是关键词误命中 models：" + JSON.stringify({ kind: s4.kind, obj: s4.obj }));
    assert.ok(s4.a.includes("确定逻辑"), "兜底回答应来自模型输出：" + s4.a);

    // 3 条分派都写审计（out/llm-audit.jsonl），一条一条可复盘
    const audit = fs.readFileSync(path.join(tmp, "out", "llm-audit.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(audit.map((a) => a.route), ["corpus", "llm", "followup", "llm"]);
    assert.equal(audit[0].item, "product-tour");
    assert.ok(hits >= 5, "网关应被真打到（分类 4 次 + 兜底生成 2 次）：" + hits);
    assert.match(log, /\[llm\] 分派 corpus via=llm item=product-tour/);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 100));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("大模型不可用（LLM_ENABLED=0）→ 回落固定语料关键词探测，关键词命中照常作答", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-brain-llmoff-"));
  const danmaku = path.join(tmp, "danmaku.jsonl");
  const statePath = path.join(tmp, "state.json");
  const followups = path.join(tmp, "followups.jsonl");
  fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
  fs.writeFileSync(danmaku, "");
  fs.writeFileSync(path.join(tmp, "config", "llm.env"), "LLM_ENABLED=0\n");

  const child = spawn(process.execPath, [BRAIN], {
    env: {
      ...process.env,
      LIVE_DRY: "1",
      LIVE_STAGE_ROOT: tmp,
      LIVE_DANMAKU: danmaku,
      LIVE_STATE: statePath,
      LIVE_PERSONA: path.join(tmp, "persona.json"),
      LIVE_OUT: path.join(tmp, "out"),
      LIVE_FOLLOWUPS: followups,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));

  try {
    const started = await waitFor(() => /brain v5 started/.test(log), 10000);
    assert.ok(started, "brain 未在 10s 内启动：" + log.slice(0, 600));
    fs.appendFileSync(danmaku, JSON.stringify({ user: "tester", text: "你是谁" }) + "\n");
    const st = await waitFor(() => {
      const s = JSON.parse(fs.readFileSync(statePath, "utf8"));
      return s && s.count === 1 && s.speaking === false && s.q && s.q.text === "你是谁" ? s : null;
    }, 10000);
    assert.ok(st, "10s 内没有写回 state：" + log.slice(-600));
    assert.equal(st.kind, "object", "应由固定语料关键词接住");
    assert.equal(st.obj, "whoami");
    assert.match(log, /\[llm\] 分派 followup via=disabled/);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 100));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test.after(() => server.close());
