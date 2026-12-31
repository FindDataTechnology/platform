// Route-level tests for /api/collab/memory (collab-memory-api/1).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerCollabMemoryRoutes } from "./collab-memory-routes.js";
import { makeFakeMemoryAdapters, makeFakeMemoryStore } from "../test/collab-memory-fakes.mjs";

const NOW = 1_800_000_000_000;

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
    routes,
  };
  app.call = async (method, p, { params = {}, query = {}, body = {}, headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === p)?.handler;
    assert.ok(handler, `route not registered: ${method} ${p}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; return this; },
      send(text) { this.sent = text; return this; },
      sendStatus(code) { this.statusCode = code; return this; },
    };
    await handler({ method, params, query, body, headers }, res);
    return res;
  };
  return app;
}

function makeFixture() {
  const store = makeFakeMemoryStore();
  const state = { writes: [], failMemory: false, failHealth: null };
  const adapters = makeFakeMemoryAdapters(state);
  const narrative = {
    narrativeId: "goal:g1",
    kind: "goal",
    subjectId: "g1",
    title: "目标：长期记忆写回",
    objective: "把摘要幂等回写永忆与文档库",
    status: "active",
    phase: "local_converging",
    summary: "进行中",
    nextAction: "继续迭代",
    evidence: [],
    metadata: { standards: [{ id: "std.arch", version: "3" }] },
    lastSeq: 2,
    createdAt: NOW - 10_000,
    updatedAt: NOW - 1_000,
  };
  const events = [
    { narrativeId: "goal:g1", eventId: "ev-1", seq: 1, kind: "goal_declared", title: "目标声明", body: "", refs: [], evidence: [], occurredAt: NOW - 5000 },
    { narrativeId: "goal:g1", eventId: "ev-2", seq: 2, kind: "progress", title: "写回核心完成", body: "核心测试通过", refs: [], evidence: [], occurredAt: NOW - 1000 },
  ];
  const narrativeStore = {
    async getNarrative(id) { return id === "goal:g1" ? narrative : null; },
    async listEvents() { return events; },
    async close() {},
  };
  return {
    currentUser: { email: "owner@t1", tenantId: "t1", groups: [] },
    store,
    state,
    adapters,
    narrativeStore,
  };
}

function register(fx, app) {
  registerCollabMemoryRoutes(app, {
    resolveUser: () => fx.currentUser,
    createStore: () => fx.store,
    createAdapters: () => fx.adapters,
    createNarrativeStore: () => fx.narrativeStore,
    now: () => NOW + 1000,
    env: {},
  });
}

test("memory routes: auth, writeback idempotency, narrative digest generation, tenant isolation", async () => {
  const app = makeApp();
  const fx = makeFixture();
  fx.currentUser = null;
  registerCollabMemoryRoutes(app, {
    resolveUser: () => fx.currentUser,
    createStore: () => fx.store,
    createAdapters: () => fx.adapters,
    createNarrativeStore: () => fx.narrativeStore,
    now: () => NOW,
    env: {},
  });

  const anon = await app.call("GET", "/api/collab/memory/stats");
  assert.equal(anon.statusCode, 401);
  const opt = await app.call("OPTIONS", "/api/collab/memory/writeback");
  assert.equal(opt.statusCode, 204);
  assert.match(opt.headers["access-control-allow-methods"], /POST/);

  fx.currentUser = { email: "owner@t1", tenantId: "t1", groups: [] };
  const digest = { digestId: "dig-http-1", narrativeId: "goal:g1", title: "观察摘要", text: "# 观察摘要\n\n- 核心已实现", eventIds: ["ev-1", "ev-2"], standardVersions: ["std.arch@3"], asOf: NOW };
  const post = await app.call("POST", "/api/collab/memory/writeback", { body: { digest } });
  assert.equal(post.statusCode, 200);
  assert.equal(post.body.ok, true);
  assert.equal(post.body.status, "succeeded");
  assert.equal(post.body.writebackOk, true);
  assert.equal(post.body.tenantId, "t1");
  assert.equal(post.body.digestId, "dig-http-1");
  assert.equal(post.body.metadata.narrativeId, "goal:g1");
  assert.equal(post.body.metadata.tenant, "t1");
  assert.deepEqual(post.body.metadata.eventIds, ["ev-1", "ev-2"]);
  assert.deepEqual(post.body.metadata.standardVersions, ["std.arch@3"]);
  assert.equal(post.body.results.length, 2);
  assert.ok(post.body.results.some((r) => r.target === "memory" && r.ref === "memory:collab:t1:dig-http-1"));
  assert.ok(post.body.results.some((r) => r.target === "knowledge" && r.ref === "knowledge:collab:t1:dig-http-1"));

  const replay = await app.call("POST", "/api/collab/memory/writeback", { body: { digest } });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.status, "succeeded");
  assert.ok(replay.body.results.every((r) => r.duplicate === true));
  assert.equal(fx.state.writes.length, 2);

  // Narrative digest generation: standards picked from narrative metadata, digestId generated.
  const fromNarrative = await app.call("POST", "/api/collab/memory/writeback", { body: { narrativeId: "goal:g1", kind: "weekly", to: NOW } });
  assert.equal(fromNarrative.statusCode, 200);
  assert.equal(fromNarrative.body.status, "succeeded");
  assert.ok(fromNarrative.body.digestId);
  assert.equal(fromNarrative.body.narrativeId, "goal:g1");
  assert.deepEqual(fromNarrative.body.metadata.standardVersions, ["std.arch@3"]);
  assert.ok(fromNarrative.body.metadata.eventIds.length >= 1);
  // previous digest entries superseded (not deleted), new active entry created.
  const active = fx.store.entries.filter((e) => e.tenantId === "t1" && e.status === "active");
  assert.equal(active.length, 2);
  assert.ok(fx.store.entries.some((e) => e.digestId === "dig-http-1" && e.status === "superseded" && e.supersededByDigestId === fromNarrative.body.digestId));

  // Cross tenant: writeback body tenantId=t2 from t1 actor → 403; digest.tenant mismatch → 403.
  const crossWrite = await app.call("POST", "/api/collab/memory/writeback", { body: { tenantId: "t2", digest: { ...digest, digestId: "dig-x" } } });
  assert.equal(crossWrite.statusCode, 403);
  assert.equal(crossWrite.body.error, "COLLAB_MEMORY_CROSS_TENANT");
  const crossDigest = await app.call("POST", "/api/collab/memory/writeback", { body: { digest: { ...digest, digestId: "dig-y", tenantId: "t2" } } });
  assert.equal(crossDigest.statusCode, 403);
  const crossSearch = await app.call("GET", "/api/collab/memory/search", { query: { tenantId: "t2", q: "摘要" } });
  assert.equal(crossSearch.statusCode, 403);
  const crossJobs = await app.call("GET", "/api/collab/memory/writebacks", { query: { tenantId: "t2" } });
  assert.equal(crossJobs.statusCode, 403);

  // Platform admin may read other tenants.
  fx.currentUser = { email: "root@local", tenantId: "t1", groups: ["platform-admin"] };
  const adminRead = await app.call("GET", "/api/collab/memory/stats", { query: { tenantId: "t2" } });
  assert.equal(adminRead.statusCode, 200);
  assert.equal(adminRead.body.tenantId, "t2");
  assert.equal(adminRead.body.entries.total, 0);

  // Invalid input / missing narrative.
  fx.currentUser = { email: "owner@t1", tenantId: "t1", groups: [] };
  const bad = await app.call("POST", "/api/collab/memory/writeback", { body: {} });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error, "COLLAB_MEMORY_INVALID");
  const missing = await app.call("POST", "/api/collab/memory/writeback", { body: { narrativeId: "goal:nope" } });
  assert.equal(missing.statusCode, 404);
});

test("memory routes: adapter failure is retriable over HTTP; search audit & degraded/unavailable", async () => {
  const app = makeApp();
  const fx = makeFixture();
  fx.currentUser = { email: "owner@t1", tenantId: "t1", groups: [] };
  register(fx, app);

  const digest = { digestId: "dig-retry-1", narrativeId: "goal:g1", title: "重试摘要", text: "# 重试摘要\n\n- 写回失败后重试", standardVersions: ["std.arch@3"], asOf: NOW };
  fx.state.failMemory = true;
  const failed = await app.call("POST", "/api/collab/memory/writeback", { body: { digest } });
  assert.equal(failed.statusCode, 200, "adapter failure must not 500 or break caller");
  assert.equal(failed.body.status, "partial");
  assert.equal(failed.body.writebackOk, false);
  assert.equal(failed.body.retriable, true);
  assert.equal(failed.body.results.find((r) => r.target === "memory").status, "failed");
  assert.equal(failed.body.results.find((r) => r.target === "knowledge").status, "succeeded");

  const jobs = await app.call("GET", "/api/collab/memory/writebacks", { query: { digestId: "dig-retry-1" } });
  assert.equal(jobs.statusCode, 200);
  assert.equal(jobs.body.jobs.find((j) => j.target === "memory").status, "failed");

  fx.state.failMemory = false;
  const retry = await app.call("POST", "/api/collab/memory/retry", { body: { digestId: "dig-retry-1" } });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.body.retried, true);
  assert.equal(retry.body.status, "succeeded");
  assert.equal(retry.body.results.length, 1);
  assert.equal(retry.body.results[0].target, "memory");
  assert.equal(retry.body.results[0].status, "succeeded");
  const retryMissing = await app.call("POST", "/api/collab/memory/retry", { body: { digestId: "nope" } });
  assert.equal(retryMissing.statusCode, 404);

  // Search: ok status + tenant-scoped citations + audit.
  const search = await app.call("GET", "/api/collab/memory/search", { query: { narrativeId: "goal:g1", q: "重试摘要" } });
  assert.equal(search.statusCode, 200);
  assert.equal(search.body.status, "ok");
  assert.equal(search.body.degraded, false);
  assert.equal(search.body.tenantId, "t1");
  assert.ok(search.body.citations.length >= 2);
  assert.ok(search.body.citations.every((c) => c.tenantId === "t1"));
  assert.ok(search.body.citations.some((c) => c.kind === "memory" && c.ref === "memory:collab:t1:dig-retry-1"));
  assert.equal(search.body.audit.audited, true);
  assert.ok(search.body.audit.retrievalId);

  const retrievals = await app.call("GET", "/api/collab/memory/retrievals", { query: { narrativeId: "goal:g1" } });
  assert.equal(retrievals.statusCode, 200);
  assert.ok(retrievals.body.retrievals.some((r) => r.retrievalId === search.body.audit.retrievalId && r.status === "ok"));

  // Degraded with local citations when adapters down.
  fx.state.failHealth = "both";
  const degraded = await app.call("GET", "/api/collab/memory/search", { query: { narrativeId: "goal:g1", q: "重试摘要" } });
  assert.equal(degraded.statusCode, 200);
  assert.equal(degraded.body.status, "degraded");
  assert.equal(degraded.body.degraded, true);
  assert.equal(degraded.body.available, true);
  assert.equal(degraded.body.sources.memory.status, "unavailable");
  assert.equal(degraded.body.sources.knowledge.status, "unavailable");
  assert.ok(degraded.body.citations.length >= 2, "local indexed citations still returned under degraded");
  assert.match(degraded.body.reason, /fd-memory-down|doc-down/);

  // Other tenant has no entries + adapters down → unavailable, no fabricated citations.
  fx.currentUser = { email: "owner@t2", tenantId: "t2", groups: [] };
  const unavailable = await app.call("GET", "/api/collab/memory/search", { query: { narrativeId: "goal:g1", q: "重试摘要" } });
  assert.equal(unavailable.statusCode, 200);
  assert.equal(unavailable.body.tenantId, "t2");
  assert.equal(unavailable.body.status, "unavailable");
  assert.equal(unavailable.body.available, false);
  assert.equal(unavailable.body.citations.length, 0);
  assert.ok(!JSON.stringify(unavailable.body.citations).includes("dig-retry-1"));
});

test("work-narratives board consumes collab-memory search/writeback faces", () => {
  const html = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "web/public/work-narratives.html"), "utf8");
  for (const needle of [
    "/api/collab/memory/search",
    "/api/collab/memory/writeback",
    "renderMemoryPanel",
    "loadMemoryPanel",
    "writebackDigest",
    "回写记忆/文档库",
    "memory-panel",
    "data-memory-writeback",
    "检索不可用",
    "检索降级",
    "已审计",
  ]) assert.ok(html.includes(needle), `board missing ${needle}`);
});