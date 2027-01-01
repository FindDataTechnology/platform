// ── pack.distribute 发布台账 HTTP 面（pack-distribution-api/1）───────────────
//
// GET  /api/pack-distribute/releases            列出当前租户的发布记录（可按 packId/target/status 过滤）
// GET  /api/pack-distribute/releases/:releaseId 查看单条发布记录（含 release.json 快照）
// POST /api/pack-distribute/releases            登记一次真实发布（release.json 中 status=published 的目标）
// POST /api/pack-distribute/releases/:releaseId/revoke  登记撤回（审计；不自动调用平台接口）
//
// Auth posture: anonymous 401; missing PG 503; cross-tenant 403; validation 400;
// missing 404. 只有真实 published + publicUrl 的 release.json 才能入账。

import {
  PACK_DISTRIBUTION_API_SCHEMA,
  PackDistributionReleaseError,
} from "../lib/pack-distribution-release-store.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  const code = err?.code ?? "";
  if (code === "PACK_DISTRIBUTION_RELEASE_NOT_FOUND") return 404;
  if (code === "PACK_DISTRIBUTION_CROSS_TENANT") return 403;
  if (code === "PACK_DISTRIBUTION_PG_REQUIRED") return 503;
  if (code.startsWith("PACK_DISTRIBUTION_")) return 400;
  return 500;
}

function sendError(res, err) {
  const details = err?.details && typeof err.details === "object" ? err.details : null;
  res.status(errorStatus(err)).json({
    ok: false,
    schema: PACK_DISTRIBUTION_API_SCHEMA,
    error: err?.code ?? "PACK_DISTRIBUTION_FAILED",
    message: err?.message ?? String(err),
    ...(Array.isArray(details?.errors) ? { errors: details.errors } : {}),
    ...(details ? { details } : {}),
  });
}

function principalFromUser(user) {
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

function parseOffset(v, max = 100000) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.trunc(n)) : 0;
}

export function registerPackDistributionRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    now = () => Date.now(),
    createStore = () => {
      throw new PackDistributionReleaseError(
        "PACK_DISTRIBUTION_PG_REQUIRED",
        "pack.distribute 发布台账需要共享 PostgreSQL",
        { status: 503 },
      );
    },
    adminIds = null,
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerPackDistributionRoutes requires resolveUser(req)");
  }
  const admins = Array.isArray(adminIds)
    ? adminIds
    : String(env?.FACET_PACK_DISTRIBUTION_ADMINS ?? env?.FACET_ARTIFACT_ADMINS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/pack-distribute/releases",
    "/api/pack-distribute/releases/:releaseId",
    "/api/pack-distribute/releases/:releaseId/revoke",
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
      res.status(401).json({ ok: false, schema: PACK_DISTRIBUTION_API_SCHEMA, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    const principal = principalFromUser(user);
    if (!principal) {
      res.status(401).json({ ok: false, schema: PACK_DISTRIBUTION_API_SCHEMA, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return principal;
  };

  function resolveTenant(principal, { body = null, query = null } = {}) {
    const actorTenant =
      principal.tenantId ||
      String(env?.FACET_PACK_DISTRIBUTION_TENANT_ID ?? env?.FACET_ARTIFACT_TENANT_ID ?? env?.FACET_COLLAB_TENANT_ID ?? "").trim() ||
      "default";
    const requestedRaw = body?.tenantId ?? body?.tenant_id ?? query?.tenantId ?? query?.tenant_id ?? actorTenant;
    const requested = String(requestedRaw ?? actorTenant).trim() || actorTenant;
    const isAdmin =
      principal.groups.includes("platform-admin") ||
      admins.includes(principal.id) ||
      (principal.email && admins.includes(principal.email));
    if (!isAdmin && requested !== actorTenant) {
      throw Object.assign(
        new PackDistributionReleaseError("PACK_DISTRIBUTION_CROSS_TENANT", `不可访问其他租户的发布记录：actor=${actorTenant} requested=${requested}`, { status: 403 }),
        { details: { actorTenant, requested } },
      );
    }
    return { tenantId: requested, actor: principal.id };
  }

  async function withStore(fn) {
    let store = null;
    try {
      store = createStore();
      if (!store) {
        throw new PackDistributionReleaseError("PACK_DISTRIBUTION_PG_REQUIRED", "pack.distribute 发布台账未配置 PostgreSQL", { status: 503 });
      }
      return await fn(store);
    } finally {
      try {
        await store?.close?.();
      } catch {
        /* best-effort */
      }
    }
  }

  app.post("/api/pack-distribute/releases", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { tenantId, actor } = resolveTenant(principal, { body });
      const result = await withStore((store) =>
        store.recordRelease({
          release: body.release ?? body,
          targetId: body.targetId ?? body.target ?? null,
          tenantId,
          actor,
        }),
      );
      res.status(result.created ? 201 : 200).json({
        ok: true,
        schema: PACK_DISTRIBUTION_API_SCHEMA,
        tenantId,
        created: Boolean(result.created),
        release: result.release,
        recordedAt: result.recordedAt ?? new Date(now()).toISOString(),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/pack-distribute/releases", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const { tenantId } = resolveTenant(principal, { query: req.query ?? {} });
      const query = req.query ?? {};
      const releases = await withStore((store) =>
        store.listReleases({
          tenantId,
          packId: query.packId ?? query.pack_id ?? null,
          targetId: query.targetId ?? query.target ?? query.target_id ?? null,
          status: query.status ?? null,
          limit: parseLimit(query.limit, 50, 200),
          offset: parseOffset(query.offset),
        }),
      );
      res.json({
        ok: true,
        schema: PACK_DISTRIBUTION_API_SCHEMA,
        tenantId,
        count: releases.length,
        releases,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/pack-distribute/releases/:releaseId", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const { tenantId } = resolveTenant(principal, { query: req.query ?? {} });
      const release = await withStore((store) => store.getRelease({ tenantId, id: req.params?.releaseId }));
      if (!release) {
        return res.status(404).json({
          ok: false,
          schema: PACK_DISTRIBUTION_API_SCHEMA,
          error: "PACK_DISTRIBUTION_RELEASE_NOT_FOUND",
          message: `发布记录不存在：${req.params?.releaseId ?? ""}`,
        });
      }
      res.json({ ok: true, schema: PACK_DISTRIBUTION_API_SCHEMA, tenantId, release });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/pack-distribute/releases/:releaseId/revoke", async (req, res) => {
    const principal = requireUser(req, res);
    if (!principal) return;
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const { tenantId, actor } = resolveTenant(principal, { body });
      const release = await withStore((store) =>
        store.revokeRelease({
          tenantId,
          id: req.params?.releaseId,
          actor,
          reason: body.reason ?? null,
        }),
      );
      res.json({
        ok: true,
        schema: PACK_DISTRIBUTION_API_SCHEMA,
        tenantId,
        release,
        platformRevoked: false,
        note: "已在发布台账登记撤回；平台侧分享/站点的撤销需由 fd-pages 等目标平台执行",
      });
    } catch (err) {
      sendError(res, err);
    }
  });
}
