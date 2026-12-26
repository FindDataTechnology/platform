// ── Work artifact HTTP faces (artifact-api/1) ───────────────────────────────
//
// GET  /api/artifacts                      list + stats (tenant scoped)
// GET  /api/artifacts/:artifactId          detail + renderer info + reviews + events + freshness
// POST /api/artifacts                      register / update an artifact (content edit bumps revision)
// POST /api/artifacts/:artifactId/reviews  approve / reject / request_change / comment (current revision only)
// POST /api/artifacts/:artifactId/publish  publish (requires approval on current revision)
// POST /api/artifacts/:artifactId/archive  archive
//
// Auth posture: anonymous 401; missing PG 503; cross-tenant 403; validation 400;
// missing 404; stale revision / missing approval / archived 409.

import fs from "node:fs";
import {
  ARTIFACT_LEDGER_SCHEMA,
  ARTIFACT_RENDERERS,
  ArtifactLedgerError,
  annotateArtifactFreshness,
  buildArtifactStats,
  deriveArtifactReviewState,
  summarizeArtifact,
} from "../lib/artifact-ledger.js";
import { createArtifactLedgerStore } from "../lib/artifact-ledger-store.js";

export const ARTIFACT_API_SCHEMA = "artifact-api/1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  const code = err?.code ?? "";
  if (code === "ARTIFACT_NOT_FOUND") return 404;
  if (code === "ARTIFACT_CROSS_TENANT" || code === "ARTIFACT_FORBIDDEN") return 403;
  if (code === "ARTIFACT_PG_REQUIRED") return 503;
  if (code === "ARTIFACT_REVISION_STALE" || code === "ARTIFACT_APPROVAL_REQUIRED" || code === "ARTIFACT_ARCHIVED") return 409;
  if (code.startsWith("ARTIFACT_")) return 400;
  return 500;
}

function sendError(res, err) {
  res.status(errorStatus(err)).json({
    ok: false,
    schema: ARTIFACT_API_SCHEMA,
    error: err?.code ?? "ARTIFACT_FAILED",
    message: err?.message ?? String(err),
    ...(err?.details ? { details: err.details } : {}),
  });
}

function actorFromUser(user) {
  if (!user) return null;
  const email = typeof user.email === "string" && user.email.trim() ? user.email.trim() : null;
  const id = email ?? (user.id !== undefined ? String(user.id) : user.name ? String(user.name) : null);
  if (!id) return null;
  const groups = Array.isArray(user.groups)
    ? user.groups
    : typeof user.groups === "string"
      ? user.groups.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const tenantId = String(user.tenantId ?? user.tenant ?? "").trim() || null;
  return { id, email: email ?? (id.includes("@") ? id : null), name: user.name ?? id, tenantId, groups };
}

function parseLimit(v, def = 50, max = 200) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.trunc(n)) : def;
}

function probePathFor(filePath) {
  if (!filePath || typeof filePath !== "string") return null;
  try {
    const stat = fs.statSync(filePath);
    return { exists: stat.isFile(), mtimeMs: stat.mtimeMs };
  } catch {
    return { exists: false };
  }
}

export function registerArtifactRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    now = () => Date.now(),
    createStore = () => createArtifactLedgerStore({ env }),
    adminIds = null,
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerArtifactRoutes requires resolveUser(req)");
  }
  const admins = Array.isArray(adminIds)
    ? adminIds
    : String(env?.FACET_ARTIFACT_ADMINS ?? env?.FACET_COLLAB_MEMORY_ADMINS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/artifacts",
    "/api/artifacts/:artifactId",
    "/api/artifacts/:artifactId/reviews",
    "/api/artifacts/:artifactId/publish",
    "/api/artifacts/:artifactId/archive",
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
    const principal = actorFromUser(user);
    if (!principal) {
      res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return principal;
  };

  function resolveTenant(principal, { body = null, query = null } = {}) {
    const actorTenant = principal.tenantId || String(env?.FACET_ARTIFACT_TENANT_ID ?? env?.FACET_COLLAB_TENANT_ID ?? "").trim() || "default";
    const requestedRaw = body?.tenantId ?? body?.tenant_id ?? query?.tenantId ?? query?.tenant_id ?? actorTenant;
    const requested = String(requestedRaw ?? actorTenant).trim() || actorTenant;
    const isAdmin =
      principal.groups.includes("platform-admin") ||
      admins.includes(principal.id) ||
      (principal.email && admins.includes(principal.email));
    if (!isAdmin && requested !== actorTenant) {
      throw Object.assign(
        new ArtifactLedgerError("ARTIFACT_CROSS_TENANT", `不可访问其他租户的产出物：actor=${actorTenant} requested=${requested}`),
        { details: { actorTenant, requested } },
      );
    }
    return { tenantId: requested, actor: principal.id };
  }

  async function withStore(fn) {
    let store = null;
    try {
      store = createStore();
      return await fn(store);
    } finally {
      try {
        await store?.close?.();
      } catch {
        /* best-effort */
      }
    }
  }

  async function reviewsFor(store, tenantId, artifacts) {
    const ids = artifacts.map((a) => a.id);
    if (typeof store.listReviewsForArtifacts === "function") {
      const all = await store.listReviewsForArtifacts({ tenantId, artifactIds: ids });
      const byId = new Map();
      for (const review of all) {
        if (!byId.has(review.artifactId)) byId.set(review.artifactId, []);
        byId.get(review.artifactId).push(review);
      }
      return byId;
    }
    const byId = new Map();
    for (const id of ids) byId.set(id, await store.listReviews({ tenantId, artifactId: id }));
    return byId;
  }

  async function detailOf(store, tenantId, artifact) {
    const reviews = await store.listReviews({ tenantId, artifactId: artifact.id });
    const events = typeof store.listEvents === "function" ? await store.listEvents({ tenantId, artifactId: artifact.id, limit: 100 }) : [];
    const annotated = annotateArtifactFreshness(artifact, probePathFor, new Date(now()).toISOString());
    return {
      artifact: summarizeArtifact(annotated, reviews, { includeContent: true }),
      reviews,
      events,
      reviewState: deriveArtifactReviewState(artifact, reviews),
    };
  }

  app.get("/api/artifacts", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const { tenantId } = resolveTenant(principal, { query: req.query ?? {} });
      const result = await withStore(async (store) => {
        const artifacts = await store.listArtifacts({
          tenantId,
          kind: req.query?.kind ?? null,
          status: req.query?.status ?? null,
          audience: req.query?.audience ?? null,
          renderer: req.query?.renderer ?? null,
          tag: req.query?.tag ?? null,
          q: req.query?.q ?? null,
          limit: parseLimit(req.query?.limit, 50, 200),
        });
        const reviewsById = await reviewsFor(store, tenantId, artifacts);
        const summaries = artifacts.map((artifact) => {
          const annotated = annotateArtifactFreshness(artifact, probePathFor, new Date(now()).toISOString());
          return summarizeArtifact(annotated, reviewsById.get(artifact.id) ?? []);
        });
        return {
          tenantId,
          artifacts: summaries,
          stats: buildArtifactStats(summaries),
        };
      });
      res.json({
        ok: true,
        schema: ARTIFACT_API_SCHEMA,
        ledgerSchema: ARTIFACT_LEDGER_SCHEMA,
        tenantId: result.tenantId,
        count: result.artifacts.length,
        stats: result.stats,
        artifacts: result.artifacts,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/artifacts/:artifactId", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const { tenantId } = resolveTenant(principal, { query: req.query ?? {} });
      const artifactId = String(req.params?.artifactId ?? "").trim();
      if (!artifactId) {
        res.status(400).json({ ok: false, schema: ARTIFACT_API_SCHEMA, error: "ARTIFACT_ID_REQUIRED", message: "artifactId required" });
        return;
      }
      const detail = await withStore(async (store) => {
        const artifact = await store.getArtifact({ tenantId, artifactId });
        if (!artifact) throw new ArtifactLedgerError("ARTIFACT_NOT_FOUND", `产出物不存在：${artifactId}`, { artifactId });
        return detailOf(store, tenantId, artifact);
      });
      res.json({
        ok: true,
        schema: ARTIFACT_API_SCHEMA,
        ledgerSchema: ARTIFACT_LEDGER_SCHEMA,
        tenantId,
        artifactId,
        artifact: detail.artifact,
        reviews: detail.reviews,
        events: detail.events,
        renderer: ARTIFACT_RENDERERS[detail.artifact.renderer] ?? null,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/artifacts", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const raw = body.artifact && typeof body.artifact === "object" && !Array.isArray(body.artifact) ? body.artifact : body;
      const { tenantId, actor } = resolveTenant(principal, { body });
      const result = await withStore(async (store) => {
        const requestedId = String(raw.id ?? raw.artifactId ?? raw.artifact_id ?? "").trim();
        const existing = requestedId ? await store.getArtifact({ tenantId, artifactId: requestedId }) : null;
        const artifact = await store.saveArtifact({ tenantId, raw, actor, now: now() });
        const reviews = await store.listReviews({ tenantId, artifactId: artifact.id });
        return { artifact, reviews, created: !existing };
      });
      res.status(result.created ? 201 : 200).json({
        ok: true,
        schema: ARTIFACT_API_SCHEMA,
        ledgerSchema: ARTIFACT_LEDGER_SCHEMA,
        tenantId,
        created: result.created,
        artifact: summarizeArtifact(result.artifact, result.reviews, { includeContent: true }),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/artifacts/:artifactId/reviews", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { tenantId, actor } = resolveTenant(principal, { body });
      const artifactId = String(req.params?.artifactId ?? "").trim();
      if (!artifactId) {
        res.status(400).json({ ok: false, schema: ARTIFACT_API_SCHEMA, error: "ARTIFACT_ID_REQUIRED", message: "artifactId required" });
        return;
      }
      const detail = await withStore(async (store) => {
        const saved = await store.addReview({
          tenantId,
          artifactId,
          raw: {
            decision: body.decision,
            note: body.note,
            ...(body.revision !== undefined ? { revision: body.revision } : {}),
            ...(body.version !== undefined ? { version: body.version } : {}),
          },
          actor,
          now: now(),
        });
        const artifact = await store.getArtifact({ tenantId, artifactId });
        return { ...(await detailOf(store, tenantId, artifact)), review: saved.review };
      });
      res.json({
        ok: true,
        schema: ARTIFACT_API_SCHEMA,
        ledgerSchema: ARTIFACT_LEDGER_SCHEMA,
        tenantId,
        artifactId,
        artifact: detail.artifact,
        review: detail.review,
        reviewState: detail.reviewState,
        reviews: detail.reviews,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/artifacts/:artifactId/publish", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { tenantId, actor } = resolveTenant(principal, { body });
      const artifactId = String(req.params?.artifactId ?? "").trim();
      if (!artifactId) {
        res.status(400).json({ ok: false, schema: ARTIFACT_API_SCHEMA, error: "ARTIFACT_ID_REQUIRED", message: "artifactId required" });
        return;
      }
      const detail = await withStore(async (store) => {
        await store.publishArtifact({ tenantId, artifactId, actor, note: body.note ?? "", now: now() });
        const artifact = await store.getArtifact({ tenantId, artifactId });
        return detailOf(store, tenantId, artifact);
      });
      res.json({
        ok: true,
        schema: ARTIFACT_API_SCHEMA,
        ledgerSchema: ARTIFACT_LEDGER_SCHEMA,
        tenantId,
        artifactId,
        artifact: detail.artifact,
        reviews: detail.reviews,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/artifacts/:artifactId/archive", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { tenantId, actor } = resolveTenant(principal, { body });
      const artifactId = String(req.params?.artifactId ?? "").trim();
      if (!artifactId) {
        res.status(400).json({ ok: false, schema: ARTIFACT_API_SCHEMA, error: "ARTIFACT_ID_REQUIRED", message: "artifactId required" });
        return;
      }
      const detail = await withStore(async (store) => {
        await store.archiveArtifact({ tenantId, artifactId, actor, note: body.note ?? "", now: now() });
        const artifact = await store.getArtifact({ tenantId, artifactId });
        return detailOf(store, tenantId, artifact);
      });
      res.json({
        ok: true,
        schema: ARTIFACT_API_SCHEMA,
        ledgerSchema: ARTIFACT_LEDGER_SCHEMA,
        tenantId,
        artifactId,
        artifact: detail.artifact,
        reviews: detail.reviews,
      });
    } catch (err) {
      sendError(res, err);
    }
  });
}

export default { registerArtifactRoutes, ARTIFACT_API_SCHEMA };