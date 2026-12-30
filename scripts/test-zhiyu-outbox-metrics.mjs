// Outbox / dead-letter / replay / delivery-health / comm metrics contract tests.
// Run: node --test scripts/test-zhiyu-outbox-metrics.mjs

import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { createZhiyuImBridge } from "../server/zhiyu-im-bridge.js";
import { registerZhiyuImBridgeRoutes } from "../server/routes/zhiyu-im-bridge.js";
import { createZhiyuStore } from "../gateway/zhiyu/store.js";

const SECRET = "s3cret";

test("outbox: failed chunk dead-letters after 3 attempts, replay re-delivers, metrics count it", async () => {
  const logs = [];
  const sent = [];
  let failing = true;
  const bot = {
    id: "b1",
    name: "代销",
    credentials: {},
    type: "wechat-oa",
    ownerEmail: "alice@x",
    zhiRoomId: "zy_abc",
    enabled: true,
    zhiBridgeCursor: 0,
  };
  const bridge = createZhiyuImBridge({
    db: { setBotBridgeCursor: (_id, seq) => { bot.zhiBridgeCursor = seq; return true; } },
    env: { ZHIYU_IM_BRIDGE_ON: "1", CELL_GATEWAY_SECRET: SECRET, GATEWAY_INTERNAL_URL: "http://gw.local", ZHIYU_IM_BRIDGE_POLL_MS: 999_999 },
    log: { warn: (m) => logs.push(String(m)), info: () => {}, error: () => {} },
    fetchImpl: async (url) => {
      const after = Number(new URL(String(url)).searchParams.get("after") ?? 0) || 0;
      const rows = 7 > after ? [{ seq: 7, kind: "agent", content: "答", sender: { display: "分身", kind: "agent", onBehalfOf: null } }] : [];
      return new Response(JSON.stringify({ rows }), { status: 200 });
    },
    adapterForBotFn: () => ({
      sendText: async (_creds, _chat, text) => {
        if (failing) throw new Error("40003 invalid openid");
        sent.push(text);
      },
    }),
  });
  bridge.noteInboundChat(bot.id, "wxid_1");
  await bridge.tickBot(bot); // enqueue + attempt 1
  await bridge.tickBot(bot); // attempt 2
  await bridge.tickBot(bot); // attempt 3 → dead
  assert.equal(bridge.deliveryHealth(bot.id).state, "degraded");
  assert.equal(bridge.deliveryHealth(bot.id).outbox.dead, 1);
  let m = bridge.metrics();
  assert.equal(m.outbox.dead, 1);
  assert.equal(m.outbox.failedAttempts, 3);
  assert.equal(m.outbox.delivered, 0);

  const replayed = bridge.outboxReplayDead(bot.id);
  assert.equal(replayed, 1, "replay-dead puts the dead letter back to pending");
  assert.equal(bridge.deliveryHealth(bot.id).outbox.pending, 1);
  failing = false;
  await bridge.tickBot(bot);
  assert.equal(sent.length, 1, "replayed answer is delivered on the next tick");
  assert.ok(sent[0].includes("答"));
  assert.equal(bridge.deliveryHealth(bot.id).state, "ok");
  assert.equal(bridge.deliveryHealth(bot.id).outbox.delivered, 1);
  assert.equal(bridge.outboxReplay(bot.id, 1).replayed, false, "delivered rows are not replayable");
  m = bridge.metrics();
  assert.equal(m.outbox.delivered, 1);
  assert.equal(m.outbox.replays, 1);
  assert.ok(m.outbox.successRate > 0);
});

test("outbox REST: room delivery health, list/filter, replay, replay-dead, metrics aggregation", async () => {
  const express = (await import("express")).default;
  const app = express();
  const bot = { id: "b1", name: "代销", ownerEmail: "alice@x", zhiRoomId: "zy_live", enabled: true };
  let replayedSingle = 0;
  let replayedDead = 0;
  const bridge = {
    deliveryHealth: () => ({
      state: "degraded",
      outbox: { pending: 1, dead: 2, delivered: 3, total: 6 },
      lastError: "40003 invalid openid",
      lastFailureAt: "2026-12-25T00:00:00.000Z",
      lastDeliveredAt: "2026-12-25T00:00:01.000Z",
      bridge: { connected: true, disconnectedSince: null, disconnectedMs: 0, lastDisconnectedMs: 1200, outages: 1 },
    }),
    outboxList: ({ state }) => [
      { id: 9, seq: 7, chunkIndex: 0, state: state ?? "dead", attempts: 3, lastError: "boom", payload: "答", createdAt: "t", updatedAt: "t" },
    ],
    outboxReplay: (_botId, id) => (id === "9" ? { replayed: true, row: { id: 9, state: "pending" } } : null),
    outboxReplayDead: () => {
      replayedDead += 1;
      return 2;
    },
    metrics: () => ({
      counters: { dedupe_claims_total: 5, dedupe_duplicates_total: 2, dedupe_releases_total: 1 },
      outbox: { delivered: 3, dead: 2, failedAttempts: 4, replays: 2, successRate: 3 / 7 },
      bridge: { connected: true, disconnectedSince: null, disconnectedMs: 0, lastDisconnectedMs: 1200, outages: 1 },
    }),
  };
  app.use((req, _res, next) => {
    req.user = req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : undefined;
    next();
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/api/zhiyu/metrics")) {
      return new Response(JSON.stringify({
        ok: true,
        firstResponse: { samples: 2, avgMs: 1500, maxMs: 2000 },
        counts: { rooms: 3, identityLinks: 1 },
      }), { status: 200 });
    }
    return originalFetch(url, init);
  };
  try {
    registerZhiyuImBridgeRoutes({
      app,
      db: { getBot: (id) => (id === bot.id ? bot : null) },
      authEnabled: false,
      zhiyuImBridge: bridge,
    });
    const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    const base = `http://127.0.0.1:${srv.address().port}`;
    const h = { "x-user": "alice@x", "Content-Type": "application/json" };
    try {
      const room = await (await fetch(`${base}/api/zhiyu-im-bridge/bots/b1/room`, { headers: h })).json();
      assert.equal(room.delivery.state, "degraded", "/room carries delivery health");
      assert.equal(room.delivery.outbox.dead, 2);

      const bad = await fetch(`${base}/api/zhiyu-im-bridge/bots/b1/outbox?state=weird`, { headers: h });
      assert.equal(bad.status, 400);
      const list = await (await fetch(`${base}/api/zhiyu-im-bridge/bots/b1/outbox?state=dead`, { headers: h })).json();
      assert.equal(list.items.length, 1);
      assert.equal(list.items[0].text, "答");

      const replayMiss = await fetch(`${base}/api/zhiyu-im-bridge/bots/b1/outbox/404/replay`, { method: "POST", headers: h });
      assert.equal(replayMiss.status, 404);
      const replay = await (await fetch(`${base}/api/zhiyu-im-bridge/bots/b1/outbox/9/replay`, { method: "POST", headers: h })).json();
      assert.equal(replay.replayed, true);
      replayedSingle += 1;
      assert.equal(replayedSingle, 1);

      const replayDead = await (await fetch(`${base}/api/zhiyu-im-bridge/bots/b1/outbox/replay-dead`, { method: "POST", headers: h })).json();
      assert.equal(replayDead.replayed, 2);
      assert.equal(replayedDead, 1);

      const metrics = await (await fetch(`${base}/api/zhiyu-im-bridge/metrics`, { headers: h })).json();
      assert.equal(metrics.counters.dedupe_duplicates_total, 2);
      assert.equal(metrics.outbox.dead, 2);
      assert.equal(metrics.gateway.ok, true);
      assert.equal(metrics.gateway.firstResponse.avgMs, 1500);
    } finally {
      srv.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("gateway GET /api/zhiyu/metrics: authenticated read exposes first-response + counts", async () => {
  const express = (await import("express")).default;
  const { registerZhiyuRoutes } = await import("../gateway/zhiyu/index.js");
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  const dir = mkdtempSync(path.join(os.tmpdir(), "zhiyu-metrics-route-"));
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: dir,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {},
    startTimers: false,
  });
  try {
    const room = zhiyu.store.roomCreate({ title: "观测房", ownerEmail: "owner@x" });
    zhiyu.store.messageAppend({ roomId: room.id, kind: "human", content: "在吗", createdAt: "2026-12-25T00:00:00.000Z" });
    zhiyu.store.messageAppend({ roomId: room.id, kind: "agent", content: "在", fromAgent: 1, createdAt: "2026-12-25T00:00:00.800Z" });
    zhiyu.store.identityLinkSet({ ownerEmail: "owner@x", email: "owner@x", channel: "im:telegram", externalId: "cust-8", display: "Cust" });
    const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
    try {
      const base = `http://127.0.0.1:${srv.address().port}`;
      const unauth = await fetch(`${base}/api/zhiyu/metrics`);
      assert.equal(unauth.status, 401);
      const res = await fetch(`${base}/api/zhiyu/metrics`, { headers: { "x-user": "owner@x" } });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.firstResponse.samples, 1);
      assert.equal(body.firstResponse.avgMs, 800);
      assert.equal(body.counts.rooms, 1);
      assert.equal(body.counts.identityLinks, 1);
    } finally {
      srv.close();
    }
  } finally {
    zhiyu.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway store commMetrics: first-response latency + message/identity counters persist", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "zhiyu-metrics-"));
  try {
    const store = createZhiyuStore({ file: path.join(dir, "zhiyu.db") });
    const room = store.roomCreate({ title: "指标房", ownerEmail: "owner@x" });
    store.messageAppend({ roomId: room.id, kind: "human", content: "你好", createdAt: "2026-12-25T00:00:00.000Z" });
    store.messageAppend({ roomId: room.id, kind: "agent", content: "在的", fromAgent: 1, createdAt: "2026-12-25T00:00:01.500Z" });
    store.messageAppend({ roomId: room.id, kind: "human", content: "再来", createdAt: "2026-12-25T00:00:02.000Z" });
    store.identityLinkSet({ ownerEmail: "owner@x", email: "owner@x", channel: "im:telegram", externalId: "cust-7", display: "Cust" });

    let m = store.commMetrics();
    assert.equal(m.firstResponse.samples, 1);
    assert.equal(m.firstResponse.avgMs, 1500);
    assert.equal(m.firstResponse.maxMs, 1500);
    assert.equal(m.firstResponse.pending, 1, "second human message is still waiting for a reply");
    assert.equal(m.counters.messages_total, 3);
    assert.equal(m.counters.human_messages_total, 2);
    assert.equal(m.counters.agent_messages_total, 1);
    assert.equal(m.counts.rooms, 1);
    assert.equal(m.counts.identityLinks, 1);
    store.close();

    // Reopen: cumulative counters survive restart (not reset on pod roll).
    const reopened = createZhiyuStore({ file: path.join(dir, "zhiyu.db") });
    m = reopened.commMetrics();
    assert.equal(m.firstResponse.samples, 1);
    assert.equal(m.firstResponse.avgMs, 1500);
    assert.equal(m.counters.messages_total, 3);
    assert.equal(m.counts.identityLinks, 1);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});