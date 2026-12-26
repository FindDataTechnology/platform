// Route-level tests for /api/work-narratives (work-narrative-api/1).
import test from "node:test";
import assert from "node:assert/strict";
import { registerWorkNarrativeRoutes } from "./narrative-routes.js";
import { buildNarrativeDigest, normalizeEvent, normalizeNarrative } from "../lib/work-narrative.js";

const NOW = 1_800_000_000_000;

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
    routes,
  };
  app.call = async (method, path, { params = {}, query = {}, body = {}, hostname = "127.0.0.1", headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === path)?.handler;
    assert.ok(handler, `route not registered: ${method} ${path}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      ended: false,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; this.ended = true; return this; },
      send(text) { this.sent = text; this.ended = true; return this; },
      sendStatus(code) { this.statusCode = code; this.ended = true; return this; },
    };
    await handler({ method, params, query, body, hostname, headers }, res);
    return res;
  };
  return app;
}

function makeFixture() {
  const narrative = normalizeNarrative({
    kind: "goal",
    subjectId: "g1",
    space: "tide",
    title: "目标：叙事看板",
    status: "active",
    phase: "local_converging",
    summary: "进行中 · 第 1 轮",
    nextAction: "继续执行",
    evidence: [{ label: "候选", value: "c1" }],
    createdAt: NOW - 10_000,
    updatedAt: NOW - 1_000,
  });
  narrative.topicRoomId = "zy_room1";
  narrative.topicSyncState = "synced";
  const events = [
    normalizeEvent({ narrativeId: narrative.narrativeId, eventId: "ev-1", seq: 1, kind: "goal_declared", title: "目标声明", occurredAt: NOW - 8_000, evidence: [{ label: "goal", value: "g1" }] }),
    normalizeEvent({ narrativeId: narrative.narrativeId, eventId: "ev-2", seq: 2, kind: "round_started", title: "第 1 轮开始", occurredAt: NOW - 2_000 }),
  ];
  const calls = { listNarratives: [], markRead: [], createDigest: [], closed: 0 };
  const state = { narrative, events, digests: [], lastReadSeq: 0, fail: null };
  const store = {
    async listNarratives(filters) {
      calls.listNarratives.push(filters);
      if (state.fail) throw state.fail;
      return [{ ...state.narrative, lastSeq: state.events.length, lastReadSeq: state.lastReadSeq, unreadCount: state.events.length - state.lastReadSeq }];
    },
    async narrativeFacets() {
      return { total: 1, unread: state.events.length - state.lastReadSeq, byKind: { goal: 1 }, byStatus: { active: 1 } };
    },
    async getNarrative(id) {
      if (id !== state.narrative.narrativeId) return null;
      return { ...state.narrative, lastSeq: state.events.length, lastReadSeq: state.lastReadSeq, unreadCount: state.events.length - state.lastReadSeq };
    },
    async listEvents() { return state.events; },
    async listDigests() { return state.digests; },
    async markRead(reader, narrativeId, seq, at) {
      calls.markRead.push({ reader, narrativeId, seq, at });
      state.lastReadSeq = seq === null || seq === undefined ? state.events.length : Math.min(state.events.length, Number(seq));
      return { lastSeq: state.events.length, lastReadSeq: state.lastReadSeq, unreadCount: state.events.length - state.lastReadSeq };
    },
    async createDigest(narrativeId, opts) {
      calls.createDigest.push({ narrativeId, ...opts });
      const digest = buildNarrativeDigest({ narrative: state.narrative, events: state.events, ...opts });
      state.digests = [{ ...digest }];
      return { ...digest };
    },
    async close() { calls.closed += 1; },
  };
  return { narrative, events, calls, state, store };
}

test("GET /api/work-narratives requires auth and maps filters + labels + topicUrl", async () => {
  const app = makeApp();
  const fx = makeFixture();
  let created = 0;
  registerWorkNarrativeRoutes(app, {
    resolveUser: (req) => (req.headers.authorization === "ok" ? { email: "owner@local" } : null),
    createStore: () => { created += 1; return fx.store; },
    now: () => NOW,
    env: {},
  });
  const anon = await app.call("GET", "/api/work-narratives", { query: {} });
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.body.error, "Authentication required");
  assert.equal(created, 0, "anonymous request never opens a store");

  const res = await app.call("GET", "/api/work-narratives", {
    headers: { authorization: "ok" },
    query: { kind: "goal", status: "active", space: "tide", q: "叙事", unread: "1", limit: "25" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "work-narrative-api/1");
  assert.equal(res.body.reader, "owner@local");
  assert.equal(res.body.count, 1);
  assert.equal(res.body.facets.total, 1);
  assert.equal(res.body.topicBaseUrl, "http://127.0.0.1:3273");
  assert.equal(res.body.narratives[0].kindLabel, "目标");
  assert.equal(res.body.narratives[0].statusLabel, "进行中");
  assert.equal(res.body.narratives[0].topicUrl, "http://127.0.0.1:3273/zhiyu/zy_room1");
  assert.equal(res.body.narratives[0].unreadCount, 2);
  assert.deepEqual(fx.calls.listNarratives[0], {
    kind: "goal", status: "active", space: "tide", q: "叙事", unreadOnly: true, reader: "owner@local", limit: 25,
  });
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["access-control-allow-origin"], "*");
  assert.equal(fx.calls.closed, 1);

  // "all" and blank filters are treated as no filter; FACET_ZHIYU_BASE_URL overrides topic base.
  const app2 = makeApp();
  registerWorkNarrativeRoutes(app2, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => fx.store,
    now: () => NOW,
    env: { FACET_ZHIYU_BASE_URL: "https://zhiyu.example.com/" },
  });
  const res2 = await app2.call("GET", "/api/work-narratives", { query: { kind: "all", status: "all", space: "", q: " " } });
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.body.topicBaseUrl, "https://zhiyu.example.com");
  assert.equal(res2.body.narratives[0].topicUrl, "https://zhiyu.example.com/zhiyu/zy_room1");
  assert.equal(fx.calls.listNarratives.at(-1).kind, null);
  assert.equal(fx.calls.listNarratives.at(-1).status, null);
  assert.equal(fx.calls.listNarratives.at(-1).unreadOnly, false);

  const res3 = await app2.call("GET", "/api/work-narratives", { query: { excludeKind: "standard" } });
  assert.equal(res3.statusCode, 200);
  assert.equal(fx.calls.listNarratives.at(-1).excludeKind, "standard");
});

test("GET detail / POST read / POST digest / export / digest.md work on the route surface", async () => {
  const app = makeApp();
  const fx = makeFixture();
  registerWorkNarrativeRoutes(app, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => fx.store,
    now: () => NOW,
    env: {},
  });

  const missing = await app.call("GET", "/api/work-narratives/:id", { params: { id: "goal:nope" } });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.error, "WORK_NARRATIVE_NOT_FOUND");

  const detail = await app.call("GET", "/api/work-narratives/:id", { params: { id: "goal:g1" } });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.body.narrative.narrativeId, "goal:g1");
  assert.equal(detail.body.events.length, 2);
  assert.deepEqual(detail.body.readInfo, { lastSeq: 2, lastReadSeq: 0, unreadCount: 2 });

  const read = await app.call("POST", "/api/work-narratives/:id/read", { params: { id: "goal:g1" }, body: { seq: 1 } });
  assert.equal(read.statusCode, 200);
  assert.equal(read.body.readInfo.unreadCount, 1);
  assert.equal(fx.calls.markRead[0].seq, 1);
  assert.equal(fx.calls.markRead[0].at, NOW);

  const digest = await app.call("POST", "/api/work-narratives/:id/digest", { params: { id: "goal:g1" }, body: { kind: "weekly", since: "7d" } });
  assert.equal(digest.statusCode, 200);
  assert.equal(digest.body.digest.kind, "weekly");
  assert.equal(digest.body.digest.eventCount, 2);
  assert.match(digest.body.digest.text, /\[ev:ev-1\]/);
  assert.equal(fx.calls.createDigest[0].kind, "weekly");
  assert.equal(typeof fx.calls.createDigest[0].now === "function" ? fx.calls.createDigest[0].now() : fx.calls.createDigest[0].now, NOW);

  const exportMd = await app.call("GET", "/api/work-narratives/:id/export", { params: { id: "goal:g1" }, query: { format: "md" } });
  assert.equal(exportMd.statusCode, 200);
  assert.match(exportMd.headers["content-type"], /text\/markdown/);
  assert.match(exportMd.headers["content-disposition"], /attachment;/);
  assert.match(exportMd.sent, /目标：叙事看板/);
  assert.match(exportMd.sent, /\[ev:ev-1\]/);

  const exportJson = await app.call("GET", "/api/work-narratives/:id/export", { params: { id: "goal:g1" }, query: { format: "json" } });
  assert.equal(exportJson.statusCode, 200);
  assert.equal(exportJson.body.narrative.narrativeId, "goal:g1");
  assert.equal(exportJson.body.events.length, 2);
  assert.match(exportJson.headers["content-disposition"], /narrative-goal_g1\.json/);

  const batch = await app.call("POST", "/api/work-narratives/digest", { body: { kind: "weekly", since: "7d" } });
  assert.equal(batch.statusCode, 200);
  assert.equal(batch.body.count, 1);
  assert.match(batch.body.digests[0].text, /周报/);
  assert.match(batch.body.digests[0].text, /\[ev:ev-2\]/);

  const md = await app.call("GET", "/api/work-narratives/digest.md", { query: { since: "7d", kind: "weekly" } });
  assert.equal(md.statusCode, 200);
  assert.match(md.headers["content-type"], /text\/markdown/);
  assert.match(md.sent, /# 持续工作周报汇总/);
  assert.match(md.sent, /目标：叙事看板/);
  assert.match(md.sent, /\[ev:ev-1\]/);
  assert.ok(md.sent.includes("window") === false);
});

test("POST sync forwards structured options, maps PG errors to 503, and OPTIONS returns CORS", async () => {
  const app = makeApp();
  const fx = makeFixture();
  let received = null;
  let closed = 0;
  registerWorkNarrativeRoutes(app, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => ({
      ...fx.store,
      async close() { closed += 1; },
    }),
    syncFn: async (input) => {
      received = input;
      return { schema: "work-narrative-sync/1", goals: { count: 1, results: [] }, topics: { enabled: false } };
    },
    now: () => NOW,
    env: {},
  });
  const res = await app.call("POST", "/api/work-narratives/sync", {
    body: {
      goals: false,
      changes: true,
      work: false,
      fleet: true,
      topics: false,
      goalId: "g1",
      changeIds: ["c1", "c2"],
      changeLimit: 20,
      workLimit: 5,
      fleetLimit: "bad",
      repoRoot: "/tmp/repo",
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.sync.goals.count, 1);
  assert.equal(received.goals, false);
  assert.equal(received.changes, true);
  assert.equal(received.work, false);
  assert.equal(received.fleet, true);
  assert.equal(received.topics, false);
  assert.equal(received.goalId, "g1");
  assert.deepEqual(received.changeIds, ["c1", "c2"]);
  assert.equal(received.changeLimit, 20);
  assert.equal(received.workLimit, 5);
  assert.equal(received.fleetLimit, 40);
  assert.equal(received.repoRoot, "/tmp/repo");
  assert.equal(typeof received.now === "function" ? received.now() : received.now, NOW);
  assert.equal(closed, 1);

  const opt = await app.call("OPTIONS", "/api/work-narratives");
  assert.equal(opt.statusCode, 204);
  assert.equal(opt.headers["access-control-allow-methods"], "GET, POST, OPTIONS");

  const app503 = makeApp();
  registerWorkNarrativeRoutes(app503, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => ({ async listNarratives() { throw Object.assign(new Error("no PG"), { code: "WORK_NARRATIVE_PG_REQUIRED" }); }, async close() {} }),
    now: () => NOW,
    env: {},
  });
  const err = await app503.call("GET", "/api/work-narratives", { query: {} });
  assert.equal(err.statusCode, 503);
  assert.equal(err.body.ok, false);
  assert.equal(err.body.error, "WORK_NARRATIVE_PG_REQUIRED");
});
test("GET /api/work-narratives/projection exposes persisted state/runs/config, never fabricates zeros on PG failure", async () => {
  const app = makeApp();
  const runs = [{ runId: "proj:r2", trigger: "periodic", status: "ok", startedAt: NOW - 20_000, finishedAt: NOW - 19_000, durationMs: 1000, lagMs: 120, eventCount: 2, errorCount: 0 }];
  const state = { status: "ok", lastRunId: "proj:r2", lastStartedAt: NOW - 20_000, lastFinishedAt: NOW - 19_000, lastSuccessAt: NOW - 19_000, lastError: null, retryCount: 0, consecutiveFailures: 0, nextRetryAt: null, lagMs: 120, narrativeCount: 12, eventCount: 30, topicLinked: 12, errorCount: 0 };
  let seenLimit = null;
  registerWorkNarrativeRoutes(app, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => ({
      async getProjectionStatus({ limit }) { seenLimit = limit; return { state, runs: runs.slice(0, limit) }; },
      async close() {},
    }),
    now: () => NOW,
    env: { FACET_NARRATIVE_PROJECTION_INTERVAL_MS: "15000" },
  });
  const res = await app.call("GET", "/api/work-narratives/projection", { query: { limit: "5" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(seenLimit, 5);
  assert.equal(res.body.status.lastRunId, "proj:r2");
  assert.equal(res.body.freshnessMs, 19_000);
  assert.equal(res.body.stale, false, "freshness 19000 <= 2*interval 30000");
  assert.equal(res.body.runs.length, 1);
  assert.equal(res.body.config.intervalMs, 15000);
  assert.equal(res.body.config.enabled, true);

  // Store without projection methods -> explicit never (not fake ok).
  const appNever = makeApp();
  registerWorkNarrativeRoutes(appNever, { resolveUser: () => ({ email: "owner@local" }), createStore: () => ({ async close() {} }), now: () => NOW, env: {} });
  const never = await appNever.call("GET", "/api/work-narratives/projection", {});
  assert.equal(never.statusCode, 200);
  assert.equal(never.body.status.status, "never");
  assert.equal(never.body.stale, true);
  assert.equal(never.body.freshnessMs, null);

  // PG unavailable -> 503 with no fabricated zero counters.
  const appDown = makeApp();
  registerWorkNarrativeRoutes(appDown, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => ({ async getProjectionStatus() { throw Object.assign(new Error("no PG"), { code: "WORK_NARRATIVE_PG_REQUIRED" }); }, async close() {} }),
    now: () => NOW,
    env: {},
  });
  const down = await appDown.call("GET", "/api/work-narratives/projection", {});
  assert.equal(down.statusCode, 503);
  assert.equal(down.body.ok, false);
  assert.equal(down.body.error, "WORK_NARRATIVE_PG_REQUIRED");
  assert.equal(down.body.status, undefined);
});

test("GET /api/work-narratives/:id/context returns deterministic JSON/Markdown or explicit 404", async () => {
  const app = makeApp();
  const fx = makeFixture();
  fx.events[0].meta = { sourceVersion: "v1", fingerprint: "fp:aaaa" };
  fx.events.push(normalizeEvent({ narrativeId: "goal:g1", eventId: "ev-decision", seq: 3, kind: "decision", title: "采用上下文包", body: "所有 harness 共享", refs: ["adr:ctx"], occurredAt: NOW - 1_000 }));
  const narrative = { ...fx.narrative, objective: "把确定性上下文交给 harness", lastSeq: 3 };
  registerWorkNarrativeRoutes(app, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => ({
      async getNarrative(id) { return id === narrative.narrativeId ? narrative : null; },
      async listEvents() { return fx.events; },
      async close() {},
    }),
    createProfilesStore: () => ({
      async resolveProfile() {
        return { profileId: "p1", profileVersion: "2", profileFallback: false, profileSource: "explicit", tenantId: "t1", role: null, generation: null, config: null };
      },
      async close() {},
    }),
    now: () => NOW,
    env: {},
  });
  const q = { role: "worker", harness: "doubao-acp", tokenBudget: "1500", profileId: "p1", profileVersion: "2", tenantId: "t1" };
  const a = await app.call("GET", "/api/work-narratives/:id/context", { params: { id: "goal:g1" }, query: q });
  const b = await app.call("GET", "/api/work-narratives/:id/context", { params: { id: "goal:g1" }, query: q });
  assert.equal(a.statusCode, 200);
  assert.equal(a.body.ok, true);
  assert.equal(a.body.context.schema, "work-narrative-context/1");
  assert.equal(a.body.context.narrativeId, "goal:g1");
  assert.equal(a.body.context.objective, "把确定性上下文交给 harness");
  assert.equal(a.body.context.profile.profileId, "p1");
  assert.equal(a.body.context.profile.harness, "doubao-acp");
  assert.equal(a.body.context.budget.tokenBudget, 1500);
  assert.ok(a.body.context.decisions.some((d) => d.text.includes("采用上下文包")));
  assert.equal(JSON.stringify(a.body.context), JSON.stringify(b.body.context), "byte-stable over HTTP");
  assert.equal(a.headers["access-control-allow-origin"], "*");
  assert.equal(a.headers["cache-control"], "no-store");

  const md = await app.call("GET", "/api/work-narratives/:id/context", { params: { id: "goal:g1" }, query: { ...q, format: "md" } });
  assert.equal(md.statusCode, 200);
  assert.match(md.headers["content-type"], /text\/markdown/);
  assert.match(md.headers["content-disposition"], /inline; filename="narrative-context-goal_g1\.md"/);
  assert.equal(md.sent, a.body.markdown);
  assert.match(md.sent, /## 目标/);
  assert.match(md.sent, /采用上下文包/);

  const missing = await app.call("GET", "/api/work-narratives/:id/context", { params: { id: "goal:nope" }, query: q });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.error, "WORK_NARRATIVE_NOT_FOUND");

  const opt = await app.call("OPTIONS", "/api/work-narratives/projection");
  assert.equal(opt.statusCode, 204);
  assert.match(opt.headers["access-control-allow-headers"], /authorization/);
});

test("POST /api/work-narratives/sync routes failures through the projection runner and returns 500 without faking success", async () => {
  const app = makeApp();
  const fx = makeFixture();
  const finished = [];
  registerWorkNarrativeRoutes(app, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => ({
      ...fx.store,
      async recordProjectionRunStart() {},
      async finishProjectionRun(args) {
        finished.push(args);
        return { run: { runId: "r-x" }, state: { status: args.status } };
      },
    }),
    syncFn: async () => { throw new Error("source unavailable"); },
    now: () => NOW,
    env: {},
  });
  const res = await app.call("POST", "/api/work-narratives/sync", { body: { goals: true } });
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error, "WORK_NARRATIVE_PROJECTION_FAILED");
  assert.equal(finished.length, 1);
  assert.equal(finished[0].status, "error");
  assert.match(finished[0].lastError, /source unavailable/);
  assert.equal(finished[0].retryCount, 1);
  assert.ok(finished[0].nextRetryAt > NOW);
});

test("O8: GET context records context pack access (JSON + Markdown) and never fails when logging breaks", async () => {
  const fx = makeFixture();
  const narrative = { ...fx.narrative, objective: "记录上下文加载", lastSeq: 2 };
  const recorded = [];
  let closes = 0;
  const accessStore = {
    async record(rec) { recorded.push(rec); return { recorded: true, duplicate: false, accessId: rec.accessId, record: rec }; },
    async close() { closes += 1; },
  };
  const app = makeApp();
  registerWorkNarrativeRoutes(app, {
    resolveUser: () => ({ email: "owner@local", id: "u-1" }),
    createStore: () => ({
      async getNarrative(id) { return id === narrative.narrativeId ? narrative : null; },
      async listEvents() { return fx.events; },
      async close() {},
    }),
    createContextAccessStore: () => accessStore,
    now: () => NOW,
    env: {},
  });
  const q = { role: "worker", harness: "doubao-acp", tokenBudget: "1500", tenantId: "t1" };
  const res = await app.call("GET", "/api/work-narratives/:id/context", {
    params: { id: "goal:g1" },
    query: { ...q, sessionId: "sess-9", taskId: "task-7" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(recorded.length, 1);
  assert.equal(closes, 1);
  assert.equal(res.body.contextAccess.recorded, true);
  assert.equal(res.body.contextAccess.accessId, recorded[0].accessId);
  assert.equal(recorded[0].tenantId, "t1");
  assert.equal(recorded[0].narrativeId, "goal:g1");
  assert.equal(recorded[0].format, "json");
  assert.equal(recorded[0].source, "http");
  assert.equal(recorded[0].actor, "owner@local");
  assert.equal(recorded[0].sessionId, "sess-9");
  assert.equal(recorded[0].taskId, "task-7");
  assert.equal(recorded[0].role, "worker");
  assert.equal(recorded[0].harness, "doubao-acp");
  assert.equal(recorded[0].tokenBudget, 1500);
  assert.equal(recorded[0].withinBudget, res.body.context.budget.estimatedTokens <= 1500);
  assert.ok(recorded[0].contextPackVersion);

  const md = await app.call("GET", "/api/work-narratives/:id/context", {
    params: { id: "goal:g1" },
    query: { ...q, format: "md", "x-facet-session-id": "ignored-via-query" },
    headers: { "x-facet-session-id": "sess-md" },
  });
  assert.equal(md.statusCode, 200);
  assert.equal(recorded.length, 2);
  assert.equal(recorded[1].format, "markdown");
  assert.equal(recorded[1].sessionId, "sess-md");
  assert.equal(closes, 2);

  // Failing access store never blocks context loading and is not exposed as success.
  const appFail = makeApp();
  registerWorkNarrativeRoutes(appFail, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => ({
      async getNarrative(id) { return id === narrative.narrativeId ? narrative : null; },
      async listEvents() { return fx.events; },
      async close() {},
    }),
    createContextAccessStore: () => ({ async record() { throw new Error("pg down"); }, async close() {} }),
    now: () => NOW,
    env: {},
  });
  const failedLog = await appFail.call("GET", "/api/work-narratives/:id/context", { params: { id: "goal:g1" }, query: q });
  assert.equal(failedLog.statusCode, 200);
  assert.equal(failedLog.body.ok, true);
  assert.equal(failedLog.body.contextAccess, undefined);
});

test("O9: POST read auto-acks delivered notifications for the narrative and never blocks on failure", async () => {
  const fx = makeFixture();
  const ackCalls = [];
  let closes = 0;
  const notificationStore = {
    async ackNarrativeNotifications(args) {
      ackCalls.push(args);
      return { acked: 1, receiptIds: ["rcp:1"] };
    },
    async close() { closes += 1; },
  };
  const app = makeApp();
  registerWorkNarrativeRoutes(app, {
    resolveUser: () => ({ email: "owner@local", tenantId: "tenant-a" }),
    createStore: () => fx.store,
    createNotificationsStore: () => notificationStore,
    now: () => NOW,
    env: {},
  });
  const res = await app.call("POST", "/api/work-narratives/:id/read", { params: { id: "goal:g1" }, body: { seq: 2 } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(res.body.notificationsAcked, { acked: 1, receiptIds: ["rcp:1"] });
  assert.equal(ackCalls.length, 1);
  assert.deepEqual(ackCalls[0], {
    tenantId: "tenant-a",
    narrativeId: "goal:g1",
    recipient: "owner@local",
    actor: "owner@local",
    source: "narrative_read",
    now: NOW,
  });
  assert.equal(closes, 1);

  const appFail = makeApp();
  registerWorkNarrativeRoutes(appFail, {
    resolveUser: () => ({ email: "owner@local", tenantId: "tenant-a" }),
    createStore: () => fx.store,
    createNotificationsStore: () => ({ async ackNarrativeNotifications() { throw new Error("notifications down"); }, async close() {} }),
    now: () => NOW,
    env: {},
  });
  const failed = await appFail.call("POST", "/api/work-narratives/:id/read", { params: { id: "goal:g1" }, body: { seq: 2 } });
  assert.equal(failed.statusCode, 200);
  assert.equal(failed.body.ok, true);
  assert.equal(failed.body.notificationsAcked, undefined);
});
