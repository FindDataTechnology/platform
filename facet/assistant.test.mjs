// 观测助手：LLM 配置解析、快照上下文压缩、/api/assistant/chat 流式转发。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveLlmConfig, buildAssistantContext, registerAssistantRoutes, DEFAULT_ASSISTANT_MODEL } from "./assistant-routes.js";

const NOW = Date.UTC(2026, 11, 22, 11, 5, 33); // 2026-12-22 19:05:33 +08:00

test("resolveLlmConfig: env 覆盖优先，否则读 provider 文件并校验默认模型", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "assistant-cfg-"));
  const file = path.join(dir, "llm-providers.json");
  writeFileSync(file, JSON.stringify({ providers: [{ id: "finddata", type: "openai-completions", baseUrl: "https://example.test/v1", apiKey: "sk-test", models: [{ id: "m-a" }, { id: DEFAULT_ASSISTANT_MODEL }] }] }));
  try {
    const fromFile = resolveLlmConfig({ env: {}, providerFile: file });
    assert.equal(fromFile.ok, true);
    assert.equal(fromFile.baseUrl, "https://example.test/v1");
    assert.equal(fromFile.model, DEFAULT_ASSISTANT_MODEL);
    assert.equal(fromFile.providerId, "finddata");

    const fallbackModel = resolveLlmConfig({ env: {}, providerFile: file, readFile: () => JSON.stringify({ providers: [{ id: "p", baseUrl: "https://x/v1", apiKey: "k", models: [{ id: "only-model" }] }] }) });
    assert.equal(fallbackModel.ok, true);
    assert.equal(fallbackModel.model, "only-model");

    const fromEnv = resolveLlmConfig({ env: { FACET_ASSISTANT_BASE_URL: "https://env.test/v1", FACET_ASSISTANT_API_KEY: "sk-env", FACET_ASSISTANT_MODEL: "env-model" }, providerFile: file });
    assert.equal(fromEnv.ok, true);
    assert.equal(fromEnv.source, "env");
    assert.equal(fromEnv.baseUrl, "https://env.test/v1");
    assert.equal(fromEnv.model, "env-model");

    const missing = resolveLlmConfig({ env: {}, providerFile: path.join(dir, "nope.json") });
    assert.equal(missing.ok, false);
    assert.equal(missing.error, "no_provider_config");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildAssistantContext: 压缩工位/运行时/收尾快照，异常与缺数据如实写", () => {
  const slots = {
    ok: true,
    workers: 18,
    target: 18,
    claims: 2,
    queue: 22,
    supervisors: 1,
    working: 18,
    preparing: 3,
    liveSessions: { total: 3, byHarness: { "codex-acp": 2, "doubao-acp": 1 }, slotsLive: 1 },
    budgetRefusals: { windowMinutes: 15, total: 35, byReason: { "max-new-per-hour-for-harness": 35 } },
    slots: [
      { slot: "slot-p6843-2", status: "working", mode: "rework", change: "sqlite-to-postgres-migration", ageMs: 476_283, priority: 0, completions: 19, avgSecs: 133, pid: 4321, lastEvent: { type: "claimed", text: "领到 rework|sqlite-to-postgres-migration（priority=0）" } },
      { slot: "slot-p6843-7", status: "stale", mode: "pool", change: "edge-entry", ageMs: 900_000, pid: 555 },
      { slot: null, status: "idle" },
    ],
    planPreview: [{ changeId: "beta-change", mode: "pool", priority: 5 }],
    planUpdatedAt: NOW - 5_000,
  };
  const metrics = { ok: true, requests1m: 42, qps1m: 0.7, errorRate5m: 0, latencyP50Ms: 10, latencyP95Ms: 22, avgMs: 14, rssBytes: 109_857_280, uptimeSec: 94, requestsTotal: 130 };
  const retro = { ok: true, bucket: "2026-12-22", metrics: { settle_ok_rate: 0.52, first_pass_rate: 0.89, rework_rate: 0.05, gate_pass_code: 0.93, review_pass_rate: 0.19, settled_total: 73, settled_ok: 38, rework_cards: 4, first_pass_cards: 65, gate_total: 24, gate_pass: 22, gate_infra_red: 1, timeout_events: 18 }, top_block_reasons: [{ key: "unknown:acceptance", count: 30 }], closing_tags_top: [{ key: "reason:ok", count: 38 }] };
  const ctx = buildAssistantContext({ slots, metrics, retro, now: NOW });
  for (const needle of ["2026-12-22 19:05:33", "workers=18/18", "claims=2", "queue=22", "真实在跑会话 live=3（codex-acp=2 doubao-acp=1）", "working=18（只认真实 agent 回合/台账 running 卡），preparing=3（已领 claim 但未起会话）", "预算拒绝近 15 分钟 35 次：max-new-per-hour-for-harness×35", "#2 rework|sqlite-to-postgres-migration", "已跑=7.9分", "异常工位 1 个", "slot-p6843-7 状态=stale", "空闲占位=1 个", "pool|beta-change(p5)", "近1分钟请求=42", "5xx错误率=0.0%", "收尾ok率=52.0%", "返工率=5.0%", "代码级gate通过率=93.0%", "审核通过率=19.0%", "unknown:acceptance(30)", "reason:ok(38)"]) {
    assert.ok(ctx.includes(needle), `context should include ${needle}`);
  }
  const degraded = buildAssistantContext({ slots: { ok: false, error: "slots_unreadable" }, metrics: null, retro: { ok: true, bucket: null, empty: "tide_db_missing" }, now: NOW });
  assert.ok(degraded.includes("工位数据不可用：slots_unreadable"));
  assert.ok(degraded.includes("运行时数据不可用"));
  assert.ok(degraded.includes("暂无日桶快照（tide_db_missing）"));
});

function fakeRes() {
  return {
    headers: {},
    chunks: [],
    statusCode: 200,
    writableEnded: false,
    jsonBody: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.jsonBody = o; this.writableEnded = true; return this; },
    write(s) { this.chunks.push(s); return true; },
    end() { this.writableEnded = true; },
    flushHeaders() {},
    on() {},
    off() {},
  };
}

function sseResponse(text) {
  const enc = new TextEncoder();
  return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(text)); c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function wiring(overrides = {}) {
  const app = { routes: {}, post(p, h) { this.routes[p] = h; } };
  const calls = [];
  const deps = {
    resolveUser: () => ({ email: "local@finddata" }),
    readSlotsSnapshot: async () => ({ ok: true, workers: 18, target: 18, claims: 1, queue: 2, supervisors: 1, slots: [{ slot: "slot-p1-2", status: "working", mode: "rework", change: "alpha-change", ageMs: 300_000, priority: 0, completions: 3, avgSecs: 120, pid: 999, lastEvent: { type: "claimed", text: "领到 rework|alpha-change" } }], planPreview: [{ changeId: "beta", mode: "pool", priority: 5 }], planUpdatedAt: NOW }),
    getMetrics: () => ({ ok: true, requests1m: 5, qps1m: 0.1, errorRate5m: 0, latencyP50Ms: 9, latencyP95Ms: 20, rssBytes: 100_000_000, uptimeSec: 60 }),
    readRetro: () => ({ ok: true, bucket: "2026-12-22", metrics: { settle_ok_rate: 0.52 }, closing_tags_top: [], top_block_reasons: [] }),
    llmConfig: () => ({ ok: true, baseUrl: "https://llm.test/v1", apiKey: "sk-test", model: "m-flash", providerId: "test" }),
    fetchImpl: async (url, init) => { calls.push({ url, init }); return sseResponse('data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: {"choices":[{"delta":{"content":"，在岗"}}]}\n\ndata: [DONE]\n\n'); },
    now: () => NOW,
    ...overrides,
  };
  registerAssistantRoutes(app, deps);
  return { handler: app.routes["/api/assistant/chat"], calls };
}

test("POST /api/assistant/chat: 流式转发 delta/done，上游带快照 system prompt", async () => {
  const { handler, calls } = wiring();
  const res = fakeRes();
  await handler({ body: { messages: [{ role: "user", content: "现在谁在岗？" }] } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["content-type"], "text/event-stream; charset=utf-8");
  const events = res.chunks.filter((c) => c.startsWith("data: ")).map((c) => JSON.parse(c.slice(6)));
  assert.equal(events[0].snapshotTime, "19:05:33");
  assert.equal(events.filter((e) => e.delta).map((e) => e.delta).join(""), "你好，在岗");
  assert.equal(events.at(-1).done, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith("/chat/completions"));
  assert.equal(calls[0].init.headers.authorization, "Bearer sk-test");
  const payload = JSON.parse(calls[0].init.body);
  assert.equal(payload.model, "m-flash");
  assert.equal(payload.stream, true);
  assert.equal(payload.messages[0].role, "system");
  assert.ok(payload.messages[0].content.includes("alpha-change"));
  assert.deepEqual(payload.messages.at(-1), { role: "user", content: "现在谁在岗？" });
});

test("POST /api/assistant/chat: 401/400/503/502 错误分支", async () => {
  {
    const { handler } = wiring({ resolveUser: () => null });
    const res = fakeRes();
    await handler({ body: { messages: [{ role: "user", content: "hi" }] } }, res);
    assert.equal(res.statusCode, 401);
  }
  {
    const { handler } = wiring();
    const res = fakeRes();
    await handler({ body: { messages: [] } }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.jsonBody.error, "bad_request");
  }
  {
    const { handler } = wiring({ llmConfig: () => ({ ok: false, error: "no_provider_config" }) });
    const res = fakeRes();
    await handler({ body: { messages: [{ role: "user", content: "hi" }] } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.jsonBody.error, "assistant_unconfigured");
  }
  {
    const { handler } = wiring({ fetchImpl: async () => new Response("upstream boom", { status: 500 }) });
    const res = fakeRes();
    await handler({ body: { messages: [{ role: "user", content: "hi" }] } }, res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.jsonBody.error, "assistant_upstream_error");
    assert.equal(res.jsonBody.status, 500);
  }
});