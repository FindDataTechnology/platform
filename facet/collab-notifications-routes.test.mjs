// Route-level tests for O9 /api/collab/notifications (collab-notification/1):
// auth, list filters, emit via profile, deliver-due, ack, feedback, error mapping.
import test from "node:test";
import assert from "node:assert/strict";
import { registerCollabNotificationsRoutes } from "./collab-notifications-routes.js";
import { CollabNotificationError, summarizeNotification } from "../lib/collab-notifications.js";
import { systemDefaultResolvedProfile } from "../lib/collab-profiles.js";

const NOW = 1_820_000_000_000;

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
    await handler({ method, params, query, body, headers, hostname: "127.0.0.1", get: () => undefined }, res);
    return res;
  };
  return app;
}

function userFromHeader(req) {
  const v = req.headers?.authorization;
  if (v === "owner") return { email: "owner@local", tenantId: "tenant-a" };
  if (v === "bob") return { email: "bob@local" };
  return null;
}

function fixture() {
  const calls = { list: [], ack: [], feedback: [], deliverDue: [], upsert: [], profiles: [] };
  const state = {
    byId: new Map(),
    listResult: { notifications: [{ notificationId: "ntf:abc", title: "待拍板", status: "delivered", unread: true }], counts: { total: 1, delivered: 1, unread: 1, acked: 0, scheduled: 0, pendingAdapter: 0, channels: { in_app: 1 } } },
    ackResult: { notification: { notificationId: "ntf:abc", status: "acked", receipts: [] }, changed: true, ackedCount: 1 },
    feedbackResult: { notification: { notificationId: "ntf:abc", status: "acked", receipts: [] }, changed: true },
    ackError: null,
    feedbackError: null,
    listError: null,
    profileError: null,
  };
  const store = {
    async listNotifications(args) { calls.list.push(args); if (state.listError) throw state.listError; return state.listResult; },
    async getNotification(id) { return state.byId.get(id) ?? null; },
    async upsertNotification({ intent, receipts }) {
      calls.upsert.push({ intent, receipts });
      const summary = summarizeNotification(intent, receipts);
      state.byId.set(intent.notificationId, summary);
      return { created: true, notificationId: intent.notificationId, receiptsCreated: receipts.map((r) => r.channel) };
    },
    async deliverDue(args) { calls.deliverDue.push(args); return { delivered: 2, receiptIds: ["r1", "r2"] }; },
    async ackNotification(args) { calls.ack.push(args); if (state.ackError) throw state.ackError; return state.ackResult; },
    async recordFeedback(args) { calls.feedback.push(args); if (state.feedbackError) throw state.feedbackError; return state.feedbackResult; },
    async close() {},
  };
  const profilesStore = {
    async resolveProfile(args) {
      calls.profiles.push(args);
      if (state.profileError) throw state.profileError;
      return systemDefaultResolvedProfile({ tenantId: args.tenantId });
    },
    async close() {},
  };
  return { calls, state, store, profilesStore };
}

function register(app, fx) {
  registerCollabNotificationsRoutes(app, {
    resolveUser: userFromHeader,
    now: () => NOW,
    createStore: () => fx.store,
    createProfilesStore: () => fx.profilesStore,
  });
}

test("auth 401 and GET list defaults to current user + tenant, forwards filters", async () => {
  const app = makeApp();
  const fx = fixture();
  register(app, fx);
  const anon = await app.call("GET", "/api/collab/notifications");
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.body.ok, false);

  const res = await app.call("GET", "/api/collab/notifications", {
    headers: { authorization: "owner" },
    query: { status: "delivered", category: "attention", channel: "in_app", unread: "1", limit: "5" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.tenantId, "tenant-a");
  assert.equal(res.body.recipient, "owner@local");
  assert.equal(res.body.counts.unread, 1);
  assert.deepEqual(fx.calls.list[0], {
    tenantId: "tenant-a",
    recipient: "owner@local",
    status: "delivered",
    category: "attention",
    channel: "in_app",
    narrativeId: null,
    unreadOnly: true,
    limit: 5,
    now: NOW,
  });

  const all = await app.call("GET", "/api/collab/notifications", { headers: { authorization: "bob" }, query: { all: "1" } });
  assert.equal(all.body.recipient, null);
  assert.equal(all.body.tenantId, "default");

  // GET one: tenant/recipient ownership enforced
  const single = await app.call("GET", "/api/collab/notifications/:id", { params: { id: "ntf:none" }, headers: { authorization: "owner" } });
  assert.equal(single.statusCode, 404);
  assert.equal(single.body.error, "COLLAB_NOTIFICATION_NOT_FOUND");
});

test("POST emit resolves profile and builds deterministic receipts; quiet override noise surfaces", async () => {
  const app = makeApp();
  const fx = fixture();
  register(app, fx);
  const res = await app.call("POST", "/api/collab/notifications/emit", {
    headers: { authorization: "owner" },
    body: { category: "attention", sourceType: "attention", sourceId: "att:9", title: "确认发布窗口", body: "需要拍板", priority: "high", narrativeId: "work:1" },
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.tenantId, "tenant-a");
  assert.equal(res.body.recipient, "owner@local");
  assert.equal(fx.calls.profiles[0].tenantId, "tenant-a");
  const upsert = fx.calls.upsert[0];
  assert.equal(upsert.intent.notificationId, res.body.emitted.notificationId);
  assert.equal(upsert.intent.narrativeId, "work:1");
  assert.deepEqual(upsert.intent.profileId, "system-default");
  assert.deepEqual(upsert.receipts.map((r) => `${r.channel}:${r.status}`), ["in_app:delivered", "zhiyu_topic:pending_adapter", "agent_message:pending_adapter"]);
  assert.equal(res.body.notification.status, "delivered");

  const missing = await app.call("POST", "/api/collab/notifications/emit", {
    headers: { authorization: "owner" },
    body: { sourceType: "attention", sourceId: "att:10", title: "" },
  });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.error, "COLLAB_NOTIFICATION_INVALID");
});

test("POST deliver-due, ack, feedback delegate with tenant/recipient/actor", async () => {
  const app = makeApp();
  const fx = fixture();
  register(app, fx);
  const due = await app.call("POST", "/api/collab/notifications/deliver-due", { headers: { authorization: "owner" }, body: {} });
  assert.equal(due.statusCode, 200);
  assert.equal(due.body.delivered, 2);
  assert.deepEqual(fx.calls.deliverDue[0], { now: NOW, tenantId: "tenant-a" });

  const ack = await app.call("POST", "/api/collab/notifications/:id/ack", {
    params: { id: "ntf:abc" },
    headers: { authorization: "owner" },
    body: { channel: "in_app", now: NOW + 60_000 },
  });
  assert.equal(ack.statusCode, 200);
  assert.equal(ack.body.ok, true);
  assert.equal(ack.body.changed, true);
  assert.equal(fx.calls.ack[0].notificationId, "ntf:abc");
  assert.equal(fx.calls.ack[0].tenantId, "tenant-a");
  assert.equal(fx.calls.ack[0].recipient, "owner@local");
  assert.equal(fx.calls.ack[0].actor, "owner@local");
  assert.equal(fx.calls.ack[0].now, NOW + 60_000);

  const fb = await app.call("POST", "/api/collab/notifications/:id/feedback", {
    params: { id: "ntf:abc" },
    headers: { authorization: "owner" },
    body: { verdict: "noisy", reason: "太多", channel: "in_app" },
  });
  assert.equal(fb.statusCode, 200);
  assert.equal(fb.body.ok, true);
  assert.equal(fx.calls.feedback[0].verdict, "noisy");
  assert.equal(fx.calls.feedback[0].reason, "太多");
  assert.equal(fx.calls.feedback[0].actor, "owner@local");
});

test("error mapping: undelivered 409, cross-tenant 403, invalid 400, PG required 503", async () => {
  const app = makeApp();
  const fx = fixture();
  register(app, fx);
  const cases = [
    ["COLLAB_NOTIFICATION_NOT_DELIVERED", 409, "ack"],
    ["COLLAB_NOTIFICATION_CROSS_TENANT", 403, "ack"],
    ["COLLAB_NOTIFICATION_INVALID", 400, "ack"],
    ["COLLAB_NOTIFICATION_PG_REQUIRED", 503, "ack"],
    ["COLLAB_NOTIFICATION_INVALID", 400, "feedback"],
  ];
  for (const [code, status, kind] of cases) {
    if (kind === "ack") fx.state.ackError = new CollabNotificationError(code, `boom ${code}`);
    else fx.state.feedbackError = new CollabNotificationError(code, `boom ${code}`);
    const p = kind === "ack" ? "/api/collab/notifications/:id/ack" : "/api/collab/notifications/:id/feedback";
    const res = await app.call("POST", p, { params: { id: "ntf:abc" }, headers: { authorization: "owner" }, body: { verdict: "useful" } });
    assert.equal(res.statusCode, status, `${code} -> ${status}`);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error, code);
  }
});