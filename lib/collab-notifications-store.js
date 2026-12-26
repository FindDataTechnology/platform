// ── Notification center PostgreSQL store (collab-notification/1) ────────────
//
// Shared 5432 PostgreSQL (`facet` database by default, same as Work Narrative /
// Collab Metrics). Two tables:
//   · collab_notifications         — deterministic intents (one per source+recipient)
//   · collab_notification_receipts — one receipt per channel, carrying delivery,
//                                    ack, explicit feedback and noise flags.
//
// Only `in_app` is a wired delivery channel here. `zhiyu_topic` / `agent_message`
// receipts stay `pending_adapter` and never enter delivered denominators.

import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";
import {
  COLLAB_NOTIFICATION_DDL,
  COLLAB_NOTIFICATION_RECEIPT_SCHEMA,
  COLLAB_NOTIFICATION_RECEIPT_TABLE,
  COLLAB_NOTIFICATION_SCHEMA,
  COLLAB_NOTIFICATION_TABLE,
  CollabNotificationError,
  applyReceiptAck,
  applyReceiptFeedback,
  buildAttentionNotificationInput,
  buildNotificationIntent,
  buildNotificationPlan,
  buildReceiptsForPlan,
  decodeNotification,
  decodeNotificationReceipt,
  isReceiptDelivered,
  summarizeNotification,
} from "./collab-notifications.js";

function isDdlRace(err) {
  if (!err) return false;
  if (err.code === "42P07") return true;
  return err.code === "23505" && /pg_type|pg_class|already exists/i.test(String(err.message ?? ""));
}

function nonEmpty(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

export function resolveCollabNotificationsPgUrl({ url = null, env = process.env } = {}) {
  if (nonEmpty(url)) return url.trim();
  if (nonEmpty(env?.FACET_COLLAB_NOTIFICATIONS_DATABASE_URL)) return env.FACET_COLLAB_NOTIFICATIONS_DATABASE_URL.trim();
  if (nonEmpty(env?.FACET_COLLAB_NOTIFICATIONS_PG_URL)) return env.FACET_COLLAB_NOTIFICATIONS_PG_URL.trim();
  if (nonEmpty(env?.FACET_COLLAB_METRICS_DATABASE_URL)) return env.FACET_COLLAB_METRICS_DATABASE_URL.trim();
  if (nonEmpty(env?.FACET_COLLAB_METRICS_PG_URL)) return env.FACET_COLLAB_METRICS_PG_URL.trim();
  return resolveWorkNarrativePgUrl({ url: null, env });
}

const NOTIFICATION_COLUMNS = `notification_id, schema, tenant_id, recipient, category, source_type, source_id,
  narrative_id, attention_id, title, body, link_url, priority, profile_id, profile_version, metadata, created_at, updated_at`;

const RECEIPT_COLUMNS = `receipt_id, schema, notification_id, tenant_id, recipient, channel, status,
  scheduled_at, delivered_at, acked_at, ack_actor, ack_source, feedback, feedback_at, feedback_reason,
  noise_flag, noise_reason, metadata, created_at, updated_at`;

export function createCollabNotificationsStore({
  url = null,
  env = process.env,
  query = null,
  pool = null,
  connectionTimeoutMillis = 15_000,
} = {}) {
  let runQuery = query;
  let ownedPool = null;
  if (!runQuery) {
    const resolved = resolveCollabNotificationsPgUrl({ url, env });
    if (!resolved) {
      throw new CollabNotificationError("COLLAB_NOTIFICATION_PG_REQUIRED", "通知中心需要 PostgreSQL（共享 5432 实例）");
    }
    runQuery = async (sql, params) => {
      if (!pool) {
        if (!ownedPool) {
          const { default: pg } = await import("pg");
          ownedPool = new pg.Pool({
            connectionString: resolved,
            max: 4,
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis,
          });
          pool = ownedPool;
        }
        return pool.query(sql, params);
      }
      return pool.query(sql, params);
    };
  }

  let schemaReady = false;
  async function ensureSchema() {
    if (schemaReady) return;
    for (const ddl of COLLAB_NOTIFICATION_DDL) {
      try {
        await runQuery(ddl, []);
      } catch (err) {
        if (!isDdlRace(err)) throw err;
      }
    }
    schemaReady = true;
  }

  async function getNotification(notificationId) {
    const id = nonEmpty(notificationId);
    if (!id) return null;
    await ensureSchema();
    const nres = await runQuery(`SELECT ${NOTIFICATION_COLUMNS} FROM ${COLLAB_NOTIFICATION_TABLE} WHERE notification_id = $1`, [id]);
    const row = nres.rows?.[0];
    if (!row) return null;
    const rres = await runQuery(
      `SELECT ${RECEIPT_COLUMNS} FROM ${COLLAB_NOTIFICATION_RECEIPT_TABLE} WHERE notification_id = $1 ORDER BY channel ASC`,
      [id],
    );
    const receipts = (rres.rows ?? []).map(decodeNotificationReceipt);
    return summarizeNotification(decodeNotification(row), receipts);
  }

  async function upsertNotification({ intent = null, receipts = [] } = {}) {
    if (!intent?.notificationId) throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "upsertNotification 需要 intent");
    await ensureSchema();
    const nres = await runQuery(
      `INSERT INTO ${COLLAB_NOTIFICATION_TABLE}
         (notification_id, schema, tenant_id, recipient, category, source_type, source_id,
          narrative_id, attention_id, title, body, link_url, priority, profile_id, profile_version,
          metadata, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18)
       ON CONFLICT (notification_id) DO NOTHING
       RETURNING notification_id`,
      [
        intent.notificationId,
        intent.schema || COLLAB_NOTIFICATION_SCHEMA,
        intent.tenantId,
        intent.recipient,
        intent.category,
        intent.sourceType,
        intent.sourceId,
        intent.narrativeId,
        intent.attentionId,
        intent.title,
        intent.body,
        intent.linkUrl,
        intent.priority,
        intent.profileId,
        intent.profileVersion,
        JSON.stringify(intent.metadata ?? {}),
        intent.createdAt,
        intent.updatedAt,
      ],
    );
    const created = (nres.rows?.length ?? 0) > 0;
    const receiptsCreated = [];
    for (const receipt of receipts) {
      const rres = await runQuery(
        `INSERT INTO ${COLLAB_NOTIFICATION_RECEIPT_TABLE}
           (receipt_id, schema, notification_id, tenant_id, recipient, channel, status,
            scheduled_at, delivered_at, acked_at, ack_actor, ack_source, feedback, feedback_at,
            feedback_reason, noise_flag, noise_reason, metadata, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20)
         ON CONFLICT (notification_id, channel) DO NOTHING
         RETURNING receipt_id`,
        [
          receipt.receiptId,
          receipt.schema || COLLAB_NOTIFICATION_RECEIPT_SCHEMA,
          receipt.notificationId,
          receipt.tenantId,
          receipt.recipient,
          receipt.channel,
          receipt.status,
          receipt.scheduledAt,
          receipt.deliveredAt,
          receipt.ackedAt,
          receipt.ackActor,
          receipt.ackSource,
          receipt.feedback,
          receipt.feedbackAt,
          receipt.feedbackReason,
          Boolean(receipt.noiseFlag),
          receipt.noiseReason,
          JSON.stringify(receipt.metadata ?? {}),
          receipt.createdAt,
          receipt.updatedAt,
        ],
      );
      if ((rres.rows?.length ?? 0) > 0) receiptsCreated.push(receipt.channel);
    }
    return { created, notificationId: intent.notificationId, receiptsCreated };
  }

  async function deliverDue({ now = Date.now(), tenantId = null } = {}) {
    await ensureSchema();
    const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const res = tenantId
      ? await runQuery(
          `UPDATE ${COLLAB_NOTIFICATION_RECEIPT_TABLE}
              SET status='delivered', delivered_at=$2, updated_at=$2,
                  metadata = metadata || '{"scheduledReason":"due_delivery"}'::jsonb
            WHERE tenant_id=$1 AND channel='in_app' AND status='scheduled'
              AND scheduled_at IS NOT NULL AND scheduled_at <= $2
            RETURNING receipt_id`,
          [tenantId, ts],
        )
      : await runQuery(
          `UPDATE ${COLLAB_NOTIFICATION_RECEIPT_TABLE}
              SET status='delivered', delivered_at=$1, updated_at=$1,
                  metadata = metadata || '{"scheduledReason":"due_delivery"}'::jsonb
            WHERE channel='in_app' AND status='scheduled'
              AND scheduled_at IS NOT NULL AND scheduled_at <= $1
            RETURNING receipt_id`,
          [ts],
        );
    const receiptIds = (res.rows ?? []).map((r) => r.receipt_id);
    return { delivered: receiptIds.length, receiptIds };
  }

  async function listNotifications({
    tenantId = "default",
    recipient = null,
    status = null,
    category = null,
    channel = null,
    narrativeId = null,
    unreadOnly = false,
    limit = 100,
    now = Date.now(),
    deliver = true,
  } = {}) {
    await ensureSchema();
    const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const tenant = nonEmpty(tenantId) || "default";
    if (deliver) await deliverDue({ now: ts, tenantId: tenant });
    const where = ["tenant_id = $1"];
    const params = [tenant];
    const add = (sql, value) => {
      params.push(value);
      where.push(sql.replace("?", `$${params.length}`));
    };
    if (nonEmpty(recipient)) add("recipient = ?", nonEmpty(recipient));
    if (nonEmpty(category)) add("category = ?", nonEmpty(category));
    if (nonEmpty(narrativeId)) add("narrative_id = ?", nonEmpty(narrativeId));
    const cap = Math.min(1000, Math.max(1, Number(limit) || 100));
    const nres = await runQuery(
      `SELECT ${NOTIFICATION_COLUMNS} FROM ${COLLAB_NOTIFICATION_TABLE}
        WHERE ${where.join(" AND ")}
        ORDER BY created_at DESC
        LIMIT 1000`,
      params,
    );
    const notifications = (nres.rows ?? []).map(decodeNotification);
    if (!notifications.length) {
      return {
        notifications: [],
        counts: { total: 0, delivered: 0, unread: 0, acked: 0, scheduled: 0, pendingAdapter: 0, channels: {} },
      };
    }
    const ids = notifications.map((n) => n.notificationId);
    const rres = await runQuery(
      `SELECT ${RECEIPT_COLUMNS} FROM ${COLLAB_NOTIFICATION_RECEIPT_TABLE}
        WHERE notification_id = ANY($1::text[])
        ORDER BY channel ASC`,
      [ids],
    );
    const byNotification = new Map();
    for (const row of rres.rows ?? []) {
      const receipt = decodeNotificationReceipt(row);
      if (!byNotification.has(receipt.notificationId)) byNotification.set(receipt.notificationId, []);
      byNotification.get(receipt.notificationId).push(receipt);
    }
    let items = notifications.map((n) => summarizeNotification(n, byNotification.get(n.notificationId) ?? []));
    if (nonEmpty(status)) {
      items = items.filter((it) => it.status === nonEmpty(status) || it.receipts.some((r) => r.status === nonEmpty(status)));
    }
    if (nonEmpty(channel)) {
      items = items.filter((it) => it.receipts.some((r) => r.channel === nonEmpty(channel)));
    }
    if (unreadOnly) items = items.filter((it) => it.unread);
    const counts = {
      total: items.length,
      delivered: items.filter((it) => it.status === "delivered").length,
      unread: items.filter((it) => it.unread).length,
      acked: items.filter((it) => it.status === "acked").length,
      scheduled: items.filter((it) => it.receipts.some((r) => r.status === "scheduled")).length,
      pendingAdapter: items.filter((it) => it.receipts.some((r) => r.status === "pending_adapter")).length,
      channels: {},
    };
    for (const it of items) {
      for (const r of it.receipts) counts.channels[r.channel] = (counts.channels[r.channel] ?? 0) + 1;
    }
    return { notifications: items.slice(0, cap), counts };
  }

  function assertOwnership(notification, { tenantId = null, recipient = null } = {}) {
    if (!notification) throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_FOUND", "通知不存在");
    if (nonEmpty(tenantId) && notification.tenantId !== nonEmpty(tenantId)) {
      throw new CollabNotificationError("COLLAB_NOTIFICATION_CROSS_TENANT", "通知不属于该租户");
    }
    if (nonEmpty(recipient) && notification.recipient !== nonEmpty(recipient)) {
      throw new CollabNotificationError("COLLAB_NOTIFICATION_RECIPIENT_MISMATCH", "通知不属于该接收人");
    }
  }

  async function ackNotification({ notificationId, tenantId = null, recipient = null, channel = null, actor = null, source = "ack", now = Date.now() } = {}) {
    await ensureSchema();
    const current = await getNotification(notificationId);
    if (!current) throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_FOUND", "通知不存在");
    assertOwnership(current, { tenantId, recipient });
    const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const targetChannel = nonEmpty(channel);
    const candidates = current.receipts.filter((r) => !targetChannel || r.channel === targetChannel);
    if (targetChannel && !candidates.length) {
      throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_FOUND", `通知没有 ${targetChannel} 渠道回执`);
    }
    const delivered = candidates.filter(isReceiptDelivered);
    if (!delivered.length) {
      throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_DELIVERED", "通知尚未送达，不能确认", {
        notificationId,
        receipts: candidates.map((r) => ({ channel: r.channel, status: r.status })),
      });
    }
    let changedCount = 0;
    for (const receipt of delivered) {
      const next = applyReceiptAck(receipt, { actor, source, now: ts });
      if (!next.changed) continue;
      await runQuery(
        `UPDATE ${COLLAB_NOTIFICATION_RECEIPT_TABLE}
            SET status=$2, acked_at=$3, ack_actor=$4, ack_source=$5, updated_at=$6
          WHERE receipt_id=$1`,
        [receipt.receiptId, next.receipt.status, next.receipt.ackedAt, next.receipt.ackActor, next.receipt.ackSource, next.receipt.updatedAt],
      );
      changedCount += 1;
    }
    const updated = await getNotification(notificationId);
    return { notification: updated, changed: changedCount > 0, ackedCount: changedCount };
  }

  async function recordFeedback({ notificationId, tenantId = null, recipient = null, channel = "in_app", verdict = null, reason = null, actor = null, now = Date.now() } = {}) {
    await ensureSchema();
    const current = await getNotification(notificationId);
    if (!current) throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_FOUND", "通知不存在");
    assertOwnership(current, { tenantId, recipient });
    const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const targetChannel = nonEmpty(channel) || "in_app";
    const receipt = current.receipts.find((r) => r.channel === targetChannel && isReceiptDelivered(r));
    if (!receipt) {
      throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_DELIVERED", "目标渠道没有已送达回执，不能反馈", {
        notificationId,
        channel: targetChannel,
        receipts: current.receipts.map((r) => ({ channel: r.channel, status: r.status })),
      });
    }
    const next = applyReceiptFeedback(receipt, { verdict, reason, actor, now: ts });
    if (next.changed) {
      await runQuery(
        `UPDATE ${COLLAB_NOTIFICATION_RECEIPT_TABLE}
            SET feedback=$2, feedback_at=$3, feedback_reason=$4, metadata=$5::jsonb, updated_at=$6
          WHERE receipt_id=$1`,
        [receipt.receiptId, next.receipt.feedback, next.receipt.feedbackAt, next.receipt.feedbackReason, JSON.stringify(next.receipt.metadata ?? {}), next.receipt.updatedAt],
      );
    }
    const updated = await getNotification(notificationId);
    return { notification: updated, changed: next.changed };
  }

  async function ackNarrativeNotifications({ tenantId = "default", narrativeId = null, recipient = null, actor = null, source = "narrative_read", now = Date.now() } = {}) {
    const tenant = nonEmpty(tenantId) || "default";
    const nid = nonEmpty(narrativeId);
    const who = nonEmpty(recipient);
    if (!nid || !who) return { acked: 0, receiptIds: [] };
    await ensureSchema();
    const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const res = await runQuery(
      `UPDATE ${COLLAB_NOTIFICATION_RECEIPT_TABLE} r
          SET status='acked', acked_at=$4, ack_actor=$5, ack_source=$6, updated_at=$4
         FROM ${COLLAB_NOTIFICATION_TABLE} n
        WHERE r.notification_id = n.notification_id
          AND r.tenant_id=$1 AND n.narrative_id=$2 AND r.recipient=$3
          AND r.channel='in_app' AND r.status='delivered' AND r.acked_at IS NULL
        RETURNING r.receipt_id`,
      [tenant, nid, who, ts, nonEmpty(actor) || null, nonEmpty(source) || "narrative_read"],
    );
    const receiptIds = (res.rows ?? []).map((r) => r.receipt_id);
    return { acked: receiptIds.length, receiptIds };
  }

  async function close() {
    if (ownedPool) {
      try {
        await ownedPool.end();
      } finally {
        ownedPool = null;
      }
    }
  }

  return {
    ensureSchema,
    upsertNotification,
    deliverDue,
    getNotification,
    listNotifications,
    ackNotification,
    recordFeedback,
    ackNarrativeNotifications,
    close,
  };
}

/**
 * Build + persist one notification intent and its per-channel receipts.
 * Deterministic notificationId makes repeated calls idempotent.
 */
export async function emitNotification({ store, profile = null, input = {}, immediate = false, now = Date.now() } = {}) {
  if (!store) throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "emitNotification 需要 store");
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const intent = buildNotificationIntent({
    ...input,
    profileId: input.profileId ?? profile?.profileId ?? null,
    profileVersion: input.profileVersion ?? profile?.profileVersion ?? null,
    now: ts,
  });
  const plan = buildNotificationPlan({ profile, priority: intent.priority, immediate, now: ts });
  const receipts = buildReceiptsForPlan({ intent, plan, now: ts });
  const saved = await store.upsertNotification({ intent, receipts });
  return {
    notificationId: intent.notificationId,
    created: saved.created,
    receiptsCreated: saved.receiptsCreated,
    plan,
    receipts,
    intent,
  };
}

export async function emitNotificationSafe(opts = {}) {
  try {
    return { ok: true, ...(await emitNotification(opts)) };
  } catch (err) {
    return { ok: false, error: { code: err?.code ?? "COLLAB_NOTIFICATION_FAILED", message: String(err?.message ?? err) } };
  }
}

/**
 * Emit deterministic notifications for every pending attention item. Repeated
 * sync passes are idempotent because notificationId derives from source id.
 */
export async function emitPendingAttentionNotifications({
  attentionStore,
  notificationStore,
  profile = null,
  tenantId = null,
  recipient = null,
  now = Date.now(),
  limit = 500,
} = {}) {
  if (!attentionStore || !notificationStore) {
    throw new CollabNotificationError("COLLAB_NOTIFICATION_INVALID", "emitPendingAttentionNotifications 需要 attentionStore 与 notificationStore");
  }
  const items = await attentionStore.listItems({ status: "pending", limit });
  const tenant = nonEmpty(tenantId) || nonEmpty(profile?.tenantId) || "default";
  const results = [];
  const notificationIds = [];
  const errors = [];
  for (const item of items) {
    try {
      const input = buildAttentionNotificationInput({ item, tenantId: tenant, recipient });
      const emitted = await emitNotification({ store: notificationStore, profile, input, now });
      notificationIds.push(emitted.notificationId);
      results.push({
        notificationId: emitted.notificationId,
        attentionId: item.itemId,
        created: emitted.created,
        receiptsCreated: emitted.receiptsCreated,
      });
    } catch (err) {
      errors.push({ attentionId: item?.itemId ?? null, code: err?.code ?? "COLLAB_NOTIFICATION_FAILED", message: String(err?.message ?? err) });
    }
  }
  return {
    scanned: items.length,
    created: results.filter((r) => r.created).length,
    existing: results.filter((r) => !r.created).length,
    receiptsCreated: results.reduce((sum, r) => sum + (r.receiptsCreated?.length ?? 0), 0),
    notificationIds,
    results,
    errors,
  };
}