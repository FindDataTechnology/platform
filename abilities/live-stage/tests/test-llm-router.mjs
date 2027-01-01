// 大模型分派 + 兜底（llm-router.mjs）的单测：起一个本地 mock 网关，验证三路分派、坏输出、上游 500 熔断、
// 以及 intro 的 probe / composeById / catalog。
// 运行：node tests/test-llm-router.mjs
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-llm-"));
process.env.LIVE_CONTENT = path.join(STAGE, "content");
process.env.LIVE_FOLLOWUPS = path.join(tmp, "followups.jsonl");

let hits = 0;
let lastReq = null;
const seen429 = {};
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hits++;
    const j = JSON.parse(body || "{}");
    lastReq = j;
    const sys = j.messages?.[0]?.content || "";
    const text = String(j.messages?.[1]?.content || "").replace(/^弹幕：/, "");
    const send = (code, content) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    };
    if (/上游挂了/.test(text)) { res.writeHead(500); res.end("boom"); return; }
    // 模拟上游限流：同一条文本第一次 429，第二次正常
    if (/限流重试/.test(text) && !seen429[text]) { seen429[text] = 1; res.writeHead(429); res.end("rate limited"); return; }
    // 模拟老网关：不认 reasoning 字段 → 400，路由应去掉该字段重试一次
    if (/网关不认reasoning/.test(text) && j.reasoning) { res.writeHead(400); res.end("unknown field reasoning"); return; }
    // 模拟 reasoning 型模型：max_tokens 被思考吃光 → content 为 null、只有 reasoning
    if (/只思考不回答/.test(text)) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: null, reasoning: "思考中..." } }] }));
      return;
    }
    if (/乱码/.test(text)) return send(200, "哈哈哈不是 JSON");
    if (sys.includes("弹幕分派器")) {
      if (/看产品/.test(text)) return send(200, JSON.stringify({ route: "corpus", item: "product-tour", why: "想看演示" }));
      if (/天空/.test(text)) return send(200, JSON.stringify({ route: "llm", why: "泛常识" }));
      if (/不存在/.test(text)) return send(200, JSON.stringify({ route: "corpus", item: "no-such-id", why: "坏id" }));
      return send(200, JSON.stringify({ route: "followup", why: "闲聊" }));
    }
    if (/资料不足/.test(text)) return send(200, JSON.stringify({ fallback: true }));
    return send(200, JSON.stringify({ answer: "天空看起来是蓝的，是因为大气把阳光里的蓝光散射得最厉害。" }));
  });
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const envFile = path.join(tmp, "llm.env");
fs.writeFileSync(envFile, `LLM_ENABLED=1\nLLM_BASE_URL=http://127.0.0.1:${port}\nLLM_API_KEY=test\nLLM_MODEL=mock\nLLM_TIMEOUT_MS=2000\n`);
process.env.LLM_ENV = envFile;
process.env.LLM_AUDIT = path.join(tmp, "llm-audit.jsonl");

const router = await import(pathToFileURL(path.join(STAGE, "llm-router.mjs")).href);
const intro = await import(pathToFileURL(path.join(STAGE, "intro.mjs")).href);
const cat = intro.catalog("live");
const catWithIds = { items: cat.items };

test("catalog 给出全部语料（含 id/关键词/开场句/正文）", () => {
  assert.ok(cat.items.length >= 40, "应至少有 40 条语料");
  const pt = cat.items.find((x) => x.id === "product-tour");
  assert.ok(pt && pt.k.includes("演示"), "product-tour 关键词应有「演示」");
  assert.ok(pt.body.length > 5);
});

test("route=corpus：大模型只看目录选 id，措辞仍走固定语料（probe 不登记待补）", async () => {
  router.resetCircuit();
  const r = await router.route("你们那个东西能给我看产品不", catWithIds);
  assert.equal(r.route, "corpus");
  assert.equal(r.item, "product-tour");
  const c = intro.composeById("live", r.item, "你们那个东西能给我看产品不");
  assert.ok(c && c.id === "product-tour" && c.speech.includes("录屏"), "应组出 product-tour 的固定话术");
  assert.ok(c.intent && c.intent.startsWith("video:"), "应带 video 舞台意图");
});

test("route=llm：语料答不了的泛问题由大模型依据已核实资料兜底", async () => {
  router.resetCircuit();
  const r = await router.route("为什么天空是蓝色的", catWithIds);
  assert.equal(r.route, "llm");
  assert.ok(r.answer.includes("蓝"), "answer=" + r.answer);
  assert.ok(/[。！？]$/.test(r.answer));
});

test("route=followup：模型判定该待补", async () => {
  router.resetCircuit();
  const r = await router.route("今天天气怎么样", catWithIds);
  assert.equal(r.route, "followup");
});

test("坏 id / 坏 JSON / 资料不足 → 一律回落 followup，不抛错", async () => {
  for (const t of ["给我一个不存在的", "乱码测试乱码", "你说资料不足吧"]) {
    router.resetCircuit();
    const r = await router.route(t, catWithIds);
    assert.equal(r.route, "followup", t + " => " + JSON.stringify(r));
  }
});

test("上游 500 → 回落 followup 且熔断，下一次直接 circuit-open 不再打网关", async () => {
  router.resetCircuit();
  const before = hits;
  const r1 = await router.route("上游挂了", catWithIds);
  assert.equal(r1.route, "followup");
  assert.equal(r1.via, "error");
  assert.equal(hits, before + 1);
  const r2 = await router.route("随便问问", catWithIds);
  assert.equal(r2.via, "circuit-open");
  assert.equal(hits, before + 1, "熔断期间不应再请求网关");
  router.resetCircuit();
});

test("intro.answer probe：未命中返回 miss 且不写待补；正式调用才登记", () => {
  const miss = intro.answer("完全没听过的词xyzzy", "", "live", { probe: true });
  assert.equal(miss.kind, "miss");
  assert.equal(fs.existsSync(process.env.LIVE_FOLLOWUPS), false, "probe 不应登记待补");
  const hit = intro.answer("给我演示下你们的解决方案", "", "live", { probe: true });
  assert.equal(hit.id, "product-tour", "关键词「演示」应命中 product-tour，而不是进待补");
});

test("请求体默认带 reasoning:{enabled:false} 关思考（本网关 flash 是 reasoning 型）", async () => {
  router.resetCircuit();
  await router.route("今天天气怎么样", catWithIds);
  assert.deepEqual(lastReq && lastReq.reasoning, { enabled: false });
});

test("仅 reasoning 没有 content → 报错回落 followup（via=error），不把思考当回答", async () => {
  router.resetCircuit();
  const r = await router.route("只思考不回答", catWithIds);
  assert.equal(r.route, "followup");
  assert.equal(r.via, "error");
  assert.match(r.error, /仅 reasoning/);
  router.resetCircuit();
});

test("老网关 400 不认 reasoning → 自动去掉该字段重试一次并成功", async () => {
  router.resetCircuit();
  const before = hits;
  const r = await router.route("网关不认reasoning", catWithIds);
  assert.equal(hits, before + 2, "应恰好请求两次（带字段 400 → 去掉重试）");
  assert.equal(r.via, "llm", JSON.stringify(r));
  assert.equal(lastReq.reasoning, undefined);
  router.resetCircuit();
});

test("LLM_REASONING=on 时不发 reasoning 字段", async () => {
  const orig = fs.readFileSync(envFile, "utf8");
  fs.writeFileSync(envFile, orig + "LLM_REASONING=on\n");
  try {
    router.resetCircuit();
    await router.route("今天天气怎么样", catWithIds);
    assert.equal(lastReq && "reasoning" in lastReq, false);
  } finally {
    fs.writeFileSync(envFile, orig);
    router.resetCircuit();
  }
});

test("网关 429 限流 → 等 500ms 重试一次即恢复，不触发熔断", async () => {
  router.resetCircuit();
  const before = hits;
  const r = await router.route("限流重试一下", catWithIds);
  assert.equal(hits, before + 2, "应恰好请求两次（429 → 重试成功）");
  assert.equal(r.via, "llm", JSON.stringify(r));
  assert.equal(router.circuitState().open, false, "不应熔断");
  router.resetCircuit();
});

test("intro.answer forceFollowup：大模型判待补时跳过关键词命中，直接登记待补", () => {
  const cnt = () => (fs.existsSync(process.env.LIVE_FOLLOWUPS) ? fs.readFileSync(process.env.LIVE_FOLLOWUPS, "utf8").split(/\r?\n/).filter(Boolean).length : 0);
  const before = cnt();
  const r = intro.answer("给我演示下你们的解决方案", "", "live", { forceFollowup: true });
  assert.equal(r.kind, "followup", "forceFollowup 下不应被 product-tour 关键词接走");
  assert.ok(r.followupNo >= 1);
  assert.equal(cnt(), before + 1, "应登记一条待补");
});

test.after(() => server.close());
