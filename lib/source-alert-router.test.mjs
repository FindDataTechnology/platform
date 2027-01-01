import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  createSourceAlertRouter,
  detectSourceAnomaly,
  formatDowntime,
  resolveSourceAlertSeverity,
} from "./source-alert-router.js";
import { BROADCAST_LEDGER_DDL, createNotificationStore } from "./broadcast-store.js";
import { configureChannelRuntime } from "./notification-channels/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const T0 = Date.parse("2026-12-27T00:00:00.000Z");
const WINDOW = 5 * 60 * 1000;

function recordingSeams() {
  const calls = [];
  const ledgerCalls = [];
  const seq = [];
  let clock = T0;
  const deliver = async (message, channels) => {
    seq.push(`deliver:${message.event}`);
    calls.push({message, channels: [...channels]});
    return {
      overallSuccess: true,
      results: channels.map((channelId) => ({success: true, channelId, messageId: message.id})),
    };
  };
  const recordAlert = async (message) => {
    seq.push(`ledger:${message.event}`);
    ledgerCalls.push(message);
    return {ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1};
  };
  return {
    calls,
    ledgerCalls,
    seq,
    deliver,
    recordAlert,
    now: () => clock,
    advance: (ms) => {
      clock += ms;
      return clock;
    },
    set: (ms) => {
      clock = ms;
      return clock;
    },
  };
}

function sourceRow(overrides = {}) {
  const clock = overrides._now ?? T0;
  return {
    source: "govcn",
    status: "ok",
    watermark_published: "2026-12-26T23:00:00Z",
    watermark_item_id: "wm-1",
    last_success_at: new Date(clock - 60_000).toISOString(),
    last_error: null,
    consecutive_failures: 0,
    lag_p95_seconds: 1000,
    ...overrides,
  };
}

test("classification reads fd-info/stream_health rows: null watermark is an anomaly, not zero", () => {
  const domains = JSON.parse(fs.readFileSync(path.join(ROOT, "web/public/domains.json"), "utf8"));
  const gov = domains.domains.find((entry) => entry.id === "gov-politics");
  const body = String(gov.demo.sample.body);
  const rows = (body.match(/\{"source":"[^"]+",[^}]*\}/g) ?? []).map((row) => JSON.parse(row));
  assert.ok(rows.length >= 4);
  const now = Date.parse("2026-12-06T12:20:00Z");

  const byId = Object.fromEntries(rows.map((row) => [row.source, detectSourceAnomaly(row, {now})]));
  assert.equal(byId.govcn.anomalous, true);
  assert.deepEqual(byId.govcn.reasons, ["watermark_missing", "lag_exceeded"]);
  assert.equal(byId.govcn.detail.watermark_published, null);
  assert.equal(byId.govcn.detail.lag_p95_seconds, 312802713);
  for (const healthyId of ["cn-gov", "cninfo", "news-rss"]) {
    assert.equal(byId[healthyId].anomalous, false, `${healthyId} should be healthy`);
  }

  const errorRow = sourceRow({status: "error", last_error: "http 503", consecutive_failures: 3, _now: T0});
  const errorCheck = detectSourceAnomaly(errorRow, {now: T0});
  assert.equal(errorCheck.anomalous, true);
  assert.deepEqual(errorCheck.reasons, ["source_error", "consecutive_failures", "last_error"]);
});

test("severity resolution honors config overrides and upgrades any severe symptom", () => {
  const anomaly = {
    anomalous: true,
    reasons: ["watermark_missing", "lag_exceeded"],
    signature: "watermark_missing+lag_exceeded",
    detail: {},
  };
  const defaults = {
    default: "minor",
    byReason: {watermark_missing: "severe", lag_exceeded: "minor"},
    bySource: {},
  };
  assert.equal(resolveSourceAlertSeverity("govcn", anomaly, defaults), "severe");
  assert.equal(
    resolveSourceAlertSeverity("govcn", anomaly, {...defaults, bySource: {govcn: "minor"}}),
    "minor",
  );
  assert.equal(
    resolveSourceAlertSeverity("govcn", anomaly, {...defaults, bySource: {govcn: {watermark_missing: "minor"}}}),
    "minor",
  );
  assert.equal(
    resolveSourceAlertSeverity(
      "cn-gov",
      {anomalous: true, reasons: ["lag_exceeded"], signature: "lag_exceeded", detail: {}},
      {...defaults, byReason: {...defaults.byReason, lag_exceeded: "severe"}},
    ),
    "severe",
  );
  assert.equal(
    resolveSourceAlertSeverity("govcn", anomaly, defaults, () => "minor"),
    "minor",
  );
});

test("acc-gov-route-1: persistent anomaly routes by severity, minor into digest, no repeat on same channel", async () => {
  const seams = recordingSeams();
  const router = createSourceAlertRouter({
    pollWindowMs: WINDOW,
    channels: {minor: ["digest"], severe: ["inbox", "email", "webhook"]},
    now: seams.now,
    deliver: seams.deliver,
    recordAlert: seams.recordAlert,
  });

  const anomalous = sourceRow({
    source: "govcn",
    watermark_published: null,
    watermark_item_id: null,
    last_success_at: new Date(T0 - 10 * 60_000).toISOString(),
    lag_p95_seconds: 312802713,
    _now: T0,
  });

  // First observation only starts the clock — nothing is sent inside the window.
  let out = await router.check({sources: [anomalous]});
  assert.equal(out.results[0].action, "pending");
  assert.equal(seams.calls.length, 0);
  assert.equal(seams.ledgerCalls.length, 0);

  seams.advance(2 * 60_000);
  out = await router.check({sources: [anomalous]});
  assert.equal(out.results[0].action, "pending");
  assert.equal(seams.calls.length, 0);

  // Persisted past one full polling window → severe → configured immediate channels.
  seams.advance(WINDOW);
  out = await router.check({sources: [anomalous]});
  assert.equal(out.results[0].action, "firing");
  assert.equal(out.results[0].severity, "severe");
  assert.deepEqual(out.results[0].channels, ["inbox", "email", "webhook"]);
  assert.equal(seams.calls.length, 1);
  assert.deepEqual(seams.calls[0].channels, ["inbox", "email", "webhook"]);
  assert.equal(seams.calls[0].message.event, "source.anomaly");
  assert.equal(seams.calls[0].message.payload.source, "govcn");
  assert.equal(seams.calls[0].message.payload.reasons.includes("watermark_missing"), true);
  assert.equal(seams.ledgerCalls.length, 1);
  assert.deepEqual(seams.seq, ["ledger:source.anomaly", "deliver:source.anomaly"]);

  // Same anomaly on the same channels: no repeat bombardment.
  seams.advance(WINDOW);
  out = await router.check({sources: [anomalous]});
  assert.equal(out.results[0].action, "suppressed");
  assert.equal(seams.calls.length, 1);
  assert.equal(seams.ledgerCalls.length, 1);

  // A minor anomaly (lag only) goes to the digest, not the immediate channels.
  const minorRouter = createSourceAlertRouter({
    pollWindowMs: WINDOW,
    channels: {minor: ["digest"], severe: ["inbox", "email", "webhook"]},
    now: seams.now,
    deliver: seams.deliver,
    recordAlert: seams.recordAlert,
  });
  const minor = sourceRow({
    source: "news-rss",
    last_success_at: new Date(seams.now() - 60_000).toISOString(),
    lag_p95_seconds: 10 * 24 * 3600,
    _now: seams.now(),
  });
  await minorRouter.check({sources: [minor]});
  seams.advance(WINDOW);
  out = await minorRouter.check({sources: [minor]});
  assert.equal(out.results[0].action, "firing");
  assert.equal(out.results[0].severity, "minor");
  assert.deepEqual(out.results[0].channels, ["digest"]);
  assert.equal(seams.calls.length, 1, "minor digest must not touch immediate channels");
  assert.equal(minorRouter.digest().length, 1);
  assert.equal(minorRouter.digest()[0].kind, "anomaly");
  assert.equal(minorRouter.digest()[0].source, "news-rss");

  seams.advance(WINDOW);
  out = await minorRouter.check({sources: [minor]});
  assert.equal(out.results[0].action, "suppressed");
  assert.equal(minorRouter.digest().length, 1);

  const flushed = await minorRouter.flushDigest();
  assert.equal(flushed.empty, false);
  assert.equal(flushed.count, 1);
  assert.equal(flushed.message.event, "source.anomaly.digest");
  assert.deepEqual(flushed.message.payload.entries.map((entry) => entry.source), ["news-rss"]);
  assert.equal(seams.calls.length, 2);
  assert.deepEqual(seams.calls[1].channels, ["inbox"]);
  assert.equal(minorRouter.digest().length, 0);
  assert.equal((await minorRouter.flushDigest()).empty, true);
});

test("acc-gov-route-1: configured severity override changes the routed channel", async () => {
  const seams = recordingSeams();
  const router = createSourceAlertRouter({
    pollWindowMs: WINDOW,
    channels: {minor: ["digest"], severe: ["inbox", "webhook"]},
    severity: {bySource: {govcn: "minor"}},
    now: seams.now,
    deliver: seams.deliver,
    recordAlert: seams.recordAlert,
  });
  const row = sourceRow({
    source: "govcn",
    watermark_published: null,
    lag_p95_seconds: 312802713,
    _now: T0,
  });
  await router.check({sources: [row]});
  seams.advance(WINDOW);
  const out = await router.check({sources: [row]});
  assert.equal(out.results[0].action, "firing");
  assert.equal(out.results[0].severity, "minor");
  assert.deepEqual(out.results[0].channels, ["digest"]);
  assert.equal(seams.calls.length, 0);
  assert.equal(router.digest().length, 1);
});

test("acc-gov-route-2: recovery sends resolution with downtime on the same channels", async () => {
  const seams = recordingSeams();
  const router = createSourceAlertRouter({
    pollWindowMs: WINDOW,
    channels: {minor: ["digest"], severe: ["inbox", "email", "webhook"]},
    now: seams.now,
    deliver: seams.deliver,
    recordAlert: seams.recordAlert,
  });
  const lastGoodAt = T0 - 10 * 60_000;
  const anomalous = sourceRow({
    source: "govcn",
    watermark_published: null,
    watermark_item_id: null,
    last_success_at: new Date(lastGoodAt).toISOString(),
    lag_p95_seconds: 312802713,
    _now: T0,
  });
  await router.check({sources: [anomalous]});
  seams.advance(WINDOW);
  let out = await router.check({sources: [anomalous]});
  assert.equal(out.results[0].action, "firing");
  const initialChannels = [...out.results[0].channels];
  assert.deepEqual(initialChannels, ["inbox", "email", "webhook"]);

  // Next health check: source resumed updating.
  seams.advance(10 * 60_000);
  const recoveredAt = seams.now();
  const recovered = sourceRow({
    source: "govcn",
    watermark_published: "2026-12-27T00:15:00Z",
    watermark_item_id: "wm-2",
    last_success_at: new Date(recoveredAt).toISOString(),
    lag_p95_seconds: 1200,
    _now: recoveredAt,
  });
  out = await router.check({sources: [recovered]});
  assert.equal(out.results[0].action, "resolved");
  assert.deepEqual(out.results[0].channels, initialChannels);
  const expectedDowntime = recoveredAt - lastGoodAt;
  assert.equal(out.results[0].downtime_ms, expectedDowntime);
  assert.equal(out.results[0].downtime_seconds, Math.round(expectedDowntime / 1000));
  assert.equal(seams.calls.length, 2);
  const resolutionCall = seams.calls[1];
  assert.deepEqual(resolutionCall.channels, initialChannels);
  assert.equal(resolutionCall.message.event, "source.anomaly.resolved");
  assert.equal(resolutionCall.message.payload.downtime_ms, expectedDowntime);
  assert.equal(resolutionCall.message.payload.downtime_seconds, Math.round(expectedDowntime / 1000));
  assert.match(resolutionCall.message.payload.summary, /停更时长/);
  assert.equal(resolutionCall.message.payload.downtime_human, formatDowntime(expectedDowntime));
  assert.equal(seams.ledgerCalls.length, 2);
  assert.equal(router.state().length, 0);

  // Incident is closed: a later fresh anomaly can alert again.
  seams.advance(WINDOW);
  const again = sourceRow({
    source: "govcn",
    watermark_published: null,
    last_success_at: new Date(seams.now() - 60_000).toISOString(),
    lag_p95_seconds: 400_000_000,
    _now: seams.now(),
  });
  await router.check({sources: [again]});
  seams.advance(WINDOW);
  out = await router.check({sources: [again]});
  assert.equal(out.results[0].action, "firing");
  assert.equal(seams.calls.length, 3);
});

test("acc-gov-route-2: minor recovery lands in the digest with downtime and same digest channel", async () => {
  const seams = recordingSeams();
  const router = createSourceAlertRouter({
    pollWindowMs: WINDOW,
    now: seams.now,
    deliver: seams.deliver,
    recordAlert: seams.recordAlert,
  });
  const lastGoodAt = T0 - 60_000;
  const minor = sourceRow({
    source: "news-rss",
    last_success_at: new Date(lastGoodAt).toISOString(),
    lag_p95_seconds: 10 * 24 * 3600,
    _now: T0,
  });
  await router.check({sources: [minor]});
  seams.advance(WINDOW);
  let out = await router.check({sources: [minor]});
  assert.equal(out.results[0].action, "firing");
  assert.deepEqual(out.results[0].channels, ["digest"]);

  seams.advance(30 * 60_000);
  const recoveredAt = seams.now();
  const recovered = sourceRow({
    source: "news-rss",
    watermark_published: "2026-12-27T00:40:00Z",
    last_success_at: new Date(recoveredAt).toISOString(),
    lag_p95_seconds: 500,
    _now: recoveredAt,
  });
  out = await router.check({sources: [recovered]});
  assert.equal(out.results[0].action, "resolved");
  assert.deepEqual(out.results[0].channels, ["digest"]);
  assert.equal(out.results[0].downtime_ms, recoveredAt - lastGoodAt);
  const digest = router.digest();
  assert.equal(digest.length, 2);
  assert.equal(digest[0].kind, "anomaly");
  assert.equal(digest[1].kind, "resolved");
  assert.equal(digest[1].downtime_ms, recoveredAt - lastGoodAt);
  assert.equal(digest[1].downtime_seconds, Math.round((recoveredAt - lastGoodAt) / 1000));
  assert.equal(seams.calls.length, 0, "digest route stays out of immediate channels");

  const flushed = await router.flushDigest();
  assert.equal(flushed.count, 2);
  assert.equal(flushed.message.payload.entries[1].kind, "resolved");
  assert.equal(flushed.message.payload.entries[1].downtime_seconds, Math.round((recoveredAt - lastGoodAt) / 1000));
});

test("recovering before one polling window clears the pending anomaly without sending", async () => {
  const seams = recordingSeams();
  const router = createSourceAlertRouter({
    pollWindowMs: WINDOW,
    now: seams.now,
    deliver: seams.deliver,
    recordAlert: seams.recordAlert,
  });
  const anomalous = sourceRow({source: "govcn", watermark_published: null, _now: T0});
  await router.check({sources: [anomalous]});
  seams.advance(60_000);
  const recovered = sourceRow({
    source: "govcn",
    watermark_published: "2026-12-27T00:01:00Z",
    last_success_at: new Date(seams.now()).toISOString(),
    _now: seams.now(),
  });
  const out = await router.check({sources: [recovered]});
  assert.equal(out.results[0].action, "cleared");
  assert.equal(seams.calls.length, 0);
  assert.equal(seams.ledgerCalls.length, 0);
  assert.equal(router.state().length, 0);
});

test("real channel path: alert and resolution persist to the notification store inbox", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "source-alert-router-"));
  const db = new DatabaseSync(path.join(dir, "app.db"));
  db.exec(BROADCAST_LEDGER_DDL);
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY, broadcast_id TEXT, recipient_kind TEXT NOT NULL, recipient_id TEXT NOT NULL,
    source TEXT NOT NULL, ref_json TEXT, action_json TEXT, title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'unread', created_at TEXT NOT NULL,
    acted_at TEXT, acted_by TEXT)`);
  const store = createNotificationStore({db});
  configureChannelRuntime({
    notifyStore: store,
    broadcastWs: null,
    sseClients: null,
    env: () => ({NOTIFY_OWNER_EMAIL: "oncall@example.com"}),
  });

  try {
    let clock = T0;
    const router = createSourceAlertRouter({
      pollWindowMs: WINDOW,
      channels: {minor: ["digest"], severe: ["inbox"]},
      now: () => clock,
      recordAlert: async () => ({ok: true}),
    });
    const anomalous = sourceRow({
      source: "govcn",
      watermark_published: null,
      watermark_item_id: null,
      last_success_at: new Date(T0 - 5 * 60_000).toISOString(),
      lag_p95_seconds: 312_802_713,
      _now: T0,
    });
    await router.check({sources: [anomalous]});
    clock += WINDOW;
    let out = await router.check({sources: [anomalous]});
    assert.equal(out.results[0].action, "firing");
    assert.equal(out.results[0].delivery.results[0].success, true);
    assert.equal(out.results[0].delivery.results[0].channelId, "inbox");

    clock += 5 * 60_000;
    const recoveredAt = clock;
    const recovered = sourceRow({
      source: "govcn",
      watermark_published: "2026-12-27T00:10:00Z",
      watermark_item_id: "wm-2",
      last_success_at: new Date(recoveredAt).toISOString(),
      lag_p95_seconds: 900,
      _now: recoveredAt,
    });
    out = await router.check({sources: [recovered]});
    assert.equal(out.results[0].action, "resolved");
    assert.equal(out.results[0].delivery.results[0].success, true);
    assert.equal(out.results[0].delivery.results[0].channelId, "inbox");

    const rows = store.listFor({recipientKind: "user", recipientId: "oncall@example.com"});
    assert.equal(rows.length, 2);
    const titles = rows.map((row) => row.title).sort();
    assert.deepEqual(titles, ["source.anomaly", "source.anomaly.resolved"]);
    const resolvedRow = rows.find((row) => row.title === "source.anomaly.resolved");
    assert.match(String(resolvedRow.body), /停更时长/);
  } finally {
    configureChannelRuntime({notifyStore: null, broadcastWs: null, sseClients: null, env: null});
    db.close();
  }
});