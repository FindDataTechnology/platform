// ── Work Narrative HTTP faces (work-narrative/1) ────────────────────────────
//
// GET  /api/work-narratives?kind=&status=&space=&q=&unread=1&limit=
// GET  /api/work-narratives/:id
// POST /api/work-narratives/sync
// POST /api/work-narratives/:id/read
// POST /api/work-narratives/:id/digest
// GET  /api/work-narratives/:id/export?format=md|json
// POST /api/work-narratives/digest            (generate weekly/milestone digests)
// GET  /api/work-narratives/digest.md?since=7d
//
// Same auth posture as /api/goal/loops: authenticated 200, anonymous 401,
// missing PG target 503 (never zeroed fake data).

import {
  buildNarrativeDigest,
  NARRATIVE_KIND_LABELS,
  NARRATIVE_STATUS_LABELS,
  renderNarrativeMarkdown,
  WorkNarrativeError,
} from "../lib/work-narrative.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { createCollabMemoryStore } from "../lib/collab-memory-store.js";
import { createCollabMemoryAdapters } from "../lib/collab-memory-adapters.js";
import { createCollabStandardsStore } from "../lib/collab-standards-store.js";
import { createCollabProfilesStore } from "../lib/collab-profiles-store.js";
import { profileDescriptorMeta, systemDefaultResolvedProfile } from "../lib/collab-profiles.js";
import { syncWorkNarratives } from "../lib/work-narrative-projectors.js";
import { runProjectionTick } from "../lib/work-narrative-projection-runner.js";
import { loadNarrativeContext } from "../lib/work-narrative-context.js";
import { recordContextPackAccessSafe } from "../lib/collab-context-access.js";
import { resolveNarrativeProjectionConfig } from "./narrative-projection-schedule.js";

export const WORK_NARRATIVE_API_SCHEMA = "work-narrative-api/1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  if (err?.code === "WORK_NARRATIVE_NOT_FOUND") return 404;
  if (err?.code === "WORK_NARRATIVE_PG_REQUIRED" || err?.code === "WORK_NARRATIVE_TOPIC_PG_REQUIRED" || err?.code === "COLLAB_PROFILE_PG_REQUIRED" || err?.code === "COLLAB_MEMORY_PG_REQUIRED") return 503;
  if (err?.code === "COLLAB_PROFILE_CROSS_TENANT" || err?.code === "COLLAB_PROFILE_FORBIDDEN") return 403;
  if (err?.code === "WORK_NARRATIVE_INVALID" || err?.code === "COLLAB_PROFILE_INVALID") return 400;
  return 500;
}

function parseSinceMs(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  const s = String(raw).trim();
  const m = s.match(/^(\d+)\s*([mhd])$/i);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    const mult = unit === "d" ? 86400_000 : unit === "h" ? 3600_000 : 60_000;
    return Date.now() - n * mult;
  }
  const n = Number(s);
  if (Number.isFinite(n)) return n > 1e12 ? Math.trunc(n) : Date.now() - n * 1000;
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

function topicBaseUrl(req, env = process.env) {
  const explicit = String(env.FACET_ZHIYU_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const host = String(req?.hostname ?? req?.headers?.host ?? "").split(":")[0].toLowerCase();
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") return "http://127.0.0.1:3273";
  return "";
}

function topicUrlFor(req, env, roomId) {
  if (!roomId) return null;
  return `${topicBaseUrl(req, env)}/zhiyu/${encodeURIComponent(roomId)}`;
}

function narrativeView(n, req, env) {
  return {
    ...n,
    kindLabel: NARRATIVE_KIND_LABELS[n.kind] || n.kind,
    statusLabel: NARRATIVE_STATUS_LABELS[n.status] || n.status,
    topicUrl: topicUrlFor(req, env, n.topicRoomId),
  };
}

function sendError(res, err) {
  res.status(errorStatus(err)).json({
    ok: false,
    error: err?.code ?? "WORK_NARRATIVE_FAILED",
    message: err?.message ?? String(err),
    ...(err?.details ? { details: err.details } : {}),
  });
}

export function registerWorkNarrativeRoutes(
  app,
  {
    resolveUser,
    createStore = () => createWorkNarrativeStore({ env: process.env }),
    createStandardsStore = () => createCollabStandardsStore({ env: process.env }),
    createProfilesStore = () => createCollabProfilesStore({ env: process.env }),
    createMemoryStore = null,
    createMemoryAdapters = null,
    createContextAccessStore = null,
    createNotificationsStore = null,
    syncFn = syncWorkNarratives,
    env = process.env,
    now = () => Date.now(),
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerWorkNarrativeRoutes requires resolveUser(req)");
  }

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/work-narratives",
    "/api/work-narratives/sync",
    "/api/work-narratives/digest",
    "/api/work-narratives/digest.md",
    "/api/work-narratives/projection",
    "/api/work-narratives/:id/context",
    "/api/work-narratives/:id",
    "/api/work-narratives/:id/read",
    "/api/work-narratives/:id/digest",
    "/api/work-narratives/:id/export",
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
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return user;
  };

  const memoryStoreFactory = createMemoryStore ?? (() => createCollabMemoryStore({ env }));
  const memoryAdaptersFactory = createMemoryAdapters ?? (() => createCollabMemoryAdapters({ env }));

  async function resolveRequestProfile(user, query = {}) {
    const read = (snake, camel) => query?.[camel] ?? query?.[snake] ?? null;
    const profileId = String(read("profile_id", "profileId") ?? "").trim() || null;
    const profileVersion = read("profile_version", "profileVersion") ?? read(null, "version");
    const role = String(query?.role ?? "").trim() || null;
    const generation = String(query?.generation ?? "").trim() || null;
    const actorTenant = String(user?.tenantId ?? user?.tenant ?? env?.FACET_COLLAB_TENANT_ID ?? "default").trim() || "default";
    const requestedTenant = String(read("tenant_id", "tenantId") ?? actorTenant).trim() || actorTenant;
    if (user?.tenantId && requestedTenant !== user.tenantId) {
      throw Object.assign(new Error(`不可读取其他租户的 profile：actor=${user.tenantId} requested=${requestedTenant}`), {
        code: "COLLAB_PROFILE_CROSS_TENANT",
        details: { fieldErrors: [{ path: "tenantId", code: "CROSS_TENANT", message: `actor=${user.tenantId} requested=${requestedTenant}` }] },
      });
    }
    let profilesStore = null;
    try {
      profilesStore = createProfilesStore();
      return await profilesStore.resolveProfile({ profileId, profileVersion, tenantId: requestedTenant, role, generation });
    } catch (err) {
      if (err?.code === "COLLAB_PROFILE_CROSS_TENANT" || err?.code === "COLLAB_PROFILE_FORBIDDEN") throw err;
      if (profileId) {
        return {
          schema: "collab-profile-resolved/1",
          profileId,
          profileVersion: profileVersion ? String(profileVersion) : "1",
          profileFallback: false,
          profileSource: "explicit",
          fallbackReason: null,
          tenantId: requestedTenant,
          scope: { tenantId: requestedTenant, role, generation },
          config: null,
          contentHash: null,
        };
      }
      return systemDefaultResolvedProfile({
        requestedProfileId: null,
        requestedProfileVersion: profileVersion,
        tenantId: requestedTenant,
        role,
        generation,
        reason: "profile_store_unavailable",
      });
    } finally {
      try { await profilesStore?.close?.(); } catch { /* best-effort */ }
    }
  }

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

  app.get("/api/work-narratives", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      let kind = typeof req.query?.kind === "string" && req.query.kind.trim() && req.query.kind !== "all" ? req.query.kind.trim() : null;
      let excludeKind = typeof req.query?.excludeKind === "string" && req.query.excludeKind.trim() && req.query.excludeKind !== "all" ? req.query.excludeKind.trim() : null;
      let status = typeof req.query?.status === "string" && req.query.status.trim() && req.query.status !== "all" ? req.query.status.trim() : null;
      let resolvedProfile = null;
      let profileFilterApplied = null;
      const explicitProfile = Boolean(String(req.query?.profileId ?? req.query?.profile_id ?? "").trim());
      if (explicitProfile) {
        resolvedProfile = await resolveRequestProfile(user, req.query);
        const df = resolvedProfile?.config?.board?.defaultFilters;
        if (df) {
          const hasKindParam = typeof req.query?.kind === "string" && req.query.kind.trim() !== "" && req.query.kind.trim() !== "all";
          const hasExcludeParam = typeof req.query?.excludeKind === "string" && req.query.excludeKind.trim() !== "" && req.query.excludeKind.trim() !== "all";
          const hasStatusParam = typeof req.query?.status === "string" && req.query.status.trim() !== "" && req.query.status.trim() !== "all";
          profileFilterApplied = { kind: hasKindParam ? kind : null, excludeKind: hasExcludeParam ? excludeKind : null, status: hasStatusParam ? status : null };
          if (!hasKindParam && !hasExcludeParam) {
            if (df.kind === "non_standard") { excludeKind = "standard"; profileFilterApplied.excludeKind = excludeKind; }
            else if (df.kind && df.kind !== "all") { kind = df.kind; profileFilterApplied.kind = kind; }
          }
          if (!hasStatusParam && df.status && df.status !== "all") { status = df.status; profileFilterApplied.status = status; }
        }
      }
      const space = typeof req.query?.space === "string" && req.query.space.trim() ? req.query.space.trim() : null;
      const q = typeof req.query?.q === "string" && req.query.q.trim() ? req.query.q.trim() : null;
      const unreadOnly = ["1", "true", "yes"].includes(String(req.query?.unread ?? "").toLowerCase());
      const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 100));
      const reader = user.email || user.id || "owner@local";
      const payload = await withStore(async (store) => {
        const filters = { kind, status, space, q, unreadOnly, reader, limit };
        if (excludeKind) filters.excludeKind = excludeKind;
        const narratives = await store.listNarratives(filters);
        const facets = await store.narrativeFacets({ reader });
        return { narratives, facets };
      });
      res.json({
        ok: true,
        schema: WORK_NARRATIVE_API_SCHEMA,
        reader: user.email || user.id || "owner@local",
        count: payload.narratives.length,
        facets: payload.facets,
        topicBaseUrl: topicBaseUrl(req, env),
        ...(resolvedProfile ? { profile: profileDescriptorMeta(resolvedProfile), profileFilterApplied } : {}),
        narratives: payload.narratives.map((n) => narrativeView(n, req, env)),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/work-narratives/sync", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const bool = (key, fallback) => (body[key] === undefined ? fallback : Boolean(body[key]));
      const retryBaseMs = Number.isFinite(Number(body.retryBaseMs)) ? Number(body.retryBaseMs) : undefined;
      const retryMaxMs = Number.isFinite(Number(body.retryMaxMs)) ? Number(body.retryMaxMs) : undefined;
      const syncOptions = {
        goals: bool("goals", true),
        changes: bool("changes", true),
        work: bool("work", true),
        fleet: bool("fleet", true),
        topics: body.topics === undefined ? true : body.topics,
        goalId: body.goalId ?? null,
        goalSpace: body.goalSpace ?? null,
        goalStatus: body.goalStatus ?? null,
        changeIds: Array.isArray(body.changeIds) ? body.changeIds : null,
        changePhases: Array.isArray(body.changePhases) ? body.changePhases : null,
        includeArchivedChanges: bool("includeArchivedChanges", false),
        changeLimit: Number.isFinite(Number(body.changeLimit)) ? Number(body.changeLimit) : 50,
        repoRoot: typeof body.repoRoot === "string" && body.repoRoot.trim() ? body.repoRoot.trim() : process.cwd(),
        workUrl: body.workUrl ?? null,
        workSpace: body.workSpace ?? null,
        workLimit: Number.isFinite(Number(body.workLimit)) ? Number(body.workLimit) : 50,
        fleetDir: body.fleetDir ?? null,
        fleetLimit: Number.isFinite(Number(body.fleetLimit)) ? Number(body.fleetLimit) : 40,
      };
      const tick = await withStore(async (store) =>
        runProjectionTick({
          store,
          trigger: "manual",
          syncFn,
          env,
          now,
          ...(retryBaseMs !== undefined ? { retryBaseMs } : {}),
          ...(retryMaxMs !== undefined ? { retryMaxMs } : {}),
          syncOptions,
        }),
      );
      const sync = tick.sync ?? {
        schema: "work-narrative-sync/1",
        goals: { count: 0, results: [], errors: [] },
        changes: { count: 0, results: [], errors: [] },
        work: { count: 0, results: [], errors: [] },
        fleet: { count: 0, results: [], errors: [] },
        topics: { enabled: false, linked: 0, errors: [] },
        errors: tick.errors ?? [],
      };
      if (tick.ok === false && !tick.sync) {
        const err = new Error(tick.lastError || "projection failed");
        err.code = "WORK_NARRATIVE_PROJECTION_FAILED";
        throw err;
      }
      res.json({
        ok: true,
        schema: WORK_NARRATIVE_API_SCHEMA,
        sync,
        projection: {
          schema: tick.run?.runId ? "work-narrative-projection-run/1" : null,
          runId: tick.runId ?? null,
          status: tick.status ?? null,
          ok: tick.ok ?? null,
          startedAt: tick.startedAt ?? null,
          finishedAt: tick.finishedAt ?? null,
          durationMs: tick.durationMs ?? null,
          lagMs: tick.lagMs ?? null,
          errorCount: tick.errorCount ?? 0,
          errors: tick.errors ?? [],
          lastError: tick.lastError ?? null,
          retryCount: tick.retryCount ?? 0,
          nextRetryAt: tick.nextRetryAt ?? null,
        },
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/work-narratives/digest", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const kind = body.kind === "milestone" || body.kind === "digest" ? body.kind : "weekly";
      const from = parseSinceMs(body.since ?? body.from ?? null);
      const to = body.to !== undefined ? Number(body.to) : now();
      const kindFilter = typeof body.narrativeKind === "string" && body.narrativeKind.trim() ? body.narrativeKind.trim() : null;
      const payload = await withStore(async (store) => {
        const narratives = await store.listNarratives({ kind: kindFilter, limit: 500 });
        const created = [];
        for (const n of narratives) {
          const events = await store.listEvents(n.narrativeId, { limit: 2000 });
          const inWindow = events.filter((e) => (from === null || Number(e.occurredAt) >= from) && Number(e.occurredAt) <= to);
          if (!inWindow.length) continue;
          const digest = await store.createDigest(n.narrativeId, { kind, from, to, events, now, maxEvents: body.maxEvents ?? 40 });
          created.push({
            narrativeId: n.narrativeId,
            title: n.title,
            digestId: digest.digestId,
            kind: digest.kind,
            eventCount: digest.eventCount,
            throughSeq: digest.throughSeq,
            text: digest.text,
            citations: digest.citations,
            createdAt: digest.createdAt,
          });
        }
        return { created };
      });
      res.json({ ok: true, schema: WORK_NARRATIVE_API_SCHEMA, kind, from, to, count: payload.created.length, digests: payload.created });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/work-narratives/digest.md", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const kind = req.query?.kind === "milestone" || req.query?.kind === "digest" ? req.query.kind : "weekly";
      const from = parseSinceMs(req.query?.since ?? null);
      const to = now();
      const lines = [
        `# 持续工作${kind === "weekly" ? "周报" : kind === "digest" ? "摘要" : "里程碑"}汇总`,
        "",
        `> 生成时间：${new Date(to).toISOString()} · 窗口：${from ? new Date(from).toISOString() : "全部"} → ${new Date(to).toISOString()} · 读者：${user.email || user.id || "owner@local"}`,
        "",
      ];
      let count = 0;
      await withStore(async (store) => {
        const narratives = await store.listNarratives({ limit: 500 });
        for (const n of narratives) {
          const events = await store.listEvents(n.narrativeId, { limit: 2000 });
          const digest = buildNarrativeDigest({ narrative: n, events, kind, from, to, now, maxEvents: 40 });
          if (!digest.eventCount) continue;
          count += 1;
          lines.push(digest.text.trim(), "", "---", "");
        }
      });
      if (!count) lines.push("_窗口内没有可汇总的叙事事件。_", "");
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `inline; filename="work-narratives-${kind}.md"`);
      res.send(`${lines.join("\n").trimEnd()}\n`);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/work-narratives/projection", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const limit = Math.min(50, Math.max(1, Number(req.query?.limit) || 10));
      const payload = await withStore(async (store) => {
        if (typeof store.getProjectionStatus !== "function") {
          return { state: { status: "never", lastRunId: null, lastStartedAt: null, lastFinishedAt: null, lastSuccessAt: null, lastError: null, retryCount: 0, consecutiveFailures: 0, nextRetryAt: null, lagMs: null, narrativeCount: 0, eventCount: 0, topicLinked: 0, errorCount: 0 }, runs: [] };
        }
        return store.getProjectionStatus({ limit });
      });
      const ms = now();
      const state = payload.state ?? {};
      const cfg = resolveNarrativeProjectionConfig({ env });
      res.json({
        ok: true,
        schema: WORK_NARRATIVE_API_SCHEMA,
        now: ms,
        status: state,
        freshnessMs: state.lastSuccessAt ? Math.max(0, ms - Number(state.lastSuccessAt)) : null,
        stale: state.lastSuccessAt ? Math.max(0, ms - Number(state.lastSuccessAt)) > cfg.intervalMs * 2 : true,
        config: { enabled: cfg.enabled, intervalMs: cfg.intervalMs, retryBaseMs: cfg.retryBaseMs, retryMaxMs: cfg.retryMaxMs },
        runs: payload.runs ?? [],
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/work-narratives/:id/context", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const narrativeId = String(req.params?.id ?? "").trim();
      const format = String(req.query?.format ?? "json").toLowerCase();
      const tokenBudgetRaw = req.query?.tokenBudget ?? req.query?.token_budget ?? null;
      const resolvedProfile = await resolveRequestProfile(user, req.query);
      const payload = await withStore(async (store) => {
        let standardsStore = null;
        let memoryStore = null;
        try {
          standardsStore = createStandardsStore();
        } catch {
          standardsStore = null;
        }
        try {
          memoryStore = memoryStoreFactory();
        } catch {
          memoryStore = null;
        }
        try {
          const withMemory = !["0", "false", "no"].includes(String(req.query?.memory ?? "").toLowerCase());
          return await loadNarrativeContext({
            store,
            standardsStore,
            narrativeId,
            role: req.query?.role ?? null,
            harness: req.query?.harness ?? null,
            tokenBudget: tokenBudgetRaw === null || tokenBudgetRaw === "" ? undefined : Number(tokenBudgetRaw),
            profileId: resolvedProfile.profileId,
            profileVersion: resolvedProfile.profileVersion,
            tenantId: resolvedProfile.tenantId ?? (req.query?.tenantId ?? req.query?.tenant_id ?? null),
            profileFallback: resolvedProfile.profileFallback,
            profileConfig: resolvedProfile.config ?? null,
            language: resolvedProfile.config?.context?.language ?? null,
            withMemoryRetrieval: withMemory,
            memoryStore,
            memoryAdapters: memoryAdaptersFactory(),
            memoryActor: user.email ?? user.id ?? null,
            memoryProfileId: resolvedProfile.profileId,
            memoryProfileVersion: resolvedProfile.profileVersion,
          });
        } finally {
          try {
            await standardsStore?.close?.();
          } catch { /* best-effort close */ }
          try {
            await memoryStore?.close?.();
          } catch { /* best-effort close */ }
        }
      });
      let contextAccess = null;
      if (typeof createContextAccessStore === "function") {
        let accessStore = null;
        try {
          accessStore = createContextAccessStore();
          if (accessStore) {
            const query = req.query ?? {};
            const headers = req.headers ?? {};
            const saved = await recordContextPackAccessSafe(
              {
                pack: payload.pack,
                format: format === "md" || format === "markdown" ? "markdown" : "json",
                source: "http",
                actor: user.email ?? user.id ?? null,
                sessionId: query.sessionId ?? query.session_id ?? headers["x-facet-session-id"] ?? headers["x-session-id"] ?? null,
                taskId: query.taskId ?? query.task_id ?? headers["x-facet-task-id"] ?? null,
                tenantId: resolvedProfile.tenantId ?? query.tenantId ?? query.tenant_id ?? null,
                role: query.role ?? null,
                harness: query.harness ?? null,
                profileId: resolvedProfile.profileId,
                profileVersion: resolvedProfile.profileVersion,
              },
              { store: accessStore, env },
            );
            if (saved?.recorded) contextAccess = { recorded: true, accessId: saved.accessId };
          }
        } catch {
          /* access accounting is best-effort and never blocks context loading */
        } finally {
          try {
            await accessStore?.close?.();
          } catch {
            /* best-effort close */
          }
        }
      }
      if (format === "md" || format === "markdown") {
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.setHeader("Content-Disposition", `inline; filename="narrative-context-${narrativeId.replace(/[^A-Za-z0-9._-]+/g, "_")}.md"`);
        res.send(payload.markdown);
        return;
      }
      res.json({
        ok: true,
        schema: WORK_NARRATIVE_API_SCHEMA,
        context: payload.pack,
        markdown: payload.markdown,
        profile: profileDescriptorMeta(resolvedProfile),
        ...(contextAccess ? { contextAccess } : {}),
        ...(payload.memoryAudit ? { memoryAudit: payload.memoryAudit } : {}),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/work-narratives/:id", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const narrativeId = String(req.params?.id ?? "").trim();
      const reader = user.email || user.id || "owner@local";
      const payload = await withStore(async (store) => {
        const n = await store.getNarrative(narrativeId, { reader });
        if (!n) throw new WorkNarrativeError("WORK_NARRATIVE_NOT_FOUND", `narrative 不存在：${narrativeId}`, { narrativeId });
        const events = await store.listEvents(narrativeId, { limit: 1000 });
        const digests = await store.listDigests(narrativeId, { limit: 20 });
        const readInfo = { lastSeq: n.lastSeq, lastReadSeq: n.lastReadSeq, unreadCount: n.unreadCount };
        return { narrative: narrativeView(n, req, env), events, digests, readInfo };
      });
      res.json({ ok: true, schema: WORK_NARRATIVE_API_SCHEMA, ...payload });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/work-narratives/:id/read", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const narrativeId = String(req.params?.id ?? "").trim();
      const reader = user.email || user.id || "owner@local";
      const seq = req.body && req.body.seq !== undefined ? req.body.seq : null;
      const ts = now();
      const readInfo = await withStore(async (store) => store.markRead(reader, narrativeId, seq, ts));
      let notificationsAcked = null;
      if (typeof createNotificationsStore === "function") {
        let notificationStore = null;
        try {
          notificationStore = createNotificationsStore();
          if (notificationStore) {
            const tenantId = String(req.query?.tenantId ?? req.body?.tenantId ?? user.tenantId ?? "default").trim() || "default";
            const acked = await notificationStore.ackNarrativeNotifications({
              tenantId,
              narrativeId,
              recipient: reader,
              actor: reader,
              source: "narrative_read",
              now: ts,
            });
            notificationsAcked = { acked: acked.acked, receiptIds: acked.receiptIds };
          }
        } catch {
          /* read ack of notifications is best-effort and never blocks marking the narrative read */
        } finally {
          try { await notificationStore?.close?.(); } catch { /* best-effort close */ }
        }
      }
      res.json({ ok: true, schema: WORK_NARRATIVE_API_SCHEMA, narrativeId, reader, readInfo, ...(notificationsAcked ? { notificationsAcked } : {}) });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/work-narratives/:id/digest", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const narrativeId = String(req.params?.id ?? "").trim();
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const kind = body.kind === "weekly" || body.kind === "digest" ? body.kind : "milestone";
      const from = parseSinceMs(body.since ?? body.from ?? null);
      const to = body.to !== undefined ? Number(body.to) : now();
      const digest = await withStore(async (store) =>
        store.createDigest(narrativeId, { kind, from, to, now, maxEvents: body.maxEvents ?? 24 }),
      );
      res.json({ ok: true, schema: WORK_NARRATIVE_API_SCHEMA, narrativeId, digest });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/work-narratives/:id/export", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const narrativeId = String(req.params?.id ?? "").trim();
      const reader = user.email || user.id || "owner@local";
      const format = String(req.query?.format ?? "md").toLowerCase();
      const payload = await withStore(async (store) => {
        const n = await store.getNarrative(narrativeId, { reader });
        if (!n) throw new WorkNarrativeError("WORK_NARRATIVE_NOT_FOUND", `narrative 不存在：${narrativeId}`, { narrativeId });
        const events = await store.listEvents(narrativeId, { limit: 2000 });
        const digests = await store.listDigests(narrativeId, { limit: 20 });
        return { narrative: n, events, digests, readInfo: { lastSeq: n.lastSeq, lastReadSeq: n.lastReadSeq, unreadCount: n.unreadCount } };
      });
      if (format === "json") {
        res.setHeader("Content-Disposition", `attachment; filename="narrative-${narrativeId.replace(/[^A-Za-z0-9._-]+/g, "_")}.json"`);
        res.json({ ok: true, schema: WORK_NARRATIVE_API_SCHEMA, ...payload });
        return;
      }
      const md = renderNarrativeMarkdown({ narrative: payload.narrative, events: payload.events, digests: payload.digests, readInfo: payload.readInfo, now: now() });
      const name = payload.narrative.title.replace(/[\\/:*?"<>|\r\n]+/g, " ").trim().slice(0, 60) || narrativeId.replace(/[^A-Za-z0-9._-]+/g, "_");
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(name)}.md"`);
      res.send(md);
    } catch (err) {
      sendError(res, err);
    }
  });
}