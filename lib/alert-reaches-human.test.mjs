// Acceptance for ops story us-alert-reaches-human (A1):
// a synthetic platform alert travels the notification delivery path — first it
// is filed into the communication ledger (`agent_messages`, form=alert,
// to=topic:ops.alerts), then it fans out to the native inbox and the generic
// email/webhook exits (never mattermost), and it is readable through the /comm
// read API (GET /api/agent-messages).
//
// Real temp SQLite ledger + real notification store + real express HTTP.
// Nothing touches PG, SMTP or the network.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import { createMonitoringAdapter } from "./monitoring-adapter.js";
import { configureChannelRuntime, deliver as deliverChannels } from "./notification-channels/index.js";
import { BROADCAST_LEDGER_DDL, createNotificationStore } from "./broadcast-store.js";
import {
  openAgentMessageDb,
  createAgentMessageStore,
  resetAgentMessageDbCache,
} from "./agent-message-store.js";
import { resetNotifyLedgerStore } from "./notify-ledger-bridge.js";
import { registerAgentMessageRoutes } from "../server/routes/agent-messages.js";

const RULES = ["agent_stalled", "agent_error_spike", "memory_quota_exceeded", "distillation_backlog"];

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alert-reaches-human-"));
  const { db: ledgerDb } = openAgentMessageDb({ sqlitePath: path.join(dir, "agent-messages.db") });
  const ledger = createAgentMessageStore(ledgerDb);
  ledger.ensureSchema();

  const inboxDb = new DatabaseSync(path.join(dir, "app.db"));
  inboxDb.exec(BROADCAST_LEDGER_DDL);
  inboxDb.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY, broadcast_id TEXT, recipient_kind TEXT NOT NULL, recipient_id TEXT NOT NULL,
    source TEXT NOT NULL, ref_json TEXT, action_json TEXT, title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'unread', created_at TEXT NOT NULL,
    acted_at TEXT, acted_by TEXT)`);
  const inbox = createNotificationStore({ db: inboxDb });
  return { dir, ledger, inboxDb, inbox };
}

async function listen(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("A1: synthetic alert lands in the ledger first, fans out to inbox/email/webhook, readable from /comm", async () => {
  const fx = fixture();
  const seq = [];
  const webhookCalls = [];
  configureChannelRuntime({
    notifyStore: fx.inbox,
    broadcastWs: null,
    sseClients: null,
    env: () => ({
      NOTIFY_OWNER_EMAIL: "oncall@example.com",
      NOTIFY_WEBHOOK_URL: "https://hooks.example.test/ops",
    }),
    fetchImpl: async (url, opts) => {
      webhookCalls.push({ url, body: JSON.parse(opts.body) });
      return { ok: true, status: 200 };
    },
  });

  const app = express();
  app.use(express.json());
  registerAgentMessageRoutes(app, { store: fx.ledger });
  const server = await listen(app);

  try {
    let clock = 1_700_000_000_000;
    const orderedLedgerStore = {
      insert(envelope) {
        const rule = envelope.title.match(/\[alert\.([^\]]+)\]/)?.[1] ?? "?";
        seq.push(`ledger:${rule}`);
        return fx.ledger.insert(envelope);
      },
    };
    const adapter = createMonitoringAdapter({
      now: () => clock,
      ledgerStore: orderedLedgerStore,
      ledgerEnv: {},
      deliver: async (message, channels) => {
        seq.push(`deliver:${message.payload.rule}`);
        return deliverChannels(message, channels);
      },
    });

    // Inject synthetic signals that trip all four platform alert rules.
    adapter.record({category: "agent.lifecycle", type: "started", source: {kind: "agent", id: "oncall-probe"}, payload: {}});
    clock += 305_000;
    for (let i = 0; i < 15; i += 1) {
      adapter.record({category: "task.execution", type: "failed", source: {kind: "agent", id: "oncall-probe"}, payload: {}});
    }
    for (let i = 0; i < 85; i += 1) {
      adapter.record({category: "task.execution", type: "completed", source: {kind: "agent", id: "oncall-probe"}, payload: {}});
    }
    adapter.setGauge("quotaBytes", 100);
    adapter.setGauge("usageBytes", 95);
    adapter.setGauge("pendingDistill", 1500);

    const out = await adapter.evaluate();
    for (const rule of RULES) {
      const firing = out.results.find((r) => r.rule === rule && r.action === "firing");
      assert.ok(firing, `${rule} should fire`);
      assert.equal(firing.ledger.ok, true, `${rule} ledger write must succeed`);
    }

    // Ordering: every rule's ledger insert happens BEFORE its channel fanout.
    assert.deepEqual(seq, RULES.flatMap((rule) => [`ledger:${rule}`, `deliver:${rule}`]));

    // Ledger rows: one alert per rule, addressed to the ops topic.
    const rows = fx.ledger.listAll({ to: "topic:ops.alerts", limit: 50 });
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.equal(row.form, "alert");
      assert.equal(`${row.from.kind}:${row.from.id}`, "agent:notify");
      assert.equal(`${row.to.kind}:${row.to.id}`, "topic:ops.alerts");
      assert.match(row.title, /^\[alert\.(agent_stalled|agent_error_spike|memory_quota_exceeded|distillation_backlog)\] /);
      assert.match(row.refs[0], /^delivery:alert-/);
      assert.equal(row.state, "open");
    }

    // /comm read face: GET /api/agent-messages is what CommCenterPage reads.
    const res = await fetch(`${server.base}/api/agent-messages?to=topic:ops.alerts&state=open`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.count, 4);
    assert.ok(body.messages.every((m) => m.form === "alert"));
    const stalled = body.messages.find((m) => m.title.includes("alert.agent_stalled"));
    assert.ok(stalled, "the synthetic agent_stalled alert is visible in /comm");
    const one = await (await fetch(`${server.base}/api/agent-messages/${stalled.id}`)).json();
    assert.equal(one.ok, true);
    assert.equal(one.message.id, stalled.id);
    assert.equal(one.message.form, "alert");

    // Exits: native inbox + generic email/webhook only, never mattermost.
    const channelIds = out.results.flatMap((r) => (r.delivery?.results ?? []).map((x) => x.channelId));
    assert.deepEqual([...new Set(channelIds)].sort(), ["email", "inbox", "webhook"]);
    assert.ok(channelIds.every((id) => !/mattermost/i.test(id)));

    // Native inbox actually wrote rows for the on-call owner (every rule keeps inbox).
    const inboxRows = fx.inbox.listFor({recipientKind: "user", recipientId: "oncall@example.com"});
    assert.equal(inboxRows.length, 4);
    assert.ok(inboxRows.some((n) => n.title === "alert.agent_error_spike"));
    const inboxResults = out.results.flatMap((r) => (r.delivery?.results ?? []).filter((x) => x.channelId === "inbox"));
    assert.equal(inboxResults.length, 4);
    assert.ok(inboxResults.every((r) => r.success === true && r.persisted === true));

    // Generic webhook fired for the error-spike rule; generic email is honestly
    // skipped (not claimed as sent) when SMTP is unconfigured.
    assert.equal(webhookCalls.length, 1);
    assert.equal(webhookCalls[0].body.event, "alert.agent_error_spike");
    const emailResults = out.results.flatMap((r) => (r.delivery?.results ?? []).filter((x) => x.channelId === "email"));
    assert.equal(emailResults.length, 2);
    for (const r of emailResults) {
      assert.equal(r.success, false);
      assert.equal(r.skipped, true);
      assert.equal(r.error.code, "not_configured");
    }
  } finally {
    await server.close();
    configureChannelRuntime({notifyStore: null, broadcastWs: null, sseClients: null, fetchImpl: null, env: null});
    resetNotifyLedgerStore();
    resetAgentMessageDbCache();
    fx.inboxDb.close();
    fs.rmSync(fx.dir, {recursive: true, force: true});
  }
});