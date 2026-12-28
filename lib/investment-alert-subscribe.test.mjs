// product-blueprints/investment-research.yaml us-inv-alert-subscribe
// lib/investment-alert-subscribe —— 按系列告警订阅、触发推送（带系列标识）、状态读取。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ALERT_EVENT,
  SCHEMA,
  AlertSubscribeValidationError,
  createAlertSubscriptionService,
} from "./investment-alert-subscribe.js";
import { configureChannelRuntime } from "./notification-channels/index.js";
import { BROADCAST_LEDGER_DDL, createNotificationStore } from "./broadcast-store.js";

const T0 = Date.parse("2026-12-28T02:00:00.000Z");
const SERIES = { indicator: "000001_close", source: "astock" };

function seams() {
  const seq = [];
  const deliveries = [];
  const ledgers = [];
  let clock = T0;
  let seqNo = 0;
  return {
    seq,
    deliveries,
    ledgers,
    now: () => clock,
    advance(ms) {
      clock += ms;
      return clock;
    },
    newId: (prefix) => `${prefix}_${++seqNo}`,
    recordAlert: async (message) => {
      seq.push(`ledger:${message.event}`);
      ledgers.push(message);
      return { ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1 };
    },
    deliver: async (message, channels) => {
      seq.push(`deliver:${message.event}`);
      deliveries.push({ message, channels: [...channels] });
      return {
        overallSuccess: true,
        results: channels.map((channelId) => ({ success: true, channelId, messageId: message.id, persisted: true })),
      };
    },
  };
}

test("subscribe returns subscription id and default stale rule; validation fails loudly", () => {
  const s = seams();
  const service = createAlertSubscriptionService(s);
  const created = service.subscribe({ series: SERIES });
  assert.equal(created.ok, true);
  assert.equal(created.schema, SCHEMA);
  assert.equal(created.subscription_id, "sub_1");
  assert.equal(created.subscription.id, "sub_1");
  assert.deepEqual(created.subscription.series, SERIES);
  assert.equal(created.subscription.series_key, "astock:000001_close");
  assert.deepEqual(created.subscription.rule, { type: "stale", max_age_days: 7 });
  assert.deepEqual(created.subscription.channels, ["inbox"]);
  assert.equal(created.subscription.status, "normal");

  assert.throws(() => service.subscribe({ series: { indicator: "" } }), (err) => err.code === "INVALID_SERIES");
  assert.throws(
    () => service.subscribe({ series: SERIES, rule: { operator: "wat", threshold: 1 } }),
    (err) => err.code === "INVALID_RULE",
  );
  assert.throws(
    () => service.subscribe({ series: SERIES, rule: { type: "threshold", operator: "gt" } }),
    (err) => err.code === "INVALID_RULE",
  );
  assert.throws(
    () => service.subscribe({ series: SERIES, channels: ["pigeon"] }),
    (err) => err.code === "INVALID_CHANNELS",
  );
  const err = new AlertSubscribeValidationError("X", "m", { field: "f" });
  assert.deepEqual(err.toJSON(), { code: "X", message: "m", field: "f" });
});

test("threshold trigger pushes with series identifier after ledger, duplicate observation suppressed", async () => {
  const s = seams();
  const service = createAlertSubscriptionService(s);
  const created = service.subscribe({
    series: SERIES,
    rule: { operator: "gt", threshold: 13 },
    channels: ["inbox", "email"],
  });

  const triggered = await service.evaluate({
    series: SERIES,
    point: { date: "2026-12-27", value: 15 },
  });
  assert.equal(triggered.ok, true);
  assert.equal(triggered.evaluated, 1);
  assert.equal(triggered.triggered, 1);
  const result = triggered.results[0];
  assert.equal(result.subscription_id, created.subscription_id);
  assert.equal(result.triggered, true);
  assert.equal(result.status, "alerting");
  assert.equal(result.trigger.id, "trg_2");
  assert.equal(result.trigger.subscription_id, created.subscription_id);
  assert.deepEqual(result.trigger.series, SERIES);
  assert.equal(result.trigger.indicator, "000001_close");
  assert.equal(result.trigger.source, "astock");
  assert.equal(result.trigger.triggered_at, new Date(T0).toISOString());
  assert.match(result.trigger.summary, /astock:000001_close/);

  // Push carries series id AND subscription id; ledger happens before delivery.
  assert.deepEqual(s.seq, [`ledger:${ALERT_EVENT}`, `deliver:${ALERT_EVENT}`]);
  const pushed = s.deliveries[0];
  assert.deepEqual(pushed.channels, ["inbox", "email"]);
  assert.equal(pushed.message.event, ALERT_EVENT);
  assert.equal(pushed.message.payload.subscription_id, created.subscription_id);
  assert.deepEqual(pushed.message.payload.series, SERIES);
  assert.equal(pushed.message.payload.series_key, "astock:000001_close");
  assert.equal(pushed.message.payload.indicator, "000001_close");
  assert.equal(pushed.message.payload.source, "astock");
  assert.match(pushed.message.payload.title, /astock:000001_close/);
  assert.match(pushed.message.payload.summary, /astock:000001_close/);
  assert.equal(result.notification.ledger.ok, true);
  assert.equal(result.notification.delivery.overall_success, true);
  assert.equal(result.notification.delivery.results.length, 2);

  // Same anomalous observation again: no repeat push, status stays alerting.
  s.advance(60_000);
  const dup = await service.evaluate({ series: SERIES, point: { date: "2026-12-27", value: 15 } });
  assert.equal(dup.triggered, 0);
  assert.equal(dup.suppressed, 1);
  assert.equal(dup.results[0].suppressed, true);
  assert.equal(dup.results[0].status, "alerting");
  assert.equal(s.deliveries.length, 1);

  // A non-anomalous observation clears current alert status to normal (history kept).
  const clear = await service.evaluate({ series: SERIES, point: { date: "2026-12-28", value: 12 } });
  assert.equal(clear.triggered, 0);
  assert.equal(clear.results[0].status, "normal");
  const st = service.status();
  assert.equal(st.series[0].alert_status, "normal");
  assert.equal(st.series[0].trigger_count, 1);
  assert.ok(st.series[0].last_triggered_at);
});

test("stale rule triggers on latest_date age beyond max_age_days using as_of", async () => {
  const s = seams();
  const service = createAlertSubscriptionService(s);
  const created = service.subscribe({ series: SERIES, rule: { type: "stale", max_age_days: 7 } });

  const fresh = await service.evaluate({
    series: SERIES,
    latest_date: "2026-12-25",
    as_of: "2026-12-28",
  });
  assert.equal(fresh.triggered, 0);
  assert.equal(fresh.results[0].detail.age_days, 3);
  assert.equal(fresh.results[0].status, "normal");

  const stale = await service.evaluate({
    series: SERIES,
    latest_date: "2026-11-18",
    as_of: "2026-12-28",
  });
  assert.equal(stale.triggered, 1);
  const result = stale.results[0];
  assert.equal(result.subscription_id, created.subscription_id);
  assert.equal(result.trigger.detail.type, "stale");
  assert.equal(result.trigger.detail.latest_date, "2026-11-18");
  assert.equal(result.trigger.detail.age_days, 40);
  assert.equal(result.trigger.detail.max_age_days, 7);
  assert.equal(result.trigger.observed.latest_date, "2026-11-18");
  assert.match(result.trigger.summary, /距今 40 天/);
  assert.match(result.notification.message.payload.title, /astock:000001_close/);
  assert.equal(result.notification.delivery.results[0].channel_id, "inbox");
  assert.equal(result.notification.delivery.results[0].persisted, true);

  // Missing latest_date is skipped, not mistaken for healthy or anomalous.
  const skipped = await service.evaluate({ series: SERIES, as_of: "2026-12-28" });
  assert.equal(skipped.triggered, 0);
  assert.equal(skipped.results[0].skipped, "missing_latest_date");
  assert.equal(s.deliveries.length, 1);
});

test("status reads back current alert status for every subscribed series", async () => {
  const s = seams();
  const service = createAlertSubscriptionService(s);
  const a = service.subscribe({ series: SERIES, rule: { operator: "gt", threshold: 13 } });
  const b = service.subscribe({ series: { indicator: "000300_close", source: "astock" }, rule: { operator: "lt", threshold: 0 } });

  await service.evaluate({ series: SERIES, point: { date: "2026-12-27", value: 15 } });
  const st = service.status();
  assert.equal(st.ok, true);
  assert.equal(st.schema, SCHEMA);
  assert.match(st.as_of, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(st.subscribed_series_count, 2);
  const byKey = Object.fromEntries(st.series.map((entry) => [entry.series_key, entry]));
  assert.equal(byKey["astock:000001_close"].alert_status, "alerting");
  assert.deepEqual(byKey["astock:000001_close"].subscription_ids, [a.subscription_id]);
  assert.equal(byKey["astock:000001_close"].trigger_count, 1);
  assert.equal(byKey["astock:000001_close"].subscriptions[0].status, "alerting");
  assert.equal(byKey["astock:000001_close"].subscriptions[0].last_trigger_id, "trg_3");
  assert.equal(byKey["astock:000300_close"].alert_status, "normal");
  assert.deepEqual(byKey["astock:000300_close"].subscription_ids, [b.subscription_id]);
  assert.equal(byKey["astock:000300_close"].trigger_count, 0);
  assert.equal(byKey["astock:000300_close"].last_triggered_at, null);

  // Filter by indicator only returns the matching subscribed series.
  const filtered = service.status({ indicator: "000300_close" });
  assert.equal(filtered.subscribed_series_count, 1);
  assert.equal(filtered.series[0].series_key, "astock:000300_close");

  // list() keeps both subscriptions with ids.
  const listed = service.list();
  assert.equal(listed.count, 2);
  assert.deepEqual(listed.subscriptions.map((x) => x.id).sort(), [a.subscription_id, b.subscription_id].sort());
  assert.equal(service.get(a.subscription_id).triggers.length, 1);
  assert.throws(() => service.get("sub_missing"), (err) => err.code === "SUBSCRIPTION_NOT_FOUND");
});

test("real notification path: alert persists to SQLite inbox with series identifier", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "investment-alert-subscribe-"));
  const db = new DatabaseSync(path.join(dir, "app.db"));
  db.exec(BROADCAST_LEDGER_DDL);
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY, broadcast_id TEXT, recipient_kind TEXT NOT NULL, recipient_id TEXT NOT NULL,
    source TEXT NOT NULL, ref_json TEXT, action_json TEXT, title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'unread', created_at TEXT NOT NULL,
    acted_at TEXT, acted_by TEXT)`);
  const inbox = createNotificationStore({ db });
  configureChannelRuntime({
    notifyStore: inbox,
    broadcastWs: null,
    sseClients: null,
    env: () => ({ NOTIFY_OWNER_EMAIL: "research@example.com" }),
  });

  const ledgerEnvelopes = [];
  const ledgerStore = {
    insert: async (envelope) => {
      ledgerEnvelopes.push(envelope);
      return { created: true, message: { ...envelope, occurrences: 1 } };
    },
  };
  try {
    let clock = T0;
    const service = createAlertSubscriptionService({
      now: () => clock,
      newId: (prefix) => `${prefix}_real`,
      ledgerStore,
      ledgerEnv: {},
      defaultChannels: ["inbox"],
    });
    const created = service.subscribe({ series: SERIES, rule: { type: "stale", max_age_days: 7 } });
    clock += 1000;
    const out = await service.evaluate({
      series: SERIES,
      latest_date: "2026-11-18",
      as_of: "2026-12-28",
    });
    assert.equal(out.triggered, 1);
    assert.equal(out.results[0].notification.delivery.overall_success, true);
    assert.equal(out.results[0].notification.delivery.results[0].channel_id, "inbox");
    assert.equal(out.results[0].notification.delivery.results[0].persisted, true);

    assert.equal(ledgerEnvelopes.length, 1);
    assert.equal(ledgerEnvelopes[0].form, "alert");
    assert.match(ledgerEnvelopes[0].title, /investment\.series\.anomaly/);
    assert.match(ledgerEnvelopes[0].title, /astock:000001_close/);
    assert.match(ledgerEnvelopes[0].body, new RegExp(created.subscription_id));

    const rows = inbox.listFor({ recipientKind: "user", recipientId: "research@example.com" });
    assert.equal(rows.length, 1);
    assert.match(rows[0].title, /astock:000001_close/);
    assert.match(rows[0].body, /astock:000001_close/);
    assert.match(rows[0].body, /000001_close/);
    assert.match(rows[0].body, /astock/);
    assert.match(rows[0].body, new RegExp(created.subscription_id));
  } finally {
    configureChannelRuntime({ notifyStore: null, broadcastWs: null, sseClients: null, env: null });
    db.close();
  }
});
