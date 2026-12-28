// ── Unified attention queue HTTP faces (collab-attention/1) ─────────────────
//
// GET  /api/collab/attention?status=&kind=&q=&actionable=&limit=
// GET  /api/collab/attention/metrics
// GET  /api/collab/attention/:id
// POST /api/collab/attention/sync
// POST /api/collab/attention/scan          (alias of sync)
// POST /api/collab/attention/manual
// POST /api/collab/attention/:id/approve
// POST /api/collab/attention/:id/reject
// POST /api/collab/attention/:id/assign
//
// Same auth posture as /api/work-narratives and /api/collab/standards:
// anonymous 401, missing PG target 503 (never zeroed fake data). Items whose
// actor lacks approval permission are still listed, with actionable=false and
// permission.reason so the UI can separate read-only rows from operable ones.

import { createCollabAttentionStore } from "../lib/collab-attention-store.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";
import { createCollabStandardsStore } from "../lib/collab-standards-store.js";
import { createCollabProfilesStore } from "../lib/collab-profiles-store.js";
import { createAgentMessageStore, openAgentMessageDb } from "../lib/agent-message-store.js";
import { createNarrativeTopicSink } from "../lib/work-narrative-topic.js";
import { listChanges } from "../lib/tide-change-store.js";
import {
  ATTENTION_KINDS,
  ATTENTION_KIND_LABELS,
  ATTENTION_STATUSES,
  COLLAB_ATTENTION_API_SCHEMA,
  CollabAttentionError,
  buildNarrativeUrl,
  buildTopicUrl,
  collaborationOwnersFromEnv,
  resolveAttentionPermission,
  resolveAttentionProfile,
  sortAttentionItems,
  attentionOverdue,
  attentionUrgencyScore,
} from "../lib/collab-attention.js";
import { collectAttentionSources } from "../lib/collab-attention-sources.js";
import { createAdmResourcePlanStore } from "../lib/adm-resource-plan.js";
import {
  createManualAttentionItem,
  decideAttentionItem,
  scanAttentionEscalations,
} from "../lib/collab-attention-actions.js";
import { buildAttentionNotificationInput } from "../lib/collab-notifications.js";
import {
  emitNotificationSafe,
  emitPendingAttentionNotifications,
} from "../lib/collab-notifications-store.js";

export { COLLAB_ATTENTION_API_SCHEMA };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  const code = err?.code ?? "";
  if (code === "COLLAB_ATTENTION_NOT_FOUND") return 404;
  if (
    code === "COLLAB_ATTENTION_PG_REQUIRED" ||
    code === "COLLAB_ATTENTION_SOURCE_UNAVAILABLE" ||
    code === "GOAL_LOOP_PG_REQUIRED" ||
    code === "COLLAB_STANDARD_PG_REQUIRED" ||
    code === "COLLAB_PROFILE_PG_REQUIRED" ||
    code === "WORK_NARRATIVE_PG_REQUIRED"
  ) return 503;
  if (code === "COLLAB_ATTENTION_FORBIDDEN" || code === "COLLAB_STANDARD_APPROVAL_FORBIDDEN" || code === "COLLAB_STANDARD_APPROVAL_DENIED" || code === "COLLAB_PROFILE_CROSS_TENANT" || code === "COLLAB_PROFILE_FORBIDDEN") return 403;
  if (
    code === "COLLAB_ATTENTION_INVALID" ||
    code === "COLLAB_ATTENTION_ACTOR_REQUIRED" ||
    code === "COLLAB_STANDARD_INVALID" ||
    code === "COLLAB_STANDARD_APPROVER_REQUIRED"
  ) return 400;
  if (
    code === "COLLAB_ATTENTION_ALREADY_DECIDED" ||
    code === "GOAL_NOT_PAUSED" ||
    code === "COLLAB_STANDARD_REVISION_STATE" ||
    code === "COLLAB_STANDARD_VERSION_CONFLICT" ||
    code === "COLLAB_STANDARD_REVISION_CONFLICT" ||
    code === "COLLAB_STANDARD_DUPLICATE"
  ) return 409;
  return 500;
}

function sendError(res, err) {
  res.status(errorStatus(err)).json({
    ok: false,
    schema: COLLAB_ATTENTION_API_SCHEMA,
    error: err?.code ?? "COLLAB_ATTENTION_FAILED",
    message: err?.message ?? String(err),
    ...(err?.details ? { details: err.details } : {}),
  });
}

function actorFromUser(user) {
  if (!user) return null;
  if (user.email) return { id: user.email, email: user.email, name: user.name ?? user.email, ...(user.groups ? { groups: user.groups } : {}) };
  if (user.id) return { id: String(user.id), name: user.name ?? String(user.id) };
  if (user.name) return { id: String(user.name), name: String(user.name) };
  return null;
}

function topicBaseUrl(req, env = process.env) {
  const explicit = String(env.FACET_ZHIYU_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const host = String(req?.hostname ?? req?.headers?.host ?? "").split(":")[0].toLowerCase();
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") return "http://127.0.0.1:3273";
  return "";
}

function isoOf(ms) {
  const n = Number(ms);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}

function defaultAgentMessageStore(env) {
  const { db } = openAgentMessageDb({ env });
  return createAgentMessageStore(db);
}

export function registerCollabAttentionRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    now = () => Date.now(),
    createStore = () => createCollabAttentionStore({ env }),
    createNarrativeStore = () => createWorkNarrativeStore({ env }),
    createGoalStore = () => createGoalLoopStore({ env }),
    createStandardsStore = () => createCollabStandardsStore({ env }),
    createProfilesStore = () => createCollabProfilesStore({ env }),
    createAgentMessageStoreFn = () => defaultAgentMessageStore(env),
    createNotificationsStore = null,
    emitNotifications = true,
    createTopicSink = null,
    loadChanges = () => listChanges({ phases: ["landing"] }),
    createAdmPlanStore = () => createAdmResourcePlanStore({ env }),
    collectSources = collectAttentionSources,
    decide = decideAttentionItem,
    createManual = createManualAttentionItem,
    scanEscalations = scanAttentionEscalations,
    policies = [],
    collaborationOwners = null,
    allowProfileOverride = env?.FACET_ATTENTION_ALLOW_PROFILE_OVERRIDE === "1",
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerCollabAttentionRoutes requires resolveUser(req)");
  }
  const owners = Array.isArray(collaborationOwners) ? collaborationOwners : collaborationOwnersFromEnv(env);

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/collab/attention",
    "/api/collab/attention/sync",
    "/api/collab/attention/scan",
    "/api/collab/attention/metrics",
    "/api/collab/attention/manual",
    "/api/collab/attention/:id",
    "/api/collab/attention/:id/approve",
    "/api/collab/attention/:id/reject",
    "/api/collab/attention/:id/assign",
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

  function makeTopicSink() {
    try {
      if (typeof createTopicSink === "function") return createTopicSink();
      return createNarrativeTopicSink({ env, now });
    } catch {
      return null;
    }
  }

  async function closeSink(sink) {
    try {
      await sink?.close?.();
    } catch { /* best-effort */ }
  }

  async function withCoreStores(fn, { withSources = false } = {}) {
    let store = null;
    let narrativeStore = null;
    let goalStore = null;
    let standardsStore = null;
    let agentMessageStore = null;
    const creationErrors = [];
    try {
      store = createStore();
      narrativeStore = createNarrativeStore();
      if (withSources) {
        try { goalStore = createGoalStore(); } catch (err) { creationErrors.push({ source: "goal", error: String(err?.message ?? err).slice(0, 300) }); }
        try { standardsStore = createStandardsStore(); } catch (err) { creationErrors.push({ source: "standard", error: String(err?.message ?? err).slice(0, 300) }); }
        try { agentMessageStore = createAgentMessageStoreFn(); } catch (err) { creationErrors.push({ source: "fleet", error: String(err?.message ?? err).slice(0, 300) }); }
      }
      return await fn({ store, narrativeStore, goalStore, standardsStore, agentMessageStore, creationErrors });
    } finally {
      try { await store?.close?.(); } catch { /* best-effort */ }
      try { await narrativeStore?.close?.(); } catch { /* best-effort */ }
      try { await goalStore?.close?.(); } catch { /* best-effort */ }
      try { await standardsStore?.close?.(); } catch { /* best-effort */ }
    }
  }

  function itemView(item, { actor, narrative = null, ts, req }) {
    const permission = resolveAttentionPermission({ item, actor, policies, collaborationOwners: owners });
    const { overdue, overdueMs } = attentionOverdue(item, ts);
    const waitedMs = Math.max(0, ts - Number(item.createdAt ?? ts));
    const narrativeId = item.narrativeId ?? null;
    const roomId = narrative?.topicRoomId ?? narrative?.topic_room_id ?? null;
    const narrativeUrl = buildNarrativeUrl(narrativeId);
    const topicBase = topicBaseUrl(req, env);
    return {
      ...item,
      kindLabel: ATTENTION_KIND_LABELS[item.kind] ?? item.kind,
      owner: item.effectiveOwner ?? item.owner ?? null,
      sourceOwner: item.owner ?? null,
      waitedSince: item.createdAt,
      waitedSinceIso: isoOf(item.createdAt),
      waitedMs,
      deadline: item.deadlineAt ?? null,
      deadlineIso: isoOf(item.deadlineAt),
      overdue,
      overdueMs,
      urgencyScore: attentionUrgencyScore(item, ts),
      permission,
      actionable: permission.actionable,
      narrativeUrl,
      sourceLink: item.sourceLink ?? narrativeUrl,
      topicRoomId: roomId,
      topicUrl: roomId ? buildTopicUrl(roomId, topicBase) : null,
    };
  }

  async function narrativeMapFor(items, narrativeStore) {
    const map = new Map();
    if (!narrativeStore) return map;
    const ids = [...new Set(items.map((it) => it.narrativeId).filter(Boolean))].slice(0, 100);
    for (const id of ids) {
      try {
        const n = await narrativeStore.getNarrative(id);
        if (n) map.set(id, n);
      } catch { /* topic url is best-effort presentation */ }
    }
    return map;
  }

  async function resolveProfileFromBody(body = {}) {
    const source = body && typeof body === "object" ? body : {};
    const profileIdRaw = source.profileId ?? source.profile_id ?? null;
    const profileId = typeof profileIdRaw === "string" && profileIdRaw.trim() ? profileIdRaw.trim() : null;
    if (profileId) {
      const profileVersion = source.profileVersion ?? source.profile_version ?? source.version ?? null;
      const role = typeof source.role === "string" && source.role.trim() ? source.role.trim() : null;
      const generation = typeof source.generation === "string" && source.generation.trim() ? source.generation.trim() : null;
      const tenantId = typeof source.tenantId === "string" && source.tenantId.trim() ? source.tenantId.trim() : (typeof source.tenant_id === "string" && source.tenant_id.trim() ? source.tenant_id.trim() : null);
      let store = null;
      try {
        store = createProfilesStore();
        const resolved = await store.resolveProfile({ profileId, profileVersion, tenantId, role, generation });
        return resolveAttentionProfile({
          profile: {
            profileId: resolved.profileId,
            profileVersion: resolved.profileVersion,
            profileFallback: resolved.profileFallback,
            slaSource: resolved.profileSource,
            slaMsByKind: resolved.config?.escalationSlaByKind,
          },
          env,
        });
      } catch (err) {
        if (err?.code === "COLLAB_PROFILE_CROSS_TENANT" || err?.code === "COLLAB_PROFILE_FORBIDDEN") throw err;
        return resolveAttentionProfile({ profile: null, env });
      } finally {
        try { await store?.close?.(); } catch { /* best-effort */ }
      }
    }
    const profile = allowProfileOverride && source && typeof source.profile === "object" ? source.profile : null;
    return resolveAttentionProfile({ profile, env });
  }

  app.get("/api/collab/attention", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const actor = actorFromUser(user);
      const rawStatus = typeof req.query?.status === "string" ? req.query.status.trim() : "";
      const status = rawStatus || "pending";
      if (status !== "all" && !ATTENTION_STATUSES.includes(status)) {
        res.status(400).json({ ok: false, schema: COLLAB_ATTENTION_API_SCHEMA, error: "COLLAB_ATTENTION_INVALID", message: `未知 status：${status}` });
        return;
      }
      const rawKind = typeof req.query?.kind === "string" ? req.query.kind.trim() : "";
      const kind = rawKind && rawKind !== "all" ? rawKind : null;
      if (kind && !ATTENTION_KINDS.includes(kind)) {
        res.status(400).json({ ok: false, schema: COLLAB_ATTENTION_API_SCHEMA, error: "COLLAB_ATTENTION_INVALID", message: `未知 kind：${kind}` });
        return;
      }
      const ts = now();
      const result = await withCoreStores(async ({ store, narrativeStore }) => {
        const rows = await store.listItems({
          status: status === "all" ? null : status,
          kind,
          q: typeof req.query?.q === "string" ? req.query.q : null,
          limit: 500,
        });
        const sorted = sortAttentionItems(rows, ts);
        const narratives = await narrativeMapFor(sorted, narrativeStore);
        let views = sorted.map((it) => itemView(it, { actor, narrative: narratives.get(it.narrativeId), ts, req }));
        const actionableParam = typeof req.query?.actionable === "string" ? req.query.actionable.trim().toLowerCase() : "";
        if (actionableParam === "1" || actionableParam === "true") views = views.filter((v) => v.actionable);
        if (actionableParam === "0" || actionableParam === "false") views = views.filter((v) => !v.actionable);
        const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 100));
        const paged = views.slice(0, limit);
        return {
          total: views.length,
          items: paged,
          counts: {
            total: views.length,
            actionable: views.filter((v) => v.actionable).length,
            readOnly: views.filter((v) => !v.actionable).length,
            pending: views.filter((v) => v.status === "pending").length,
            overdue: views.filter((v) => v.overdue).length,
          },
        };
      });
      const effectiveProfile = await resolveProfileFromBody(req.query ?? {});
      res.json({
        ok: true,
        schema: COLLAB_ATTENTION_API_SCHEMA,
        now: ts,
        actor: actor?.id ?? null,
        status,
        kind,
        kinds: ATTENTION_KINDS,
        kindLabels: ATTENTION_KIND_LABELS,
        profile: { profileId: effectiveProfile.profileId, profileVersion: effectiveProfile.profileVersion, profileFallback: effectiveProfile.profileFallback, slaSource: effectiveProfile.slaSource, slaMsByKind: effectiveProfile.slaMsByKind },
        ...result,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/attention/metrics", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const ts = now();
      const profile = await resolveProfileFromBody(req.query ?? {});
      const metrics = await withCoreStores(async ({ store }) => store.getMetrics({ now: ts, profile }));
      res.json({
        ok: true,
        schema: COLLAB_ATTENTION_API_SCHEMA,
        now: ts,
        profile: { profileId: profile.profileId, profileVersion: profile.profileVersion, profileFallback: profile.profileFallback, slaSource: profile.slaSource, slaMsByKind: profile.slaMsByKind },
        metrics,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  async function handleSync(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const ts = now();
      const profile = await resolveProfileFromBody(body);
      const sink = makeTopicSink();
      try {
        const result = await withCoreStores(async ({ store, narrativeStore, goalStore, standardsStore, agentMessageStore, creationErrors }) => {
          const collected = await collectSources({
            goalStore,
            changes: loadChanges,
            standardsStore,
            agentMessageStore,
            admPlanStore: createAdmPlanStore(),
            now: ts,
          });
          collected.errors = [...creationErrors, ...(collected.errors ?? [])];
          const sync = await store.syncDerivedItems({ items: collected.items, profile, now: ts });
          const escalations = await scanEscalations({ store, narrativeStore, topicSink: sink, profile, now: ts });
          const metrics = await store.getMetrics({ now: ts, profile });
          let notifications = null;
          if (emitNotifications && typeof createNotificationsStore === "function") {
            let notificationStore = null;
            try {
              notificationStore = createNotificationsStore();
              notifications = await emitPendingAttentionNotifications({
                attentionStore: store,
                notificationStore,
                profile,
                tenantId: profile?.tenantId ?? "default",
                now: ts,
              });
            } catch (err) {
              notifications = { scanned: 0, created: 0, existing: 0, receiptsCreated: 0, notificationIds: [], results: [], errors: [{ code: err?.code ?? "COLLAB_NOTIFICATION_FAILED", message: String(err?.message ?? err).slice(0, 300) }] };
            } finally {
              try { await notificationStore?.close?.(); } catch { /* best-effort close */ }
            }
          }
          return {
            sources: collected.sources,
            sourceErrors: collected.errors,
            sync,
            escalations,
            metrics,
            ...(notifications ? { notifications } : {}),
          };
        }, { withSources: true });
        res.json({
          ok: true,
          schema: COLLAB_ATTENTION_API_SCHEMA,
          now: ts,
          profile: { profileId: profile.profileId, profileVersion: profile.profileVersion, profileFallback: profile.profileFallback, slaSource: profile.slaSource, slaMsByKind: profile.slaMsByKind },
          ...result,
        });
      } finally {
        await closeSink(sink);
      }
    } catch (err) {
      sendError(res, err);
    }
  }

  app.post("/api/collab/attention/sync", handleSync);
  app.post("/api/collab/attention/scan", handleSync);

  app.post("/api/collab/attention/manual", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const actor = actorFromUser(user);
      const ts = now();
      const profile = await resolveProfileFromBody(body);
      const sink = makeTopicSink();
      try {
        const result = await withCoreStores(async ({ store, narrativeStore }) => {
          const created = await createManual({
            store,
            narrativeStore,
            topicSink: sink,
            actor,
            profile,
            now: ts,
            item: {
              itemId: body.itemId,
              title: body.title,
              summary: body.summary ?? body.body ?? "",
              owner: body.owner,
              priority: body.priority,
              deadlineAt: body.deadlineAt,
              createdAt: body.createdAt,
              metadata: body.metadata,
            },
          });
          const narrative = created.item?.narrativeId ? await narrativeStore.getNarrative(created.item.narrativeId).catch(() => null) : null;
          let notifications = null;
          if (created.created && emitNotifications && typeof createNotificationsStore === "function") {
            let notificationStore = null;
            try {
              notificationStore = createNotificationsStore();
              const emitted = await emitNotificationSafe({
                store: notificationStore,
                profile,
                now: ts,
                input: buildAttentionNotificationInput({ item: created.item, tenantId: profile?.tenantId ?? "default" }),
              });
              notifications = emitted.ok
                ? { notificationId: emitted.notificationId, created: emitted.created, receiptsCreated: emitted.receiptsCreated }
                : { error: emitted.error };
            } catch (err) {
              notifications = { error: { code: err?.code ?? "COLLAB_NOTIFICATION_FAILED", message: String(err?.message ?? err).slice(0, 300) } };
            } finally {
              try { await notificationStore?.close?.(); } catch { /* best-effort close */ }
            }
          }
          return { ...created, item: itemView(created.item, { actor, narrative, ts, req }), ...(notifications ? { notifications } : {}) };
        });
        res.status(result.created ? 201 : 200).json({ ok: true, schema: COLLAB_ATTENTION_API_SCHEMA, now: ts, ...result });
      } finally {
        await closeSink(sink);
      }
    } catch (err) {
      sendError(res, err);
    }
  });

  async function handleAction(req, res, action) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const actor = actorFromUser(user);
      const ts = now();
      const sink = makeTopicSink();
      try {
        const result = await withCoreStores(async ({ store, narrativeStore, goalStore, standardsStore, agentMessageStore }) => {
          const resAction = await decide({
            store,
            narrativeStore,
            topicSink: sink,
            agentMessageStore,
            standardsStore,
            goalStore,
            admPlanStore: createAdmPlanStore(),
            itemId: req.params?.id,
            action,
            actor,
            reason: body.reason ?? body.note ?? null,
            assignee: action === "assign" ? (body.assignee ?? body.target ?? null) : null,
            policies,
            collaborationOwners: owners,
            now: ts,
          });
          const narrative = resAction.item?.narrativeId ? await narrativeStore.getNarrative(resAction.item.narrativeId).catch(() => null) : null;
          return {
            ...resAction,
            item: itemView(resAction.item, { actor, narrative, ts, req }),
            narrativeUrl: buildNarrativeUrl(resAction.item?.narrativeId),
            topicUrl: narrative?.topicRoomId ? buildTopicUrl(narrative.topicRoomId, topicBaseUrl(req, env)) : null,
          };
        }, { withSources: true });
        res.json({ ok: true, schema: COLLAB_ATTENTION_API_SCHEMA, now: ts, ...result });
      } finally {
        await closeSink(sink);
      }
    } catch (err) {
      sendError(res, err);
    }
  }

  app.get("/api/collab/attention/:id", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const ts = now();
      const actor = actorFromUser(user);
      const result = await withCoreStores(async ({ store, narrativeStore }) => {
        const item = await store.getItem(req.params?.id);
        if (!item) {
          throw new CollabAttentionError("COLLAB_ATTENTION_NOT_FOUND", `attention item 不存在：${req.params?.id}`, { itemId: req.params?.id });
        }
        const actions = await store.listActions({ itemId: item.itemId });
        const escalations = typeof store.listEscalations === "function"
          ? await store.listEscalations({ itemId: item.itemId })
          : [];
        let narrative = null;
        let events = [];
        if (narrativeStore && item.narrativeId) {
          try {
            narrative = await narrativeStore.getNarrative(item.narrativeId);
            if (narrative && typeof narrativeStore.listEvents === "function") {
              events = await narrativeStore.listEvents(item.narrativeId, { limit: 200 });
            }
          } catch { /* detail view degrades to the item alone */ }
        }
        return {
          item: itemView(item, { actor, narrative, ts, req }),
          actions,
          escalations,
          narrative: narrative ?? null,
          events,
        };
      });
      res.json({ ok: true, schema: COLLAB_ATTENTION_API_SCHEMA, now: ts, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/attention/:id/approve", (req, res) => handleAction(req, res, "approve"));
  app.post("/api/collab/attention/:id/reject", (req, res) => handleAction(req, res, "reject"));
  app.post("/api/collab/attention/:id/assign", (req, res) => handleAction(req, res, "assign"));
}
