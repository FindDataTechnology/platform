// ── Collab memory HTTP faces (collab-memory/1) ──────────────────────────────
//
// POST /api/collab/memory/writeback   write a digest (or generate from narrative)
// POST /api/collab/memory/retry       retry failed writeback targets from stored job
// GET  /api/collab/memory/writebacks  list writeback jobs (tenant scoped)
// GET  /api/collab/memory/retrievals  list retrieval audit rows (tenant scoped)
// GET  /api/collab/memory/search      tenant-scoped retrieval + audit
// GET  /api/collab/memory/stats       tenant counters
//
// Auth posture matches /api/collab/profiles and /api/collab/attention:
// anonymous 401, missing PG 503, invalid input 400, cross tenant 403 (never
// silent coercion), missing digest 404. Adapter failure is reported in the
// response body as failed/retriable (HTTP 200) so callers / narrative sync do
// not break and can retry explicitly.

import { createCollabMemoryStore } from "../lib/collab-memory-store.js";
import { createCollabMemoryAdapters } from "../lib/collab-memory-adapters.js";
import { writebackDigest, retryWritebackFromStore, retrieveMemoryKnowledge } from "../lib/collab-memory-service.js";
import {
  COLLAB_MEMORY_TARGETS,
  CollabMemoryError,
  normalizeTenantId,
  normalizeTargets,
} from "../lib/collab-memory.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { buildNarrativeDigest } from "../lib/work-narrative.js";
import { extractStandards } from "../lib/work-narrative-context.js";
import { normalizeProfileActor } from "../lib/collab-profiles.js";

export const COLLAB_MEMORY_API_SCHEMA = "collab-memory-api/1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  const code = err?.code ?? "";
  if (code === "COLLAB_MEMORY_NOT_FOUND" || code === "WORK_NARRATIVE_NOT_FOUND") return 404;
  if (code === "COLLAB_MEMORY_PG_REQUIRED" || code === "WORK_NARRATIVE_PG_REQUIRED") return 503;
  if (code === "COLLAB_MEMORY_CROSS_TENANT" || code === "COLLAB_MEMORY_FORBIDDEN" || code === "COLLAB_PROFILE_CROSS_TENANT") return 403;
  if (code === "COLLAB_MEMORY_INVALID" || code === "WORK_NARRATIVE_INVALID") return 400;
  if (code === "COLLAB_MEMORY_DIGEST_CONFLICT") return 409;
  return 500;
}

function sendError(res, err) {
  res.status(errorStatus(err)).json({
    ok: false,
    schema: COLLAB_MEMORY_API_SCHEMA,
    error: err?.code ?? "COLLAB_MEMORY_FAILED",
    message: err?.message ?? String(err),
    ...(err?.details ? { details: err.details } : {}),
  });
}

function actorFromUser(user, env = process.env) {
  if (!user) return null;
  const groups = Array.isArray(user.groups)
    ? user.groups
    : typeof user.groups === "string"
      ? user.groups.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const tenantId = String(user.tenantId ?? user.tenant ?? env?.FACET_COLLAB_TENANT_ID ?? "").trim() || null;
  const email = user.email ?? null;
  const id = email ?? (user.id !== undefined ? String(user.id) : user.name ? String(user.name) : null);
  if (!id) return null;
  return { id, email: email ?? (id.includes("@") ? id : null), name: user.name ?? id, tenantId, groups };
}

function parseBool(v) {
  return ["1", "true", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());
}

function parseLimit(v, def = 50, max = 200) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.trunc(n)) : def;
}

export function registerCollabMemoryRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    now = () => Date.now(),
    createStore = () => createCollabMemoryStore({ env }),
    createAdapters = () => createCollabMemoryAdapters({ env }),
    createNarrativeStore = () => createWorkNarrativeStore({ env }),
    adminIds = null,
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerCollabMemoryRoutes requires resolveUser(req)");
  }
  const admins = Array.isArray(adminIds)
    ? adminIds
    : String(env?.FACET_COLLAB_MEMORY_ADMINS ?? env?.FACET_COLLAB_PROFILE_ADMINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/collab/memory/writeback",
    "/api/collab/memory/retry",
    "/api/collab/memory/writebacks",
    "/api/collab/memory/retrievals",
    "/api/collab/memory/search",
    "/api/collab/memory/stats",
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

  function resolveTenant(user, { body = null, query = null } = {}) {
    const principal = normalizeProfileActor(actorFromUser(user, env));
    const actorTenant = principal?.tenantId || String(env?.FACET_COLLAB_TENANT_ID ?? "").trim() || "default";
    const requestedRaw = body?.tenantId ?? body?.tenant_id ?? query?.tenantId ?? query?.tenant_id ?? actorTenant;
    const requested = normalizeTenantId(requestedRaw ?? actorTenant);
    const isPlatformAdmin = Boolean(
      principal && (principal.groups.includes("platform-admin") || admins.includes(principal.id) || (principal.email && admins.includes(principal.email))),
    );
    if (!isPlatformAdmin && principal?.tenantId && requested !== principal.tenantId) {
      throw new CollabMemoryError(
        "COLLAB_MEMORY_CROSS_TENANT",
        `不可访问其他租户的记忆/知识：actor=${principal.tenantId} requested=${requested}`,
        { fieldErrors: [{ path: "tenantId", code: "CROSS_TENANT", message: `actor=${principal.tenantId} requested=${requested}` }] },
      );
    }
    return { tenantId: requested, actorTenant, principal, isPlatformAdmin };
  }

  async function withMemory(fn, { narrative = false } = {}) {
    let store = null;
    let narrativeStore = null;
    try {
      store = createStore();
      if (narrative) {
        try { narrativeStore = createNarrativeStore(); } catch { narrativeStore = null; }
      }
      return await fn({ store, narrativeStore });
    } finally {
      try { await store?.close?.(); } catch { /* best-effort */ }
      try { await narrativeStore?.close?.(); } catch { /* best-effort */ }
    }
  }

  async function buildDigestInput(body, { tenantId, narrativeStore, actor }) {
    const rawDigest = body?.digest && typeof body.digest === "object" ? body.digest : null;
    if (rawDigest) {
      const digestTenant = rawDigest.tenant ?? rawDigest.tenantId ?? rawDigest.metadata?.tenant ?? null;
      if (digestTenant && String(digestTenant) !== tenantId) {
        throw new CollabMemoryError("COLLAB_MEMORY_CROSS_TENANT", `digest.tenant=${digestTenant} 与请求租户 ${tenantId} 不一致`);
      }
      const digest = { ...rawDigest, tenantId };
      if (!digest.narrativeId && body?.narrativeId) digest.narrativeId = String(body.narrativeId);
      if (narrativeStore && digest.narrativeId) {
        const narrative = await narrativeStore.getNarrative(digest.narrativeId);
        if (narrative) {
          const events = await narrativeStore.listEvents(digest.narrativeId, { limit: 5000 });
          const standards = extractStandards({ narrative, events }).map((s) => `${s.id}@${s.effectiveVersion}`);
          if (!Array.isArray(digest.standardVersions) && !Array.isArray(digest.standards)) {
            digest.standardVersions = standards;
          }
        }
      }
      return digest;
    }
    const narrativeId = String(body?.narrativeId ?? body?.narrative_id ?? "").trim();
    if (!narrativeId) {
      throw new CollabMemoryError("COLLAB_MEMORY_INVALID", "需要 digest 对象，或 narrativeId 用于生成叙事摘要");
    }
    if (!narrativeStore) {
      throw new CollabMemoryError("COLLAB_MEMORY_PG_REQUIRED", "生成叙事摘要需要 narrative store");
    }
    const narrative = await narrativeStore.getNarrative(narrativeId);
    if (!narrative) throw new CollabMemoryError("COLLAB_MEMORY_NOT_FOUND", `叙事不存在：${narrativeId}`, { narrativeId });
    const events = await narrativeStore.listEvents(narrativeId, { limit: 5000 });
    const standards = extractStandards({ narrative, events }).map((s) => `${s.id}@${s.effectiveVersion}`);
    const digest = buildNarrativeDigest({
      narrative,
      events,
      kind: String(body?.kind ?? "digest").trim() || "digest",
      from: body?.from ?? null,
      to: body?.to ?? now(),
      now: body?.now ?? now(),
      maxEvents: body?.maxEvents ?? 40,
    });
    return {
      ...digest,
      narrativeId: digest.narrativeId ?? narrativeId,
      tenantId,
      ...(standards.length || body?.standards ? { standardVersions: standards } : {}),
      ...(body?.title ? { title: body.title } : {}),
      ...(actor ? { actor } : {}),
    };
  }

  app.post("/api/collab/memory/writeback", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { tenantId } = resolveTenant(user, { body });
      const targets = body.targets ? normalizeTargets(body.targets) : [...COLLAB_MEMORY_TARGETS];
      const actor = user.email ?? user.id ?? null;
      const result = await withMemory(async ({ store, narrativeStore }) => {
        const digest = await buildDigestInput(body, { tenantId, narrativeStore, actor });
        const adapters = createAdapters();
        return writebackDigest({ store, digest, tenantId, actor, targets, adapters, now: now() });
      }, { narrative: true });
      res.json({
        ok: true,
        schema: COLLAB_MEMORY_API_SCHEMA,
        writebackOk: result.ok,
        status: result.status,
        retriable: result.retriable,
        tenantId: result.tenantId,
        digestId: result.digestId,
        narrativeId: result.narrativeId,
        contentHash: result.contentHash,
        metadata: result.metadata,
        results: result.results,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/memory/retry", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { tenantId } = resolveTenant(user, { body });
      const digestId = String(body.digestId ?? body.digest_id ?? "").trim();
      if (!digestId) throw new CollabMemoryError("COLLAB_MEMORY_INVALID", "digestId 必填");
      const targets = body.targets ? normalizeTargets(body.targets) : null;
      const actor = user.email ?? user.id ?? null;
      const result = await withMemory(async ({ store }) => {
        const adapters = createAdapters();
        return retryWritebackFromStore({ store, tenantId, digestId, targets, actor, adapters, now: now() });
      });
      res.json({
        ok: true,
        schema: COLLAB_MEMORY_API_SCHEMA,
        retried: true,
        writebackOk: result.ok,
        status: result.status,
        retriable: result.retriable,
        tenantId: result.tenantId,
        digestId: result.digestId,
        narrativeId: result.narrativeId,
        contentHash: result.contentHash,
        metadata: result.metadata,
        results: result.results,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/memory/writebacks", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(user, { query: req.query });
      const jobs = await withMemory(async ({ store }) => store.listJobs({
        tenantId,
        digestId: req.query?.digestId ?? req.query?.digest_id ?? null,
        narrativeId: req.query?.narrativeId ?? req.query?.narrative_id ?? null,
        target: req.query?.target ?? null,
        status: req.query?.status ?? null,
        limit: parseLimit(req.query?.limit, 100, 500),
      }));
      res.json({ ok: true, schema: COLLAB_MEMORY_API_SCHEMA, now: now(), tenantId, total: jobs.length, jobs });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/memory/retrievals", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(user, { query: req.query });
      const retrievals = await withMemory(async ({ store }) => store.listRetrievals({
        tenantId,
        narrativeId: req.query?.narrativeId ?? req.query?.narrative_id ?? null,
        limit: parseLimit(req.query?.limit, 100, 500),
      }));
      res.json({ ok: true, schema: COLLAB_MEMORY_API_SCHEMA, now: now(), tenantId, total: retrievals.length, retrievals });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/memory/search", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(user, { query: req.query });
      const q = String(req.query?.q ?? req.query?.query ?? "").trim();
      const narrativeId = String(req.query?.narrativeId ?? req.query?.narrative_id ?? "").trim() || null;
      const targetRaw = req.query?.target ?? null;
      const targets = targetRaw ? normalizeTargets(targetRaw) : null;
      const limit = parseLimit(req.query?.limit, 5, 20);
      const includeSuperseded = parseBool(req.query?.includeSuperseded ?? req.query?.include_superseded);
      const actor = user.email ?? user.id ?? null;
      const profileId = req.query?.profileId ?? req.query?.profile_id ?? null;
      const profileVersion = req.query?.profileVersion ?? req.query?.profile_version ?? null;
      const retrieval = await withMemory(async ({ store }) => retrieveMemoryKnowledge({
        store,
        tenantId,
        narrativeId,
        actor,
        profileId,
        profileVersion,
        query: q,
        targets,
        includeSuperseded,
        limit,
        adapters: createAdapters(),
        log: true,
        now: now(),
      }));
      const d = retrieval.descriptor;
      res.json({
        ok: true,
        schema: COLLAB_MEMORY_API_SCHEMA,
        now: now(),
        tenantId,
        narrativeId,
        query: d.query ?? q,
        status: d.status,
        degraded: d.degraded,
        available: d.available,
        reason: d.reason,
        sources: d.sources,
        descriptor: d,
        citations: retrieval.citations,
        total: retrieval.citations.length,
        audit: { retrievalId: d.retrievalId ?? null, audited: Boolean(d.audited) },
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/memory/stats", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const { tenantId } = resolveTenant(user, { query: req.query });
      const stats = await withMemory(async ({ store }) => store.memoryStats({ tenantId }));
      res.json({ ok: true, schema: COLLAB_MEMORY_API_SCHEMA, now: now(), ...stats });
    } catch (err) {
      sendError(res, err);
    }
  });
}