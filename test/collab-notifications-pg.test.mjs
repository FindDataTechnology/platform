// PostgreSQL integration test for O9 notification center (shared 5432, facet DB):
// deterministic emit/idempotency, quiet-hours scheduling + deliverDue, ack/
// narrative-read ack, feedback/noise, tenant isolation, and collab-metrics
// consumption (notification_ack_rate / ack latency p50 / noise_ratio).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createCollabNotificationsStore,
  emitNotification,
} from "../lib/collab-notifications-store.js";
import { createCollabMetricsStore } from "../lib/collab-metrics-store.js";
import { buildMetricDimensions, buildMetricSnapshot, loadMetricsCatalog } from "../lib/collab-metrics.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;

const T0 = Date.UTC(2026, 11, 26, 12, 0, 0);
const START = T0 - 7 * 86_400_000;
const QUIET_NOW = Date.UTC(2026, 11, 25, 16, 30, 0); // 00:30 Asia/Shanghai
const QUIET_END = Date.UTC(2026, 11, 25, 23, 0, 0); // 07:00 Asia/Shanghai

function profileWith(notifications = {}) {
  return {
    profileId: "o9-profile",
    profileVersion: "v2",
    tenantId: "ignored",
    profileFallback: false,
    config: {
      board: { density: "comfortable", layout: "timeline", defaultView: "narratives", defaultFilters: { kind: "non_standard", status: "all", onlyMine: false }, visibleFields: ["unread"] },
      notifications: {
        channels: ["in_app", "zhiyu_topic", "agent_message"],
        cadence: "instant",
        quietHours: { start: "00:00", end: "00:00", timezone: "Asia/Shanghai" },
        digestPeriod: "daily",
        ...notifications,
      },
      escalationSlaByKind: {},
      context: { tokenBudget: 2400, language: "zh-CN" },
    },
  };
}

test("PG notifications: emit, quiet-hours deliverDue, ack/feedback, tenant isolation, metrics", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantA = `o9p-a-${stamp}`;
  const tenantB = `o9p-b-${stamp}`;
  const recipient = "owner@local";
  const store = createCollabNotificationsStore({ url: pgUrl });
  const metricsStore = createCollabMetricsStore({ url: pgUrl, env: process.env, now: () => T0 });
  const pg = (await import("pg")).default;
  const pool = new pg.Pool({ connectionString: pgUrl, max: 2 });
  try {
    await store.ensureSchema();

    // 1) normal notification: in_app delivered, other channels pending_adapter
    const n1Time = T0 - 3_600_000;
    const n1 = await emitNotification({
      store,
      profile: profileWith(),
      now: n1Time,
      input: { tenantId: tenantA, recipient, category: "attention", sourceType: "attention", sourceId: "att:1", title: "待拍板：确认窗口", body: "请确认发布窗口", priority: "high" },
    });
    assert.equal(n1.created, true);
    assert.deepEqual(n1.receiptsCreated.sort(), ["agent_message", "in_app", "zhiyu_topic"].sort());
    assert.equal(n1.receipts.find((r) => r.channel === "in_app").status, "delivered");
    assert.equal(n1.receipts.find((r) => r.channel === "zhiyu_topic").status, "pending_adapter");
    const dup = await emitNotification({
      store,
      profile: profileWith(),
      now: n1Time + 1000,
      input: { tenantId: tenantA, recipient, category: "attention", sourceType: "attention", sourceId: "att:1", title: "待拍板：确认窗口", priority: "high" },
    });
    assert.equal(dup.notificationId, n1.notificationId);
    assert.equal(dup.created, false);
    assert.equal(dup.receiptsCreated.length, 0);

    // ack after 2 minutes, idempotent on replay
    const acked1 = await store.ackNotification({ notificationId: n1.notificationId, tenantId: tenantA, recipient, channel: "in_app", actor: recipient, now: n1Time + 120_000 });
    assert.equal(acked1.changed, true);
    assert.equal(acked1.notification.status, "acked");
    assert.equal(acked1.notification.receipts.find((r) => r.channel === "in_app").ackedAt, n1Time + 120_000);
    const ackedAgain = await store.ackNotification({ notificationId: n1.notificationId, tenantId: tenantA, recipient, channel: "in_app", actor: "someone-else", now: n1Time + 900_000 });
    assert.equal(ackedAgain.changed, false);
    assert.equal(ackedAgain.notification.receipts.find((r) => r.channel === "in_app").ackedAt, n1Time + 120_000);
    const fb = await store.recordFeedback({ notificationId: n1.notificationId, tenantId: tenantA, recipient, channel: "in_app", verdict: "noisy", reason: "信息过载", actor: recipient, now: n1Time + 150_000 });
    assert.equal(fb.changed, true);
    assert.equal(fb.notification.receipts.find((r) => r.channel === "in_app").feedback, "noisy");

    // 2) quiet hours: scheduled, then delivered by deliverDue at quiet end
    const n2 = await emitNotification({
      store,
      profile: profileWith({ quietHours: { start: "23:00", end: "07:00", timezone: "Asia/Shanghai" } }),
      now: QUIET_NOW,
      input: { tenantId: tenantA, recipient, category: "attention", sourceType: "attention", sourceId: "att:2", title: "静默时段待拍板", priority: "normal" },
    });
    assert.equal(n2.receipts.find((r) => r.channel === "in_app").status, "scheduled");
    assert.equal(n2.receipts.find((r) => r.channel === "in_app").deliveredAt, null);
    const earlyDue = await store.deliverDue({ now: QUIET_NOW + 60_000, tenantId: tenantA });
    assert.equal(earlyDue.delivered, 0);
    const due = await store.deliverDue({ now: QUIET_END + 1000, tenantId: tenantA });
    assert.equal(due.delivered, 1);
    const afterDue = await store.getNotification(n2.notificationId);
    assert.equal(afterDue.receipts.find((r) => r.channel === "in_app").status, "delivered");
    assert.equal(afterDue.receipts.find((r) => r.channel === "in_app").deliveredAt, QUIET_END + 1000);

    // 3) narrative-linked notification auto-acked on narrative read (5 minutes later)
    const n3Time = T0 - 2_000_000;
    const n3 = await emitNotification({
      store,
      profile: profileWith(),
      now: n3Time,
      input: { tenantId: tenantA, recipient, category: "attention", sourceType: "attention", sourceId: "att:3", title: "叙事关联待拍板", narrativeId: "o9:narr:1", priority: "normal" },
    });
    assert.equal(n3.receipts.find((r) => r.channel === "in_app").status, "delivered");
    const readAck = await store.ackNarrativeNotifications({ tenantId: tenantA, narrativeId: "o9:narr:1", recipient, actor: recipient, source: "narrative_read", now: n3Time + 300_000 });
    assert.equal(readAck.acked, 1);
    const afterRead = await store.getNotification(n3.notificationId);
    const inApp3 = afterRead.receipts.find((r) => r.channel === "in_app");
    assert.equal(inApp3.status, "acked");
    assert.equal(inApp3.ackSource, "narrative_read");
    assert.equal(inApp3.ackedAt, n3Time + 300_000);

    // list + counts + tenant isolation
    const listed = await store.listNotifications({ tenantId: tenantA, recipient, now: T0 });
    assert.equal(listed.counts.total, 3);
    assert.equal(listed.counts.acked, 2);
    assert.equal(listed.counts.delivered, 1);
    assert.equal(listed.counts.unread, 1);
    assert.equal(listed.notifications.length, 3);
    assert.equal(listed.notifications.find((n) => n.notificationId === n2.notificationId).summary.delivered, 1);
    const unread = await store.listNotifications({ tenantId: tenantA, recipient, unreadOnly: true, now: T0 });
    assert.equal(unread.notifications.length, 1);
    assert.equal(unread.notifications[0].notificationId, n2.notificationId);
    const listedB = await store.listNotifications({ tenantId: tenantB, recipient, now: T0 });
    assert.equal(listedB.notifications.length, 0);
    await assert.rejects(
      () => store.ackNotification({ notificationId: n1.notificationId, tenantId: tenantB, recipient, channel: "in_app", now: T0 }),
      (e) => e.code === "COLLAB_NOTIFICATION_CROSS_TENANT",
    );
    await assert.rejects(
      () => store.ackNotification({ notificationId: n1.notificationId, tenantId: tenantA, recipient: "other@local", channel: "in_app", now: T0 }),
      (e) => e.code === "COLLAB_NOTIFICATION_RECIPIENT_MISMATCH",
    );
    await assert.rejects(
      () => store.ackNotification({ notificationId: n1.notificationId, tenantId: tenantA, recipient, channel: "zhiyu_topic", now: T0 }),
      (e) => e.code === "COLLAB_NOTIFICATION_NOT_DELIVERED",
    );

    // 4) metrics consume receipts: 3 delivered, 2 acked (2min + 5min), 1 noisy
    const loaded = await metricsStore.loadMetricData({ tenantId: tenantA, windowStart: START, windowEnd: T0 });
    assert.equal(loaded.sourceCounts.notificationReceipts, 9);
    assert.equal(loaded.data.notificationReceipts.length, 9);
    const catalog = loadMetricsCatalog();
    const dims = buildMetricDimensions(
      { tenantId: tenantA, generation: "o9test", blueprintVersion: "9", gitSha: "o9test", profileId: "system-default", profileVersion: "v1", harness: "all", role: "all", windowStart: START, windowEnd: T0 },
      catalog,
    );
    const snap = buildMetricSnapshot({ catalog, dims, data: loaded.data, now: T0, windowLabel: "7d" });
    const byId = Object.fromEntries(snap.metrics.map((m) => [m.id, m]));
    const ackRate = byId.notification_ack_rate;
    assert.equal(ackRate.numeratorValue, 2);
    assert.equal(ackRate.denominatorValue, 3);
    assert.equal(ackRate.value, 0.666667);
    assert.equal(ackRate.sourceCounts.pendingAdapter, 6);
    assert.equal(ackRate.sourceCounts.scheduled, 0);
    assert.equal(ackRate.dataQuality.status, "partial");
    const latency = byId.notification_ack_latency_p50_minutes;
    assert.equal(latency.value, 3.5, "p50 of 2min and 5min");
    assert.equal(latency.denominatorValue, 2);
    assert.equal(latency.sourceCounts.latencies, 2);
    const noise = byId.noise_ratio;
    assert.equal(noise.numeratorValue, 1);
    assert.equal(noise.denominatorValue, 3);
    assert.equal(noise.value, 0.333333);
    assert.equal(noise.sourceCounts.feedbackNoisy, 1);

    // Another tenant sees no receipts -> metrics stay explicitly null (not 0).
    const loadedB = await metricsStore.loadMetricData({ tenantId: tenantB, windowStart: START, windowEnd: T0 });
    assert.equal(loadedB.data.notificationReceipts.length, 0);
    const snapB = buildMetricSnapshot({ catalog, dims: buildMetricDimensions({ ...dims, tenantId: tenantB }, catalog), data: loadedB.data, now: T0, windowLabel: "7d" });
    const bById = Object.fromEntries(snapB.metrics.map((m) => [m.id, m]));
    assert.equal(bById.notification_ack_rate.value, null);
    assert.equal(bById.notification_ack_rate.dataQuality.reason, "no_delivered_notifications");
    assert.equal(bById.noise_ratio.value, null);
  } finally {
    try {
      await pool.query("DELETE FROM collab_notification_receipts WHERE tenant_id = ANY($1::text[])", [[tenantA, tenantB]]);
      await pool.query("DELETE FROM collab_notifications WHERE tenant_id = ANY($1::text[])", [[tenantA, tenantB]]);
    } catch {
      /* table may not exist if setup failed */
    }
    await metricsStore.close();
    await store.close();
    await pool.end();
  }
});