// Route-level tests for /api/collab/attention (collab-attention-api/1):
// auth posture, list view contract (stable ids, waitedSince/deadline, source
// links, actionable vs read-only split), manual creation, action delegation
// and error mapping, sync/metrics delegation, and dashboard UI hooks.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerCollabAttentionRoutes } from "./collab-attention-routes.js";
import { CollabAttentionError, normalizeAttentionItem } from "../lib/collab-attention.js";

const NOW = 1_820_000_000_000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
    routes,
  };
  app.call = async (method, routePath, { params = {}, query = {}, body = {}, headers = { host: "127.0.0.1:3155" } } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === routePath)?.handler;
    assert.ok(handler, `route not registered: ${method} ${routePath}`);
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
    await handler({ method, params, query, body, headers }, res);
    return res;
  };
  return app;
}

function makeFixture() {
  const calls = {
    listItems: [], getNarrative: [], syncDerived: [], scanEscalations: [], getMetrics: [],
    collectSources: [], decide: [], createManual: [], closed: { attention: 0, narrative: 0, goal: 0, standards: 0 },
    created: { attention: 0 },
  };
  const itemManual = normalizeAttentionItem({
    itemId: "manual:route-1",
    kind: "manual_request",
    title: "人工请求：确认窗口",
    summary: "等待 owner 拍板",
    owner: "owner@local",
    priority: "high",
    createdAt: NOW - 100_000,
    deadlineAt: NOW - 1000,
  }, { now: NOW });
  const itemTide = normalizeAttentionItem({
    itemId: "tide:c1:landing",
    kind: "tide_landing_approval",
    title: "落地审批：c1",
    summary: "等待合并入 main",
    owner: "alice@example.com",
    priority: "high",
    createdAt: NOW - 20_000,
    deadlineAt: NOW + 20_000,
    narrativeId: "change:c1",
  }, { now: NOW });
  const state = {
    items: [itemTide, itemManual],
    narratives: new Map([["change:c1", { narrativeId: "change:c1", topicRoomId: "room-1", title: "落地 c1" }]]),
    decideError: null,
    createError: null,
    metrics: { attention_queue_pending_count: 2, overdue_pending_count: 1, escalated_total: 0, decisions_total: 0, decision_latency_p95_hours: null, overdue_decision_rate: 0.5 },
    decideResult: null,
    createManualResult: null,
    collectResult: null,
    policies: [],
    failCreateStore: false,
  };
  const attention = {
    async listItems(args) { calls.listItems.push(args); return state.items; },
    async getItem(id) { calls.getItem = [...(calls.getItem ?? []), id]; return state.items.find((it) => it.itemId === id) ?? null; },
    async listActions(args) { calls.listActions = [...(calls.listActions ?? []), args]; return state.actions ?? []; },
    async listEscalations(args) { calls.listEscalations = [...(calls.listEscalations ?? []), args]; return state.escalations ?? []; },
    async syncDerivedItems(args) { calls.syncDerived.push(args); return { scanned: args.items.length, created: args.items.length, updated: 0, unchanged: 0, skippedTerminal: 0, cancelled: 0 }; },
    async getMetrics(args) { calls.getMetrics.push(args); return state.metrics; },
    async close() { calls.closed.attention += 1; },
  };
  const narrative = {
    async getNarrative(id) { calls.getNarrative.push(id); return state.narratives.get(id) ?? null; },
    async close() { calls.closed.narrative += 1; },
  };
  const goal = { async close() { calls.closed.goal += 1; } };
  const standards = { async close() { calls.closed.standards += 1; } };
  const agent = {};
  const sink = { closed: 0, close() { this.closed += 1; } };

  const fx = {
    calls, state, attention, narrative, goal, standards, agent, sink,
    async collectSources(args) {
      calls.collectSources.push(args);
      assert.equal(typeof args.changes, "function", "sync passes lazy changes loader so a Tide failure is isolated by the collector");
      return state.collectResult ?? { schema: "collab-attention-sources/1", items: [itemTide], errors: [], sources: { goal: 0, tide: 1, fleet: 0, standard: 0 } };
    },
    async scanEscalations(args) {
      calls.scanEscalations.push({ profileId: args.profile.profileId, now: args.now, hasNarrative: Boolean(args.narrativeStore), hasSink: Boolean(args.topicSink) });
      return { overdue: 1, overdueItemIds: ["manual:route-1"], escalated: 1, alreadyEscalated: 0, errors: [] };
    },
    async createManual(args) {
      calls.createManual.push(args);
      if (state.createError) throw state.createError;
      const created = state.createManualResult ?? {
        item: { ...itemManual, itemId: args.item.itemId ?? "manual:new-1" },
        created: true,
        narrative: { narrativeId: "work:attention:manual:new-1", eventId: "attention:manual:new-1:requested", inserted: true },
        topicSync: { ok: true, synced: 1 },
      };
      return created;
    },
    async decide(args) {
      calls.decide.push(args);
      if (state.decideError) throw state.decideError;
      if (state.decideResult) return state.decideResult;
      const updated = {
        ...itemManual,
        status: args.action === "approve" ? "approved" : args.action === "reject" ? "rejected" : "pending",
        assignee: args.assignee ?? itemManual.assignee ?? null,
        effectiveOwner: args.assignee ?? itemManual.effectiveOwner ?? null,
        decisionAction: args.action === "assign" ? null : args.action,
        decisionActor: args.action === "assign" ? null : args.actor.id,
        decisionAt: args.action === "assign" ? null : args.now,
        decisionReason: args.action === "assign" ? null : args.reason,
        agentMessageId: args.action === "assign" ? null : "amsg_decision_1",
      };
      return {
        item: updated,
        action: { actionId: `${args.itemId}:${args.action}`, itemId: args.itemId, action: args.action, actor: args.actor.id, reason: args.reason, target: args.assignee ?? null, createdAt: args.now, agentMessageId: updated.agentMessageId },
        idempotent: false,
        narrative: { narrativeId: "work:attention:manual:route-1", eventId: `attention:${args.itemId}:${args.action}`, inserted: true },
        topicSync: { ok: true, synced: 1 },
        agentMessageId: updated.agentMessageId,
        sourceResult: { type: "manual_request", recorded: true },
      };
    },
  };
  return fx;
}

function register(app, fx, overrides = {}) {
  registerCollabAttentionRoutes(app, {
    resolveUser: (req) => {
      const auth = req.headers.authorization;
      if (auth === "owner") return { email: "owner@local", name: "Owner" };
      if (auth === "bob") return { email: "bob@example.com", name: "Bob" };
      if (auth === "alice") return { email: "alice@example.com", name: "Alice" };
      return null;
    },
    now: () => NOW,
    env: {},
    createStore: () => { if (fx.state.failCreateStore) throw new CollabAttentionError("COLLAB_ATTENTION_PG_REQUIRED", "no PG"); fx.calls.created.attention += 1; return fx.attention; },
    createNarrativeStore: () => fx.narrative,
    createGoalStore: () => fx.goal,
    createStandardsStore: () => fx.standards,
    createAgentMessageStoreFn: () => fx.agent,
    createTopicSink: () => fx.sink,
    loadChanges: () => [],
    collectSources: fx.collectSources,
    decide: fx.decide,
    createManual: fx.createManual,
    scanEscalations: fx.scanEscalations,
    policies: fx.state.policies,
    collaborationOwners: ["owner@local"],
    ...overrides,
  });
}

test("auth posture + OPTIONS CORS", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx);
  const anon = await app.call("GET", "/api/collab/attention", { query: {} });
  assert.equal(anon.statusCode, 401);
  assert.equal(fx.calls.created.attention, 0, "anonymous never opens attention store");
  const anonPost = await app.call("POST", "/api/collab/attention/sync", { body: {} });
  assert.equal(anonPost.statusCode, 401);
  const opt = await app.call("OPTIONS", "/api/collab/attention");
  assert.equal(opt.statusCode, 204);
  assert.equal(opt.headers["access-control-allow-origin"], "*");
});

test("GET list: ordered items, complete view fields, source/topic links, actionable vs read-only split", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx);

  const ownerRes = await app.call("GET", "/api/collab/attention", { query: {}, headers: { authorization: "owner", host: "127.0.0.1:3155" } });
  assert.equal(ownerRes.statusCode, 200);
  assert.equal(ownerRes.body.ok, true);
  assert.equal(ownerRes.body.schema, "collab-attention-api/1");
  assert.equal(ownerRes.body.total, 2);
  assert.equal(ownerRes.body.items.length, 2);
  assert.equal(ownerRes.body.items[0].itemId, "manual:route-1", "overdue item sorts first");
  const first = ownerRes.body.items[0];
  assert.equal(first.kind, "manual_request");
  assert.equal(first.sourceRef, "manual:route-1");
  assert.equal(first.narrativeId, "work:attention:manual:route-1");
  assert.equal(first.waitedSince, NOW - 100_000);
  assert.equal(first.waitedSinceIso, new Date(NOW - 100_000).toISOString());
  assert.equal(first.waitedMs, 100_000);
  assert.equal(first.deadline, NOW - 1000);
  assert.equal(first.deadlineIso, new Date(NOW - 1000).toISOString());
  assert.equal(first.owner, "owner@local");
  assert.equal(first.overdue, true);
  assert.equal(first.status, "pending");
  assert.equal(first.permission.actionable, true);
  assert.equal(first.actionable, true);
  assert.equal(first.narrativeUrl, "/work-narratives?narrative=work%3Aattention%3Amanual%3Aroute-1");
  assert.equal(first.sourceLink, first.narrativeUrl);
  assert.equal(ownerRes.body.counts.overdue, 1);
  assert.equal(ownerRes.body.counts.actionable, 2);
  assert.equal(ownerRes.body.profile.profileId, "system-default");
  assert.equal(ownerRes.body.profile.profileFallback, true);
  assert.deepEqual(ownerRes.body.kinds, ["goal_decision", "tide_landing_approval", "fleet_escalation", "standard_revision", "adm.resource_plan", "manual_request", "action_approval"]);

  const tideView = ownerRes.body.items.find((it) => it.itemId === "tide:c1:landing");
  assert.equal(tideView.narrativeId, "change:c1");
  assert.equal(tideView.topicRoomId, "room-1");
  assert.equal(tideView.topicUrl, "http://127.0.0.1:3273/zhiyu/room-1");
  assert.equal(tideView.deadline, NOW + 20_000);

  // Bob is neither owner nor collaboration owner: both items read-only by default.
  const bobRes = await app.call("GET", "/api/collab/attention", { query: {}, headers: { authorization: "bob" } });
  assert.equal(bobRes.statusCode, 200);
  assert.equal(bobRes.body.counts.actionable, 0);
  assert.equal(bobRes.body.counts.readOnly, 2);
  assert.equal(bobRes.body.items[0].permission.verdict, "default-deny");
  assert.equal(bobRes.body.items[0].permission.actionable, false);
  assert.equal(bobRes.body.items[0].actionable, false);

  // Explicit RBAC policy makes only the tide item actionable for Bob.
  fx.state.policies.push({ id: "bob-tide", principal: { kind: "user", id: "bob@example.com" }, resource: "attention:tide:c1:landing", actions: ["update"], effect: "allow", mode: "enforce" });
  const bobPolicyRes = await app.call("GET", "/api/collab/attention", { query: { actionable: "1" }, headers: { authorization: "bob" } });
  assert.equal(bobPolicyRes.body.items.length, 1);
  assert.equal(bobPolicyRes.body.items[0].itemId, "tide:c1:landing");
  assert.equal(bobPolicyRes.body.items[0].permission.policyId, "bob-tide");
  assert.equal(bobPolicyRes.body.items[0].actionable, true);
  fx.state.policies.length = 0;

  const readOnlyRes = await app.call("GET", "/api/collab/attention", { query: { actionable: "0" }, headers: { authorization: "bob" } });
  assert.equal(readOnlyRes.body.items.length, 2);
  assert.equal(readOnlyRes.body.counts.readOnly, 2);

  const badStatus = await app.call("GET", "/api/collab/attention", { query: { status: "weird" }, headers: { authorization: "owner" } });
  assert.equal(badStatus.statusCode, 400);
  assert.equal(badStatus.body.error, "COLLAB_ATTENTION_INVALID");
  const badKind = await app.call("GET", "/api/collab/attention", { query: { kind: "nope" }, headers: { authorization: "owner" } });
  assert.equal(badKind.statusCode, 400);
  assert.equal(badKind.body.error, "COLLAB_ATTENTION_INVALID");

  // status=all forwards null status; kind filter forwarded.
  await app.call("GET", "/api/collab/attention", { query: { status: "all", kind: "tide_landing_approval", limit: "1" }, headers: { authorization: "owner" } });
  assert.equal(fx.calls.listItems.at(-1).status, null);
  assert.equal(fx.calls.listItems.at(-1).kind, "tide_landing_approval");

  assert.ok(fx.calls.closed.attention >= 4, "store closed after each request");
  assert.ok(fx.calls.closed.narrative >= 4, "narrative store closed after each request");
});

test("POST manual: actor from session, 201 on create, 200 on idempotent existing, error mapping", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx);
  const created = await app.call("POST", "/api/collab/attention/manual", {
    headers: { authorization: "owner" },
    body: { title: "请确认发布窗口", summary: "周五晚", priority: "high" },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.ok, true);
  assert.equal(created.body.created, true);
  assert.equal(fx.calls.createManual.length, 1);
  assert.equal(fx.calls.createManual[0].actor.id, "owner@local");
  assert.equal(fx.calls.createManual[0].profile.profileId, "system-default");
  assert.equal(fx.calls.createManual[0].item.title, "请确认发布窗口");
  assert.equal(created.body.item.permission.actionable, true);
  assert.equal(fx.sink.closed, 1, "topic sink closed");

  fx.state.createManualResult = { item: normalizeAttentionItem({ itemId: "manual:dup", kind: "manual_request", title: "重复", owner: "owner@local", createdAt: NOW }, { now: NOW }), created: false };
  const existing = await app.call("POST", "/api/collab/attention/manual", { headers: { authorization: "owner" }, body: { title: "重复" } });
  assert.equal(existing.statusCode, 200);
  assert.equal(existing.body.created, false);

  fx.state.createError = new CollabAttentionError("COLLAB_ATTENTION_INVALID", "人工请求 title 必填");
  const bad = await app.call("POST", "/api/collab/attention/manual", { headers: { authorization: "owner" }, body: {} });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error, "COLLAB_ATTENTION_INVALID");
});

test("POST actions: approve/reject/assign delegate to orchestrator with session actor + reason/assignee, error mapping", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx);
  const approve = await app.call("POST", "/api/collab/attention/:id/approve", {
    params: { id: "manual:route-1" },
    headers: { authorization: "owner" },
    body: { reason: "同意发布" },
  });
  assert.equal(approve.statusCode, 200);
  assert.equal(approve.body.ok, true);
  assert.equal(approve.body.idempotent, false);
  assert.equal(approve.body.item.status, "approved");
  assert.equal(approve.body.item.actionable, false, "terminal item is not actionable");
  assert.equal(approve.body.item.permission.reason, "item_not_pending");
  assert.equal(approve.body.agentMessageId, "amsg_decision_1");
  assert.ok(approve.body.narrativeUrl);
  assert.equal(fx.calls.decide.at(-1).action, "approve");
  assert.equal(fx.calls.decide.at(-1).actor.id, "owner@local");
  assert.equal(fx.calls.decide.at(-1).reason, "同意发布");
  assert.equal(fx.calls.decide.at(-1).itemId, "manual:route-1");
  assert.equal(fx.sink.closed, 1);

  const reject = await app.call("POST", "/api/collab/attention/:id/reject", {
    params: { id: "manual:route-1" },
    headers: { authorization: "owner" },
    body: { note: "暂缓" },
  });
  assert.equal(reject.statusCode, 200);
  assert.equal(reject.body.item.status, "rejected");
  assert.equal(fx.calls.decide.at(-1).reason, "暂缓");

  const assign = await app.call("POST", "/api/collab/attention/:id/assign", {
    params: { id: "manual:route-1" },
    headers: { authorization: "owner" },
    body: { assignee: "alice@example.com", reason: "交给 alice" },
  });
  assert.equal(assign.statusCode, 200);
  assert.equal(fx.calls.decide.at(-1).action, "assign");
  assert.equal(fx.calls.decide.at(-1).assignee, "alice@example.com");
  assert.equal(assign.body.item.status, "pending");

  // Error mapping: 403 / 404 / 409 / 503.
  for (const [code, status] of [
    ["COLLAB_ATTENTION_FORBIDDEN", 403],
    ["COLLAB_ATTENTION_NOT_FOUND", 404],
    ["COLLAB_ATTENTION_ALREADY_DECIDED", 409],
    ["COLLAB_STANDARD_REVISION_STATE", 409],
    ["COLLAB_ATTENTION_SOURCE_UNAVAILABLE", 503],
    ["GOAL_NOT_PAUSED", 409],
  ]) {
    fx.state.decideError = new CollabAttentionError(code, `boom ${code}`);
    const res = await app.call("POST", "/api/collab/attention/:id/approve", {
      params: { id: "manual:route-1" },
      headers: { authorization: "owner" },
      body: {},
    });
    assert.equal(res.statusCode, status, `${code} -> ${status}`);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error, code);
  }
});

test("POST sync/scan + GET metrics: profile fallback, source errors carried, profile override gate", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx);
  const sync = await app.call("POST", "/api/collab/attention/sync", { headers: { authorization: "owner" }, body: {} });
  assert.equal(sync.statusCode, 200);
  assert.equal(sync.body.ok, true);
  assert.equal(sync.body.profile.profileId, "system-default");
  assert.equal(sync.body.profile.profileFallback, true);
  assert.deepEqual(sync.body.sources, { goal: 0, tide: 1, fleet: 0, standard: 0 });
  assert.equal(sync.body.sync.created, 1);
  assert.equal(sync.body.escalations.escalated, 1);
  assert.equal(sync.body.metrics.attention_queue_pending_count, 2);
  assert.equal(fx.calls.syncDerived[0].profile.profileId, "system-default");
  assert.equal(fx.calls.scanEscalations[0].profileId, "system-default");
  assert.equal(fx.calls.scanEscalations[0].hasNarrative, true);
  assert.equal(fx.calls.scanEscalations[0].hasSink, true);
  assert.equal(fx.calls.getMetrics[0].profile.profileId, "system-default");

  // Client-supplied profile is ignored unless the explicit override gate is on.
  const syncIgnored = await app.call("POST", "/api/collab/attention/scan", {
    headers: { authorization: "owner" },
    body: { profile: { profileId: "evil", sla: { manual_request: 1 } } },
  });
  assert.equal(syncIgnored.body.profile.profileId, "system-default");
  assert.equal(fx.calls.syncDerived.at(-1).profile.profileId, "system-default");

  const app2 = makeApp();
  const fx2 = makeFixture();
  register(app2, fx2, { allowProfileOverride: true });
  const syncOverride = await app2.call("POST", "/api/collab/attention/sync", {
    headers: { authorization: "owner" },
    body: { profile: { profileId: "fin-ops", version: "v2", slaMsByKind: { tide_landing_approval: 30_000 } } },
  });
  assert.equal(syncOverride.statusCode, 200);
  assert.equal(syncOverride.body.profile.profileId, "fin-ops");
  assert.equal(syncOverride.body.profile.profileVersion, "v2");
  assert.equal(syncOverride.body.profile.profileFallback, false);
  assert.equal(fx2.calls.syncDerived[0].profile.slaMsByKind.tide_landing_approval, 30_000);
  assert.equal(fx2.calls.syncDerived[0].profile.slaMsByKind.manual_request, 24 * 3600_000, "unspecified kinds fall back to defaults");

  const metrics = await app.call("GET", "/api/collab/attention/metrics", { headers: { authorization: "bob" } });
  assert.equal(metrics.statusCode, 200);
  assert.equal(metrics.body.ok, true);
  assert.equal(metrics.body.metrics.overdue_decision_rate, 0.5);
  assert.equal(typeof metrics.body.metrics.decision_latency_p95_hours, "object", "null latency stays null");
  assert.equal(metrics.body.metrics.decision_latency_p95_hours, null);

  // PG required -> 503 on list.
  fx.state.failCreateStore = true;
  const failed = await app.call("GET", "/api/collab/attention", { headers: { authorization: "owner" } });
  assert.equal(failed.statusCode, 503);
  assert.equal(failed.body.error, "COLLAB_ATTENTION_PG_REQUIRED");
});

test("GET detail: item + actions + escalations + narrative events; 404 for missing", async () => {
  const app = makeApp();
  const fx = makeFixture();
  fx.state.actions = [{ actionId: "manual:route-1:approve", itemId: "manual:route-1", action: "approve", actor: "owner@local", reason: "同意", createdAt: NOW }];
  fx.state.escalations = [{ escalationId: "esc:manual:route-1:1", itemId: "manual:route-1", level: 1, profileId: "system-default", profileVersion: "v1", slaMs: 3600_000, deadlineAt: NOW - 1000, overdueMs: 1000, escalatedTo: "owner@local", createdAt: NOW }];
  register(app, fx);
  const ok = await app.call("GET", "/api/collab/attention/:id", { params: { id: "tide:c1:landing" }, headers: { authorization: "owner", host: "127.0.0.1:3155" } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.item.itemId, "tide:c1:landing");
  assert.equal(ok.body.item.topicUrl, "http://127.0.0.1:3273/zhiyu/room-1");
  assert.equal(ok.body.actions.length, 1);
  assert.equal(ok.body.escalations.length, 1);
  assert.equal(ok.body.narrative.narrativeId, "change:c1");
  assert.ok(Array.isArray(ok.body.events));

  const missing = await app.call("GET", "/api/collab/attention/:id", { params: { id: "nope" }, headers: { authorization: "owner" } });
  assert.equal(missing.statusCode, 404, JSON.stringify(missing.body));
  assert.equal(missing.body.error, "COLLAB_ATTENTION_NOT_FOUND");
});

test("dashboard /work-narratives.html exposes the attention view and actions", () => {
  const html = fs.readFileSync(path.join(__dirname, "web/public/work-narratives.html"), "utf8");
  for (const needle of [
    "attention-layout",
    "attention-view",
    "/api/collab/attention",
    "/api/collab/attention/sync",
    "/api/collab/attention/metrics",
    "approve",
    "reject",
    "assign",
    "仅我可拍板",
    "只读",
    "批准",
    "拒绝",
    "指派",
  ]) {
    assert.ok(html.includes(needle), `work-narratives.html should include ${needle}`);
  }
});

test("attention resolves stored interaction profile SLA when profileId is explicit", async () => {
  const app = makeApp();
  const fx = makeFixture();
  const { SYSTEM_DEFAULT_PROFILE_CONFIG, systemDefaultResolvedProfile } = await import("../lib/collab-profiles.js");
  const customConfig = JSON.parse(JSON.stringify(SYSTEM_DEFAULT_PROFILE_CONFIG));
  customConfig.escalationSlaByKind.fleet_escalation = 12_345;
  const resolvedProfiles = {
    "ops-concise": {
      profileId: "ops-concise",
      profileVersion: "v2",
      profileFallback: false,
      profileSource: "store",
      tenantId: "default",
      scope: { role: "ops", generation: "g1" },
      config: customConfig,
      contentHash: "hash",
    },
  };
  register(app, fx, {
    createProfilesStore: () => ({
      async resolveProfile({ profileId }) {
        return resolvedProfiles[profileId] ?? systemDefaultResolvedProfile({ requestedProfileId: profileId, reason: "profile_not_found" });
      },
      async close() {},
    }),
  });
  const sync = await app.call("POST", "/api/collab/attention/sync", { headers: { authorization: "owner" }, body: { profileId: "ops-concise" } });
  assert.equal(sync.statusCode, 200);
  assert.equal(sync.body.profile.profileId, "ops-concise");
  assert.equal(sync.body.profile.profileVersion, "v2");
  assert.equal(sync.body.profile.profileFallback, false);
  assert.equal(sync.body.profile.slaMsByKind.fleet_escalation, 12_345);
  assert.equal(fx.calls.syncDerived.at(-1).profile.profileId, "ops-concise");
  assert.equal(fx.calls.syncDerived.at(-1).profile.slaMsByKind.fleet_escalation, 12_345);
  assert.equal(fx.calls.syncDerived.at(-1).profile.slaMsByKind.manual_request, SYSTEM_DEFAULT_PROFILE_CONFIG.escalationSlaByKind.manual_request);

  const missing = await app.call("GET", "/api/collab/attention/metrics", { headers: { authorization: "owner" }, query: { profileId: "ghost" } });
  assert.equal(missing.statusCode, 200);
  assert.equal(missing.body.profile.profileId, "system-default");
  assert.equal(missing.body.profile.profileFallback, true);
  assert.equal(fx.calls.getMetrics.at(-1).profile.profileFallback, true);
});

test("O9: manual and sync emit notifications best-effort without blocking attention flow", async () => {
  const app = makeApp();
  const fx = makeFixture();
  const emitted = [];
  let closed = 0;
  const notificationStore = {
    async upsertNotification({ intent, receipts }) {
      emitted.push({ intent, receipts });
      return { created: true, notificationId: intent.notificationId, receiptsCreated: receipts.map((r) => r.channel) };
    },
    async close() { closed += 1; },
  };
  register(app, fx, { createNotificationsStore: () => notificationStore });
  const manual = await app.call("POST", "/api/collab/attention/manual", {
    headers: { authorization: "owner" },
    body: { title: "请确认发布窗口", summary: "周五晚", priority: "high" },
  });
  assert.equal(manual.statusCode, 201);
  assert.equal(manual.body.notifications.created, true);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].intent.recipient, "owner@local");
  assert.equal(emitted[0].intent.category, "attention");
  assert.deepEqual(emitted[0].receipts.map((r) => `${r.channel}:${r.status}`), ["in_app:delivered", "zhiyu_topic:pending_adapter", "agent_message:pending_adapter"]);
  assert.equal(closed, 1);

  const sync = await app.call("POST", "/api/collab/attention/sync", { headers: { authorization: "owner" }, body: { goals: true, tide: true, fleet: true } });
  assert.equal(sync.statusCode, 200);
  assert.equal(sync.body.notifications.scanned, 2);
  assert.equal(sync.body.notifications.created, 2);
  assert.equal(emitted.length, 3, "two pending items emitted after manual emit");
  assert.equal(closed, 2, "notification store opened and closed once per request");

  // Failing notification store never blocks sync results.
  const appFail = makeApp();
  const fxFail = makeFixture();
  register(appFail, fxFail, { createNotificationsStore: () => ({ async upsertNotification() { throw new Error("ntf down"); }, async close() {} }) });
  const resFail = await appFail.call("POST", "/api/collab/attention/sync", { headers: { authorization: "owner" }, body: { goals: true } });
  assert.equal(resFail.statusCode, 200);
  assert.equal(resFail.body.ok, true);
  assert.ok(resFail.body.notifications.errors.length >= 1);
});
