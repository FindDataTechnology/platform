// Core unit tests for O9 notification center (collab-notification/1):
// deterministic intents, profile-aware channel planning (quiet hours / cadence /
// urgent override / forced immediate noise), receipt ack idempotency, feedback
// and rollup summary. Pure — no PG.
import test from "node:test";
import assert from "node:assert/strict";
import {
  COLLAB_NOTIFICATION_SCHEMA,
  CollabNotificationError,
  applyReceiptAck,
  applyReceiptFeedback,
  buildAttentionNotificationInput,
  buildDigestNotificationInput,
  buildNotificationIntent,
  buildNotificationPlan,
  buildReceiptsForPlan,
  notificationRollupStatus,
  summarizeNotification,
} from "../lib/collab-notifications.js";

const NOW = Date.UTC(2026, 11, 26, 2, 5, 0); // 10:05 Asia/Shanghai

function profileWith(notifications, extra = {}) {
  return {
    profileId: "ops-test",
    profileVersion: "v2",
    tenantId: "tenant-a",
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
      ...extra,
    },
  };
}

test("intent id is deterministic per tenant/recipient/source; invalid inputs throw", () => {
  const a = buildNotificationIntent({ tenantId: "t1", recipient: "owner@local", sourceType: "attention", sourceId: "att:1", title: "待拍板", now: NOW });
  const b = buildNotificationIntent({ tenantId: "t1", recipient: "owner@local", sourceType: "attention", sourceId: "att:1", title: "待拍板", now: NOW + 999 });
  assert.equal(a.notificationId, b.notificationId);
  assert.equal(a.schema, COLLAB_NOTIFICATION_SCHEMA);
  assert.match(a.notificationId, /^ntf:[0-9a-f]{24}$/);
  const other = buildNotificationIntent({ tenantId: "t2", recipient: "owner@local", sourceType: "attention", sourceId: "att:1", title: "待拍板" });
  assert.notEqual(a.notificationId, other.notificationId);
  assert.throws(() => buildNotificationIntent({ sourceType: "attention", title: "x" }), (e) => e instanceof CollabNotificationError && e.code === "COLLAB_NOTIFICATION_INVALID");
  assert.throws(() => buildNotificationIntent({ sourceType: "attention", sourceId: "s1", title: "" }), (e) => e.code === "COLLAB_NOTIFICATION_INVALID");
});

test("default profile: in_app delivered now, other channels explicitly pending_adapter", () => {
  const intent = buildNotificationIntent({ tenantId: "t1", sourceType: "attention", sourceId: "att:1", title: "待拍板", now: NOW });
  const plan = buildNotificationPlan({ profile: profileWith({}), now: NOW });
  assert.deepEqual(plan.channels, ["in_app", "zhiyu_topic", "agent_message"]);
  assert.equal(plan.deliverNow, true);
  assert.equal(plan.scheduledReason, "immediate");
  const receipts = buildReceiptsForPlan({ intent, plan, now: NOW });
  assert.equal(receipts.length, 3);
  assert.equal(receipts[0].channel, "in_app");
  assert.equal(receipts[0].status, "delivered");
  assert.equal(receipts[0].deliveredAt, NOW);
  assert.equal(receipts[1].status, "pending_adapter");
  assert.equal(receipts[1].deliveredAt, null);
  assert.equal(receipts[1].metadata.adapter, "not_wired");
  assert.equal(receipts[2].channel, "agent_message");
  assert.equal(receipts[2].status, "pending_adapter");
  const summary = summarizeNotification(intent, receipts);
  assert.equal(summary.status, "delivered");
  assert.equal(summary.unread, true);
  assert.equal(summary.summary.delivered, 1);
  assert.equal(summary.summary.pendingAdapter, 2);
});

test("quiet hours defer normal notifications; urgent bypasses quiet hours without noise flag", () => {
  const quietNow = Date.UTC(2026, 11, 25, 16, 30, 0); // 00:30 Asia/Shanghai inside 23:00-07:00
  const profile = profileWith({ quietHours: { start: "23:00", end: "07:00", timezone: "Asia/Shanghai" } });
  const normal = buildNotificationPlan({ profile, now: quietNow });
  assert.equal(normal.quietHours.inQuietHours, true);
  assert.equal(normal.scheduledReason, "quiet_hours");
  assert.equal(normal.deliverNow, false);
  assert.ok(normal.scheduledAt > quietNow);
  assert.equal(normal.overrideNoise, false);
  const intent = buildNotificationIntent({ tenantId: "tenant-a", sourceType: "attention", sourceId: "att:q", title: "夜间待拍板", now: quietNow });
  const receipts = buildReceiptsForPlan({ intent, plan: normal, now: quietNow });
  assert.equal(receipts[0].status, "scheduled");
  assert.equal(receipts[0].deliveredAt, null);
  assert.equal(receipts[0].noiseFlag, false);

  const urgent = buildNotificationPlan({ profile, priority: "urgent", now: quietNow });
  assert.equal(urgent.deliverNow, true);
  assert.equal(urgent.scheduledAt, quietNow);
  assert.equal(urgent.scheduledReason, "urgent_override");
  assert.equal(urgent.overrideNoise, false);
  const urgentReceipts = buildReceiptsForPlan({ intent, plan: urgent, now: quietNow });
  assert.equal(urgentReceipts[0].status, "delivered");
  assert.equal(urgentReceipts[0].noiseFlag, false);
});

test("cadence window defers to next boundary; forced immediate flags cadence noise", () => {
  const profile = profileWith({ cadence: "hourly" });
  const normal = buildNotificationPlan({ profile, now: NOW });
  const boundary = Math.ceil(NOW / 3_600_000) * 3_600_000;
  assert.equal(normal.scheduledReason, "cadence_window");
  assert.equal(normal.scheduledAt, boundary);
  assert.equal(normal.deliverNow, false);

  const forced = buildNotificationPlan({ profile, now: NOW, immediate: true });
  assert.equal(forced.deliverNow, true);
  assert.equal(forced.scheduledReason, "forced_immediate");
  assert.equal(forced.overrideNoise, true);
  assert.equal(forced.overrideNoiseReason, "cadence_override");
  const intent = buildNotificationIntent({ tenantId: "tenant-a", sourceType: "system", sourceId: "sys:1", title: "强制推送", now: NOW });
  const receipts = buildReceiptsForPlan({ intent, plan: forced, now: NOW });
  assert.equal(receipts[0].status, "delivered");
  assert.equal(receipts[0].noiseFlag, true);
  assert.equal(receipts[0].noiseReason, "cadence_override");
  assert.equal(summarizeNotification(intent, receipts).summary.noisy, 1);
});

test("ack is idempotent on delivered receipts, rejects undelivered; feedback validates verdict", () => {
  const intent = buildNotificationIntent({ tenantId: "t1", sourceType: "attention", sourceId: "att:2", title: "待拍板", now: NOW });
  const plan = buildNotificationPlan({ profile: profileWith({}), now: NOW });
  const [inApp, pending] = buildReceiptsForPlan({ intent, plan, now: NOW });
  const acked = applyReceiptAck(inApp, { actor: "owner@local", source: "http_ack", now: NOW + 120_000 });
  assert.equal(acked.changed, true);
  assert.equal(acked.receipt.status, "acked");
  assert.equal(acked.receipt.ackedAt, NOW + 120_000);
  const again = applyReceiptAck(acked.receipt, { actor: "someone", now: NOW + 999_000 });
  assert.equal(again.changed, false);
  assert.equal(again.receipt.ackedAt, NOW + 120_000);
  assert.equal(again.receipt.ackActor, "owner@local");
  assert.throws(() => applyReceiptAck(pending, { now: NOW }), (e) => e.code === "COLLAB_NOTIFICATION_NOT_DELIVERED");

  const noisy = applyReceiptFeedback(acked.receipt, { verdict: "noisy", reason: "太频繁", actor: "owner@local", now: NOW + 300_000 });
  assert.equal(noisy.changed, true);
  assert.equal(noisy.receipt.feedback, "noisy");
  assert.equal(noisy.receipt.feedbackReason, "太频繁");
  assert.equal(applyReceiptFeedback(noisy.receipt, { verdict: "noisy", reason: "太频繁", now: NOW + 400_000 }).changed, false);
  assert.throws(() => applyReceiptFeedback(inApp, { verdict: "meh", now: NOW }), (e) => e.code === "COLLAB_NOTIFICATION_INVALID");
  assert.throws(() => applyReceiptFeedback(pending, { verdict: "useful", now: NOW }), (e) => e.code === "COLLAB_NOTIFICATION_NOT_DELIVERED");
});

test("rollup status and attention/digest input builders", () => {
  const intent = buildNotificationIntent({ tenantId: "t1", sourceType: "attention", sourceId: "att:3", title: "x", now: NOW });
  const plan = buildNotificationPlan({ profile: profileWith({}), now: NOW });
  const receipts = buildReceiptsForPlan({ intent, plan, now: NOW });
  const acked = receipts.map((r) => (r.channel === "in_app" ? applyReceiptAck(r, { now: NOW + 1000 }).receipt : r));
  assert.equal(notificationRollupStatus(acked), "acked");
  const pendingOnly = receipts.filter((r) => r.channel !== "in_app");
  assert.equal(notificationRollupStatus(pendingOnly), "pending_adapter");

  const attention = buildAttentionNotificationInput({
    item: { itemId: "fleet:msg1", kind: "fleet_escalation", title: "值守升级", summary: "需要人", owner: "agent:facet-steward-team/steward", priority: "high", escalationLevel: 1, narrativeId: "fleet:steward", deadlineAt: NOW + 3600_000 },
    tenantId: "t1",
  });
  assert.equal(attention.recipient, "owner@local", "agent owner falls back to human inbox");
  assert.equal(attention.category, "escalation");
  assert.equal(attention.sourceType, "attention");
  assert.equal(attention.sourceId, "fleet:msg1");
  assert.match(attention.body, /已升级 level 1/);
  const digest = buildDigestNotificationInput({ digest: { digestId: "profile-digest:t1:p:v1:daily:1", profileId: "p", profileVersion: "v1", title: "摘要", text: "# 摘要\n- 内容", period: "daily", citations: ["n1"] }, tenantId: "t1", recipient: "owner@local" });
  assert.equal(digest.category, "digest");
  assert.equal(digest.sourceId, "profile-digest:t1:p:v1:daily:1");
  assert.deepEqual(digest.metadata.citations, ["n1"]);
});