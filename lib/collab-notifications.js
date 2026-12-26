// ── Long-term collaboration notification center (collab-notification/1) ─────
//
// Pure core for O9 `us-collab-notification-center`: turns attention items /
// profile digests into deterministic notification intents, fans them out into
// per-channel receipts according to the effective interaction profile
// (channels, cadence, quiet hours), and applies acknowledgement / feedback.
//
// Delivery honesty: only the native `in_app` channel is wired here; the other
// configured channels are recorded as `pending_adapter` and are excluded from
// delivered-notification denominators. Missing PG rows stay explicitly null in
// metrics — never fabricated as zero.

import crypto from "node:crypto";
import {
  NOTIFICATION_CADENCE_MS,
  NOTIFICATION_CHANNELS,
  planProfileNotifications,
  systemDefaultResolvedProfile,
} from "./collab-profiles.js";

export const COLLAB_NOTIFICATION_SCHEMA = "collab-notification/1";
export const COLLAB_NOTIFICATION_RECEIPT_SCHEMA = "collab-notification-receipt/1";
export const COLLAB_NOTIFICATION_PLAN_SCHEMA = "collab-notification-plan/1";
export const COLLAB_NOTIFICATION_API_SCHEMA = "collab-notifications-api/1";

export const COLLAB_NOTIFICATION_TABLE = "collab_notifications";
export const COLLAB_NOTIFICATION_RECEIPT_TABLE = "collab_notification_receipts";

export const COLLAB_NOTIFICATION_CATEGORIES = Object.freeze(["attention", "escalation", "digest", "standard", "decision", "system"]);
export const COLLAB_NOTIFICATION_STATUSES = Object.freeze(["scheduled", "pending_adapter", "delivered", "acked", "dismissed"]);
export const COLLAB_NOTIFICATION_FEEDBACK_VERDICTS = Object.freeze(["useful", "noisy", "muted"]);
export const COLLAB_NOTIFICATION_PRIORITIES = Object.freeze(["low", "normal", "high", "urgent"]);

export class CollabNotificationError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "CollabNotificationError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const COLLAB_NOTIFICATION_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${COLLAB_NOTIFICATION_TABLE} (
    notification_id       TEXT PRIMARY KEY,
    schema                TEXT NOT NULL,
    tenant_id             TEXT NOT NULL,
    recipient             TEXT NOT NULL,
    category              TEXT NOT NULL DEFAULT 'attention',
    source_type           TEXT NOT NULL,
    source_id             TEXT NOT NULL,
    narrative_id          TEXT,
    attention_id          TEXT,
    title                 TEXT NOT NULL,
    body                  TEXT NOT NULL DEFAULT '',
    link_url              TEXT,
    priority              TEXT NOT NULL DEFAULT 'normal',
    profile_id            TEXT,
    profile_version       TEXT,
    metadata              JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at            BIGINT NOT NULL,
    updated_at            BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_notifications_tenant
     ON ${COLLAB_NOTIFICATION_TABLE} (tenant_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_notifications_recipient
     ON ${COLLAB_NOTIFICATION_TABLE} (tenant_id, recipient, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_notifications_narrative
     ON ${COLLAB_NOTIFICATION_TABLE} (narrative_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_NOTIFICATION_RECEIPT_TABLE} (
    receipt_id            TEXT PRIMARY KEY,
    schema                TEXT NOT NULL,
    notification_id       TEXT NOT NULL,
    tenant_id             TEXT NOT NULL,
    recipient             TEXT NOT NULL,
    channel               TEXT NOT NULL,
    status                TEXT NOT NULL DEFAULT 'scheduled',
    scheduled_at          BIGINT,
    delivered_at          BIGINT,
    acked_at              BIGINT,
    ack_actor             TEXT,
    ack_source            TEXT,
    feedback              TEXT,
    feedback_at           BIGINT,
    feedback_reason       TEXT,
    noise_flag            BOOLEAN NOT NULL DEFAULT FALSE,
    noise_reason          TEXT,
    metadata              JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at            BIGINT NOT NULL,
    updated_at            BIGINT NOT NULL,
    UNIQUE (notification_id, channel)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_notification_receipts_tenant
     ON ${COLLAB_NOTIFICATION_RECEIPT_TABLE} (tenant_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_notification_receipts_recipient
     ON ${COLLAB_NOTIFICATION_RECEIPT_TABLE} (tenant_id, recipient, status)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_notification_receipts_notification
     ON ${COLLAB_NOTIFICATION_RECEIPT_TABLE} (notification_id)`,
]);

function nonEmpty(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function hash24(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex").slice(0, 24);
}

export function notificationIdFor({ tenantId = "default", recipient = "owner@local", sourceType = "", sourceId = "" } = {}) {
  const tenant = nonEmpty(tenantId) || "default";
  const who = nonEmpty(recipient) || "owner@local";
  const st = nonEmpty(sourceType);
  const sid = nonEmpty(sourceId);
  if (!st || !sid) return null;
  return `ntf:${hash24(`${tenant}|${who}|${st}|${sid}`)}`;
}

export function receiptIdFor(notificationId, channel) {
  return `rcp:${hash24(`${nonEmpty(notificationId)}|${nonEmpty(channel)}`)}`;
}

function validChannel(channel) {
  const c = nonEmpty(channel);
  return NOTIFICATION_CHANNELS.includes(c) ? c : null;
}

function validPriority(priority) {
  const p = nonEmpty(priority).toLowerCase();
  return COLLAB_NOTIFICATION_PRIORITIES.includes(p) ? p : "normal";
}

function validCategory(category) {
  const c = nonEmpty(category).toLowerCase();
  return COLLAB_NOTIFICATION_CATEGORIES.includes(c) ? c : "attention";
}

export function buildNotificationIntent(input = {}) {
  const tenantId = nonEmpty(input.tenantId) || "default";
  const recipient = nonEmpty(input.recipient) || "owner@local";
  const category = validCategory(input.category);
  const sourceType = nonEmpty(input.sourceType);
  const sourceId = nonEmpty(input.sourceId);
  const title = nonEmpty(input.title);
  if (!sourceType || !sourceId) {
    throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "通知需要 sourceType 与 sourceId");
  }
  if (!title) throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "通知 title 必填");
  const notificationId = nonEmpty(input.notificationId) || notificationIdFor({ tenantId, recipient, sourceType, sourceId });
  if (!notificationId) throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "无法生成 notificationId");
  const nowMs = finiteNumber(input.now) ?? Date.now();
  const profileId = nonEmpty(input.profileId) || null;
  const profileVersion = nonEmpty(input.profileVersion) || null;
  const priority = validPriority(input.priority);
  return {
    schema: COLLAB_NOTIFICATION_SCHEMA,
    notificationId,
    tenantId,
    recipient,
    category,
    sourceType,
    sourceId,
    narrativeId: nonEmpty(input.narrativeId) || null,
    attentionId: nonEmpty(input.attentionId) || null,
    title: title.slice(0, 300),
    body: String(input.body ?? "").slice(0, 4000),
    linkUrl: nonEmpty(input.linkUrl) || null,
    priority,
    profileId,
    profileVersion,
    metadata: input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata) ? input.metadata : {},
    createdAt: nowMs,
    updatedAt: nowMs,
  };
}

/**
 * Resolve the delivery plan for one notification under the effective profile.
 * `immediate` forces delivery now; if the profile says quiet hours or a
 * non-instant cadence, that override is flagged as noise instead of silently
 * pretending the profile was respected.
 */
export function buildNotificationPlan({ profile = null, priority = "normal", immediate = false, now = Date.now() } = {}) {
  const p = profile ?? systemDefaultResolvedProfile();
  const plan = planProfileNotifications({ profile: p, now });
  const urgent = validPriority(priority) === "urgent";
  const cadence = plan.cadence;
  const interval = NOTIFICATION_CADENCE_MS[cadence] ?? 0;
  const inQuiet = Boolean(plan.quietHours?.inQuietHours);
  const nextAllowedAt = finiteNumber(plan.quietHours?.nextAllowedAt) ?? Number(now);
  const quietBypass = urgent && inQuiet;
  const cadenceBypass = urgent && cadence !== "instant";
  let scheduledAt = Number(now);
  let scheduledReason = "immediate";
  let overrideNoise = false;

  if (immediate) {
    scheduledAt = Number(now);
    scheduledReason = urgent ? "urgent_override" : "forced_immediate";
    overrideNoise = !urgent && (inQuiet || cadence !== "instant");
  } else if (urgent) {
    scheduledAt = Number(now);
    scheduledReason = quietBypass || cadenceBypass ? "urgent_override" : "immediate";
  } else if (inQuiet) {
    scheduledAt = nextAllowedAt;
    scheduledReason = "quiet_hours";
  } else if (cadence !== "instant" && interval > 0) {
    scheduledAt = Math.ceil(Number(now) / interval) * interval;
    scheduledReason = scheduledAt > Number(now) ? "cadence_window" : "immediate";
  }

  const deliverNow = scheduledAt <= Number(now);
  return {
    schema: COLLAB_NOTIFICATION_PLAN_SCHEMA,
    profileId: p.profileId ?? null,
    profileVersion: p.profileVersion ?? null,
    profileFallback: Boolean(p.profileFallback ?? true),
    tenantId: p.tenantId ?? "default",
    priority: validPriority(priority),
    channels: Array.isArray(plan.channels) ? plan.channels.filter((c) => validChannel(c)) : [],
    cadence,
    cadenceIntervalMs: interval,
    digestPeriod: plan.digestPeriod,
    quietHours: {
      start: plan.quietHours?.start ?? "00:00",
      end: plan.quietHours?.end ?? "00:00",
      timezone: plan.quietHours?.timezone ?? "Asia/Shanghai",
      enabled: Boolean(plan.quietHours?.enabled),
      inQuietHours: inQuiet,
      nextAllowedAt,
    },
    scheduledAt,
    deliverNow,
    scheduledReason,
    overrideNoise,
    overrideNoiseReason: overrideNoise ? (inQuiet ? "quiet_hours_override" : "cadence_override") : null,
  };
}

export function buildReceiptsForPlan({ intent, plan, now = Date.now() } = {}) {
  if (!intent?.notificationId) throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "buildReceiptsForPlan 需要 intent");
  const ts = finiteNumber(now) ?? Date.now();
  const channels = plan?.channels?.length ? plan.channels : [];
  return channels.map((channel) => {
    const ch = validChannel(channel);
    const inApp = ch === "in_app";
    const status = inApp ? (plan.deliverNow ? "delivered" : "scheduled") : "pending_adapter";
    return {
      schema: COLLAB_NOTIFICATION_RECEIPT_SCHEMA,
      receiptId: receiptIdFor(intent.notificationId, ch),
      notificationId: intent.notificationId,
      tenantId: intent.tenantId,
      recipient: intent.recipient,
      channel: ch,
      status,
      scheduledAt: plan.scheduledAt ?? ts,
      deliveredAt: status === "delivered" ? ts : null,
      ackedAt: null,
      ackActor: null,
      ackSource: null,
      feedback: null,
      feedbackAt: null,
      feedbackReason: null,
      noiseFlag: Boolean(plan.overrideNoise),
      noiseReason: plan.overrideNoise ? plan.overrideNoiseReason : null,
      metadata: {
        scheduledReason: plan.scheduledReason,
        ...(ch !== "in_app" ? { adapter: "not_wired" } : {}),
      },
      createdAt: ts,
      updatedAt: ts,
    };
  });
}

export function decodeNotification(row) {
  return {
    schema: row.schema,
    notificationId: row.notification_id,
    tenantId: row.tenant_id,
    recipient: row.recipient,
    category: row.category,
    sourceType: row.source_type,
    sourceId: row.source_id,
    narrativeId: row.narrative_id ?? null,
    attentionId: row.attention_id ?? null,
    title: row.title,
    body: row.body ?? "",
    linkUrl: row.link_url ?? null,
    priority: row.priority ?? "normal",
    profileId: row.profile_id ?? null,
    profileVersion: row.profile_version ?? null,
    metadata: parseJson(row.metadata, {}),
    createdAt: finiteNumber(row.created_at),
    updatedAt: finiteNumber(row.updated_at),
  };
}

export function decodeNotificationReceipt(row) {
  return {
    schema: row.schema,
    receiptId: row.receipt_id,
    notificationId: row.notification_id,
    tenantId: row.tenant_id,
    recipient: row.recipient,
    channel: row.channel,
    status: row.status,
    scheduledAt: finiteNumber(row.scheduled_at),
    deliveredAt: finiteNumber(row.delivered_at),
    ackedAt: finiteNumber(row.acked_at),
    ackActor: row.ack_actor ?? null,
    ackSource: row.ack_source ?? null,
    feedback: row.feedback ?? null,
    feedbackAt: finiteNumber(row.feedback_at),
    feedbackReason: row.feedback_reason ?? null,
    noiseFlag: Boolean(row.noise_flag),
    noiseReason: row.noise_reason ?? null,
    metadata: parseJson(row.metadata, {}),
    createdAt: finiteNumber(row.created_at),
    updatedAt: finiteNumber(row.updated_at),
  };
}

export function isReceiptDelivered(receipt) {
  return Boolean(receipt) && receipt.deliveredAt !== null && receipt.deliveredAt !== undefined && ["delivered", "acked"].includes(receipt.status);
}

export function isReceiptAcked(receipt) {
  return Boolean(receipt) && receipt.ackedAt !== null && receipt.ackedAt !== undefined;
}

export function isReceiptNoisy(receipt) {
  if (!receipt) return false;
  return Boolean(receipt.noiseFlag) || ["noisy", "muted"].includes(receipt.feedback);
}

export function notificationRollupStatus(receipts = []) {
  const list = Array.isArray(receipts) ? receipts : [];
  if (!list.length) return "no_channels";
  if (list.some((r) => r.status === "delivered" && !isReceiptAcked(r))) return "delivered";
  if (list.some((r) => r.status === "scheduled")) return "scheduled";
  if (list.some((r) => r.status === "acked" || isReceiptAcked(r))) return "acked";
  if (list.every((r) => r.status === "pending_adapter")) return "pending_adapter";
  return list[0].status ?? "unknown";
}

export function summarizeNotification(notification, receipts = []) {
  const list = Array.isArray(receipts) ? receipts : [];
  const delivered = list.filter(isReceiptDelivered);
  const acked = delivered.filter(isReceiptAcked);
  const noisy = delivered.filter(isReceiptNoisy);
  return {
    ...notification,
    receipts: list,
    status: notificationRollupStatus(list),
    unread: delivered.some((r) => !isReceiptAcked(r)),
    summary: {
      channels: list.map((r) => r.channel),
      delivered: delivered.length,
      acked: acked.length,
      noisy: noisy.length,
      scheduled: list.filter((r) => r.status === "scheduled").length,
      pendingAdapter: list.filter((r) => r.status === "pending_adapter").length,
    },
  };
}

/** Apply an ack to a delivered receipt; repeated acks are idempotent. */
export function applyReceiptAck(receipt, { actor = null, source = "ack", now = Date.now() } = {}) {
  if (!receipt) throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_FOUND", "回执不存在");
  if (isReceiptAcked(receipt)) return { changed: false, receipt };
  if (!isReceiptDelivered(receipt)) {
    throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_DELIVERED", "通知尚未送达，不能确认", { receiptId: receipt.receiptId, status: receipt.status });
  }
  const ts = finiteNumber(now) ?? Date.now();
  return {
    changed: true,
    receipt: {
      ...receipt,
      status: "acked",
      ackedAt: receipt.ackedAt ?? ts,
      ackActor: receipt.ackActor ?? (nonEmpty(actor) || null),
      ackSource: receipt.ackSource ?? (nonEmpty(source) || "ack"),
      updatedAt: ts,
    },
  };
}

/** Apply explicit feedback (`useful` / `noisy` / `muted`) to a delivered receipt. */
export function applyReceiptFeedback(receipt, { verdict = null, reason = null, actor = null, now = Date.now() } = {}) {
  if (!receipt) throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_FOUND", "回执不存在");
  const v = nonEmpty(verdict).toLowerCase();
  if (!COLLAB_NOTIFICATION_FEEDBACK_VERDICTS.includes(v)) {
    throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", `feedback verdict 必须是 ${COLLAB_NOTIFICATION_FEEDBACK_VERDICTS.join("|")}`);
  }
  if (!isReceiptDelivered(receipt)) {
    throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_DELIVERED", "通知尚未送达，不能反馈", { receiptId: receipt.receiptId, status: receipt.status });
  }
  const ts = finiteNumber(now) ?? Date.now();
  if (receipt.feedback === v && (receipt.feedbackReason ?? null) === (nonEmpty(reason) || null)) {
    return { changed: false, receipt };
  }
  return {
    changed: true,
    receipt: {
      ...receipt,
      feedback: v,
      feedbackAt: ts,
      feedbackReason: nonEmpty(reason) || null,
      metadata: { ...(receipt.metadata ?? {}), feedbackActor: nonEmpty(actor) || null },
      updatedAt: ts,
    },
  };
}

export function buildAttentionNotificationInput({ item = null, tenantId = "default", recipient = null } = {}) {
  if (!item?.itemId) throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "attention 通知需要 itemId");
  const owner = nonEmpty(item.owner);
  const assignee = nonEmpty(item.assignee);
  const explicitRecipient = nonEmpty(recipient);
  const resolvedRecipient =
    explicitRecipient ||
    assignee ||
    (owner && !owner.startsWith("agent:") ? owner : "") ||
    "owner@local";
  const escalated = (finiteNumber(item.escalationLevel) ?? 0) > 0;
  const lines = [nonEmpty(item.summary)];
  if (nonEmpty(item.kind)) lines.push(`来源：${item.kind}`);
  if (finiteNumber(item.deadlineAt)) lines.push(`截止：${new Date(Number(item.deadlineAt)).toISOString()}`);
  if (escalated) lines.push(`已升级 level ${item.escalationLevel}`);
  return {
    tenantId: nonEmpty(tenantId) || "default",
    recipient: resolvedRecipient,
    category: escalated ? "escalation" : "attention",
    sourceType: "attention",
    sourceId: item.itemId,
    narrativeId: item.narrativeId ?? null,
    attentionId: item.itemId,
    title: nonEmpty(item.title) || item.itemId,
    body: lines.filter(Boolean).join("\n"),
    linkUrl: `/work-narratives?view=attention&item=${encodeURIComponent(item.itemId)}`,
    priority: validPriority(item.priority),
  };
}

export function buildDigestNotificationInput({ digest = null, tenantId = "default", recipient = "owner@local" } = {}) {
  if (!digest?.digestId) throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "digest 通知需要 digestId");
  const firstLine = nonEmpty(digest.text).split("\n").slice(0, 6).join("\n");
  return {
    tenantId: nonEmpty(tenantId) || nonEmpty(digest.tenantId) || "default",
    recipient: nonEmpty(recipient) || "owner@local",
    category: "digest",
    sourceType: "digest",
    sourceId: digest.digestId,
    narrativeId: null,
    attentionId: null,
    title: nonEmpty(digest.title) || `工作摘要 ${digest.profileId ?? ""}`.trim(),
    body: firstLine || nonEmpty(digest.text),
    linkUrl: `/api/collab/profiles/digest?profileId=${encodeURIComponent(digest.profileId ?? "")}`,
    priority: "normal",
    metadata: {
      period: digest.period ?? null,
      profileId: digest.profileId ?? null,
      profileVersion: digest.profileVersion ?? null,
      citations: Array.isArray(digest.citations) ? digest.citations : [],
    },
  };
}

export function resolveNotificationRecipient({ item = null, recipient = null } = {}) {
  return buildAttentionNotificationInput({ item: item ?? { itemId: "placeholder" }, recipient }).recipient;
}

export { NOTIFICATION_CHANNELS };