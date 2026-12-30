// ── Notification center HTTP faces (collab-notification/1) ──────────────────
//
// GET  /api/collab/notifications?tenantId=&recipient=&status=&category=&channel=&unread=1&limit=
// GET  /api/collab/notifications/:id
// POST /api/collab/notifications/emit
// POST /api/collab/notifications/deliver-due
// POST /api/collab/notifications/:id/ack
// POST /api/collab/notifications/:id/feedback
//
// Same auth posture as /api/work-narratives and /api/collab/attention:
// anonymous 401, missing PG target 503 (never fake zeroed data).
// Recipient defaults to the authenticated user (email/id), tenant to the
// user's tenant or `default`.

import { createCollabNotificationsStore, emitNotification } from "../lib/collab-notifications-store.js";
import { createCollabProfilesStore } from "../lib/collab-profiles-store.js";
import {
  COLLAB_NOTIFICATION_API_SCHEMA,
  COLLAB_NOTIFICATION_CATEGORIES,
  COLLAB_NOTIFICATION_FEEDBACK_VERDICTS,
  COLLAB_NOTIFICATION_STATUSES,
  NOTIFICATION_CHANNELS,
  CollabNotificationError,
} from "../lib/collab-notifications.js";

export { COLLAB_NOTIFICATION_API_SCHEMA };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  const code = err?.code ?? "";
  if (code === "COLLAB_NOTIFICATION_NOT_FOUND") return 404;
  if (code === "COLLAB_NOTIFICATION_PG_REQUIRED" || code === "COLLAB_PROFILE_PG_REQUIRED") return 503;
  if (code === "COLLAB_NOTIFICATION_CROSS_TENANT" || code === "COLLAB_NOTIFICATION_RECIPIENT_MISMATCH") return 403;
  if (code === "COLLAB_NOTIFICATION_INVALID" || code === "COLLAB_PROFILE_INVALID") return 400;
  if (code === "COLLAB_NOTIFICATION_NOT_DELIVERED") return 409;
  return 500;
}

function sendError(res, err) {
  res.status(errorStatus(err)).json({
    ok: false,
    schema: COLLAB_NOTIFICATION_API_SCHEMA,
    error: err?.code ?? "COLLAB_NOTIFICATION_FAILED",
    message: err?.message ?? String(err),
    ...(err?.details ? { details: err.details } : {}),
  });
}

function userRecipient(user) {
  if (!user) return "owner@local";
  if (user.email) return String(user.email);
  if (user.id !== undefined && user.id !== null && String(user.id).trim()) return String(user.id).trim();
  if (user.name) return String(user.name);
  return "owner@local";
}

function tenantOf(req, user, source = {}) {
  const raw =
    source.tenantId ??
    source.tenant_id ??
    req.query?.tenantId ??
    req.query?.tenant_id ??
    user?.tenantId ??
    user?.tenant ??
    process.env?.FACET_COLLAB_TENANT_ID;
  return String(raw ?? "").trim() || "default";
}

export function registerCollabNotificationsRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    now = () => Date.now(),
    createStore = () => createCollabNotificationsStore({ env }),
    createProfilesStore = () => createCollabProfilesStore({ env }),
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerCollabNotificationsRoutes requires resolveUser(req)");
  }

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/collab/notifications",
    "/api/collab/notifications/emit",
    "/api/collab/notifications/deliver-due",
    "/api/collab/notifications/:id",
    "/api/collab/notifications/:id/ack",
    "/api/collab/notifications/:id/feedback",
  ]) {
    app.options(route, optionsHandler);
  }

  const setHeaders = (res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
  };

  const requireUser = (req, res) => {
    setHeaders(res);
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return user;
  };

  async function withStore(fn) {
    let store = null;
    try {
      store = createStore();
      return await fn(store);
    } finally {
      try {
        await store?.close?.();
      } catch { /* best-effort close */ }
    }
  }

  app.get("/api/collab/notifications", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const tenantId = tenantOf(req, user);
      const all = ["1", "true", "yes"].includes(String(req.query?.all ?? "").toLowerCase());
      const recipient = all ? null : String(req.query?.recipient ?? "").trim() || userRecipient(user);
      const status = typeof req.query?.status === "string" && req.query.status.trim() && req.query.status !== "all" ? req.query.status.trim() : null;
      const category = typeof req.query?.category === "string" && req.query.category.trim() && req.query.category !== "all" ? req.query.category.trim() : null;
      const channel = typeof req.query?.channel === "string" && req.query.channel.trim() && req.query.channel !== "all" ? req.query.channel.trim() : null;
      const narrativeId = typeof req.query?.narrativeId === "string" && req.query.narrativeId.trim() ? req.query.narrativeId.trim() : null;
      const unreadOnly = ["1", "true", "yes"].includes(String(req.query?.unread ?? "").toLowerCase());
      const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 100));
      const ts = now();
      const payload = await withStore((store) =>
        store.listNotifications({ tenantId, recipient, status, category, channel, narrativeId, unreadOnly, limit, now: ts }),
      );
      res.json({
        ok: true,
        schema: COLLAB_NOTIFICATION_API_SCHEMA,
        now: ts,
        tenantId,
        recipient,
        channels: NOTIFICATION_CHANNELS,
        categories: COLLAB_NOTIFICATION_CATEGORIES,
        statuses: COLLAB_NOTIFICATION_STATUSES,
        ...payload,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/notifications/emit", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const tenantId = tenantOf(req, user, body);
      const recipient = String(body.recipient ?? "").trim() || userRecipient(user);
      const ts = Number.isFinite(Number(body.now)) ? Number(body.now) : now();
      let profilesStore = null;
      let profile = null;
      try {
        profilesStore = createProfilesStore();
        profile = await profilesStore.resolveProfile({
          profileId: body.profileId ?? body.profile_id ?? null,
          profileVersion: body.profileVersion ?? body.profile_version ?? null,
          tenantId,
          role: body.role ?? null,
          generation: body.generation ?? null,
        });
      } finally {
        try { await profilesStore?.close?.(); } catch { /* best-effort close */ }
      }
      const result = await withStore((store) =>
        emitNotification({
          store,
          profile,
          now: ts,
          immediate: Boolean(body.immediate),
          input: {
            tenantId,
            recipient,
            category: body.category,
            sourceType: body.sourceType ?? body.source_type,
            sourceId: body.sourceId ?? body.source_id,
            narrativeId: body.narrativeId ?? body.narrative_id ?? null,
            attentionId: body.attentionId ?? body.attention_id ?? null,
            title: body.title,
            body: body.body ?? body.message ?? "",
            linkUrl: body.linkUrl ?? body.link_url ?? null,
            priority: body.priority,
            metadata: body.metadata,
          },
        }).then(async (emitted) => ({
          emitted,
          notification: await store.getNotification(emitted.notificationId),
        })),
      );
      res.status(201).json({
        ok: true,
        schema: COLLAB_NOTIFICATION_API_SCHEMA,
        now: ts,
        tenantId,
        recipient,
        ...result,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/notifications/deliver-due", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const tenantId = tenantOf(req, user, body);
      const ts = now();
      const result = await withStore((store) => store.deliverDue({ now: ts, tenantId }));
      res.json({ ok: true, schema: COLLAB_NOTIFICATION_API_SCHEMA, now: ts, tenantId, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/notifications/:id", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const tenantId = tenantOf(req, user);
      const recipient = String(req.query?.recipient ?? "").trim() || userRecipient(user);
      const notification = await withStore((store) => store.getNotification(req.params?.id));
      if (!notification || notification.tenantId !== tenantId || notification.recipient !== recipient) {
        throw new CollabNotificationError("COLLAB_NOTIFICATION_NOT_FOUND", "通知不存在");
      }
      res.json({ ok: true, schema: COLLAB_NOTIFICATION_API_SCHEMA, now: now(), tenantId, recipient, notification });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/notifications/:id/ack", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const tenantId = tenantOf(req, user, body);
      const recipient = String(body.recipient ?? req.query?.recipient ?? "").trim() || userRecipient(user);
      const ts = Number.isFinite(Number(body.now)) ? Number(body.now) : now();
      const result = await withStore((store) =>
        store.ackNotification({
          notificationId: req.params?.id,
          tenantId,
          recipient,
          channel: body.channel ?? req.query?.channel ?? null,
          actor: user.email ?? user.id ?? userRecipient(user),
          source: body.source ?? "http_ack",
          now: ts,
        }),
      );
      res.json({ ok: true, schema: COLLAB_NOTIFICATION_API_SCHEMA, now: ts, tenantId, recipient, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/notifications/:id/feedback", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const tenantId = tenantOf(req, user, body);
      const recipient = String(body.recipient ?? req.query?.recipient ?? "").trim() || userRecipient(user);
      const ts = Number.isFinite(Number(body.now)) ? Number(body.now) : now();
      const result = await withStore((store) =>
        store.recordFeedback({
          notificationId: req.params?.id,
          tenantId,
          recipient,
          channel: body.channel ?? req.query?.channel ?? "in_app",
          verdict: body.verdict ?? body.feedback,
          reason: body.reason ?? body.note ?? null,
          actor: user.email ?? user.id ?? userRecipient(user),
          now: ts,
        }),
      );
      res.json({
        ok: true,
        schema: COLLAB_NOTIFICATION_API_SCHEMA,
        now: ts,
        tenantId,
        recipient,
        verdicts: COLLAB_NOTIFICATION_FEEDBACK_VERDICTS,
        ...result,
      });
    } catch (err) {
      sendError(res, err);
    }
  });
}