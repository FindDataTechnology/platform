// ── Long-term standards registry HTTP faces (collab-standards/1) ────────────
//
// GET  /api/collab/standards?kind=&status=&q=&limit=
// GET  /api/collab/standards/revisions?status=&standardId=&limit=
// POST /api/collab/standards/refresh
// POST /api/collab/standards/revisions
// POST /api/collab/standards/revisions/:id/approve
// POST /api/collab/standards/revisions/:id/reject
// GET  /api/collab/standards/:id
// GET  /api/collab/standards/:id/revisions
//
// Same auth posture as /api/work-narratives and /api/goal/loops: authenticated
// 200, anonymous 401, missing PG target 503 (never zeroed fake data).

import { createCollabStandardsStore } from "../lib/collab-standards-store.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { refreshStandardsCatalog } from "../lib/collab-standards.js";

export const COLLAB_STANDARDS_API_SCHEMA = "collab-standards-api/1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  const code = err?.code ?? "";
  if (code === "COLLAB_STANDARD_NOT_FOUND" || code === "COLLAB_STANDARD_REVISION_NOT_FOUND") return 404;
  if (code === "COLLAB_STANDARD_PG_REQUIRED") return 503;
  if (code === "COLLAB_STANDARD_APPROVAL_FORBIDDEN" || code === "COLLAB_STANDARD_APPROVAL_DENIED") return 403;
  if (
    code === "COLLAB_STANDARD_INVALID" ||
    code === "COLLAB_STANDARD_INVALID_APPROVER" ||
    code === "COLLAB_STANDARD_APPROVER_REQUIRED"
  ) return 400;
  if (
    code === "COLLAB_STANDARD_DUPLICATE" ||
    code === "COLLAB_STANDARD_VERSION_CONFLICT" ||
    code === "COLLAB_STANDARD_REVISION_CONFLICT" ||
    code === "COLLAB_STANDARD_REVISION_STATE" ||
    code === "COLLAB_STANDARD_NO_CHANGE"
  ) return 409;
  return 500;
}

function sendError(res, err) {
  res.status(errorStatus(err)).json({
    ok: false,
    schema: COLLAB_STANDARDS_API_SCHEMA,
    error: err?.code ?? "COLLAB_STANDARDS_FAILED",
    message: err?.message ?? String(err),
  });
}

function actorFromUser(user, body = null) {
  if (body && body.approver !== undefined) return body.approver;
  if (body && typeof body.by === "string" && body.by.trim()) return body.by.trim();
  if (!user) return null;
  if (user.email) return { id: user.email, name: user.name ?? user.email, role: user.role ?? null };
  if (user.id) return { id: String(user.id), name: user.name ?? String(user.id), role: user.role ?? null };
  if (user.name) return String(user.name);
  return null;
}

export function registerCollabStandardsRoutes(
  app,
  {
    resolveUser,
    createStore = () => createCollabStandardsStore({ env: process.env }),
    createNarrativeStore = () => createWorkNarrativeStore({ env: process.env }),
    env = process.env,
    now = () => Date.now(),
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerCollabStandardsRoutes requires resolveUser(req)");
  }

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/collab/standards",
    "/api/collab/standards/refresh",
    "/api/collab/standards/revisions",
    "/api/collab/standards/revisions/:id/approve",
    "/api/collab/standards/revisions/:id/reject",
    "/api/collab/standards/:id",
    "/api/collab/standards/:id/revisions",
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

  async function withStores(fn) {
    let store = null;
    let narrativeStore = null;
    try {
      store = createStore();
      narrativeStore = createNarrativeStore();
      return await fn({ store, narrativeStore });
    } finally {
      try {
        await store?.close?.();
      } catch { /* best-effort close */ }
      try {
        await narrativeStore?.close?.();
      } catch { /* best-effort close */ }
    }
  }

  app.get("/api/collab/standards", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const standards = await withStores(async ({ store }) =>
        store.listStandards({
          kind: typeof req.query?.kind === "string" && req.query.kind.trim() && req.query.kind !== "all" ? req.query.kind.trim() : null,
          status: typeof req.query?.status === "string" && req.query.status.trim() && req.query.status !== "all" ? req.query.status.trim() : null,
          q: typeof req.query?.q === "string" ? req.query.q : null,
          limit: req.query?.limit,
        }),
      );
      res.json({
        ok: true,
        schema: COLLAB_STANDARDS_API_SCHEMA,
        total: standards.length,
        standards,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/standards/revisions", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const revisions = await withStores(async ({ store }) =>
        store.listRevisions({
          standardId: typeof req.query?.standardId === "string" && req.query.standardId.trim() ? req.query.standardId.trim() : null,
          status: typeof req.query?.status === "string" && req.query.status.trim() && req.query.status !== "all" ? req.query.status.trim() : null,
          limit: req.query?.limit,
        }),
      );
      res.json({
        ok: true,
        schema: COLLAB_STANDARDS_API_SCHEMA,
        total: revisions.length,
        revisions,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/standards/refresh", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const summary = await withStores(async ({ store, narrativeStore }) =>
        refreshStandardsCatalog({
          store,
          narrativeStore,
          env,
          now: now(),
          root: typeof body.root === "string" && body.root.trim() ? body.root.trim() : process.cwd(),
          constraintsDir: typeof body.constraintsDir === "string" && body.constraintsDir.trim() ? body.constraintsDir.trim() : null,
          descriptors: Array.isArray(body.descriptors) ? body.descriptors : null,
        }),
      );
      res.json({ ok: true, schema: COLLAB_STANDARDS_API_SCHEMA, ...summary });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/standards/revisions", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const revision = await withStores(async ({ store, narrativeStore }) =>
        store.createRevision({
          standardId: body.standardId ?? body.standard_id ?? req.query?.standardId,
          content: body.content,
          title: body.title ?? null,
          proposedVersion: body.proposedVersion ?? body.proposed_version ?? body.version ?? null,
          submittedBy: body.submittedBy ?? body.submitted_by ?? actorFromUser(user)?.id ?? actorFromUser(user),
          reason: body.reason ?? null,
          now: now(),
          narrativeStore,
        }),
      );
      res.status(201).json({ ok: true, schema: COLLAB_STANDARDS_API_SCHEMA, revision });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/standards/revisions/:id/approve", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const result = await withStores(async ({ store, narrativeStore }) =>
        store.approveRevision({
          revisionId: req.params.id,
          approver: actorFromUser(user, body),
          reason: body.reason ?? null,
          policies: Array.isArray(body.policies) ? body.policies : [],
          now: now(),
          narrativeStore,
        }),
      );
      res.json({ ok: true, schema: COLLAB_STANDARDS_API_SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/collab/standards/revisions/:id/reject", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const result = await withStores(async ({ store, narrativeStore }) =>
        store.rejectRevision({
          revisionId: req.params.id,
          approver: actorFromUser(user, body),
          reason: body.reason ?? null,
          policies: Array.isArray(body.policies) ? body.policies : [],
          now: now(),
          narrativeStore,
        }),
      );
      res.json({ ok: true, schema: COLLAB_STANDARDS_API_SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/standards/:id", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const id = String(req.params.id ?? "").trim();
      const include = String(req.query?.include ?? "").trim();
      const includeAll = include === "all" || include === "";
      const standard = await withStores(async ({ store }) =>
        store.getStandard(id, {
          includeVersions: includeAll || include.includes("versions"),
          includeRevisions: includeAll || include.includes("revisions"),
          includeEvents: includeAll || include.includes("events"),
        }),
      );
      if (!standard) {
        res.status(404).json({
          ok: false,
          schema: COLLAB_STANDARDS_API_SCHEMA,
          error: "COLLAB_STANDARD_NOT_FOUND",
          message: `标准不存在：${id}`,
        });
        return;
      }
      res.json({ ok: true, schema: COLLAB_STANDARDS_API_SCHEMA, standard });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/collab/standards/:id/revisions", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const id = String(req.params.id ?? "").trim();
      const revisions = await withStores(async ({ store }) => {
        const standard = await store.getStandard(id);
        if (!standard) return null;
        return store.listRevisions({ standardId: id, status: req.query?.status ?? null, limit: req.query?.limit });
      });
      if (revisions === null) {
        res.status(404).json({
          ok: false,
          schema: COLLAB_STANDARDS_API_SCHEMA,
          error: "COLLAB_STANDARD_NOT_FOUND",
          message: `标准不存在：${id}`,
        });
        return;
      }
      res.json({ ok: true, schema: COLLAB_STANDARDS_API_SCHEMA, standardId: id, total: revisions.length, revisions });
    } catch (err) {
      sendError(res, err);
    }
  });
}