// ── pack.distribute 发布台账 HTTP 面（pack-distribution-api/1）───────────────
//
// GET  /api/pack-distribute/releases            列出当前租户的发布记录（可按 packId/target/status 过滤）
// GET  /api/pack-distribute/releases/:releaseId 查看单条发布记录（含 release.json 快照）
// POST /api/pack-distribute/releases            登记一次真实发布（release.json 中 status=published 的目标）
// POST /api/pack-distribute/releases/:releaseId/revoke  登记撤回；body.platform=true 时先真实撤回 fd-pages 分享
// POST /api/pack-distribute/events              公开访问统计上报（无 Cookie；按 siteId+shareId 归因到发布记录）
//
// Auth posture: 台账接口 anonymous 401; missing PG 503; cross-tenant 403; validation 400;
// missing 404. 事件上报接口公开、限流、只返回 recorded 布尔值；只有真实 published +
// publicUrl 的 release.json 才能入账。

import {
  PACK_DISTRIBUTION_API_SCHEMA,
  PackDistributionReleaseError,
} from "../lib/pack-distribution-release-store.js";
import { fdPagesRevokeShare, FdPagesCliError } from "../lib/fd-pages-publisher.js";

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
  if (code === "PACK_DISTRIBUTION_PLATFORM_REVOKE_FAILED") return 502;
  if (code === "PACK_DISTRIBUTION_EVENT_RATE_LIMITED") return 429;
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

async function readEventBody(req) {
  const current = req?.body;
  const contentType = String(req?.headers?.["content-type"] ?? "").toLowerCase();
  if (current && typeof current === "object" && !Buffer.isBuffer(current)) {
    // express.json() 对 text/plain 会留下空对象 {}；sendBeacon 用 text/plain 避免预检，这里继续读原始流。
    if (Object.keys(current).length > 0 || !contentType.includes("text/plain")) return current;
  }
  if (typeof current === "string" && current.trim()) {
    try {
      const parsed = JSON.parse(current);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      return {};
    }
  }
  if (!req || typeof req.on !== "function" || req.readableEnded) return {};
  try {
    const raw = await new Promise((resolve) => {
      let size = 0;
      const chunks = [];
      const finish = () => resolve(Buffer.concat(chunks).toString("utf8"));
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > 16 * 1024) {
          finish();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", finish);
      req.on("error", finish);
    });
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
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
    revokePlatformShare = fdPagesRevokeShare,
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
    "/api/pack-distribute/events",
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

  const eventBuckets = new Map();
  const eventWindowMs = 60_000;
  const eventRateLimitRaw = Number(env?.FACET_PACK_DISTRIBUTION_EVENTS_PER_MINUTE);
  const eventRateLimit = Number.isFinite(eventRateLimitRaw) && eventRateLimitRaw > 0 ? Math.trunc(eventRateLimitRaw) : 120;

  app.post("/api/pack-distribute/events", async (req, res) => {
    setHeaders(res);
    const body = await readEventBody(req);
    const ipKey = String(req.ip || req.socket?.remoteAddress || "unknown");
    const bucketKey = `${ipKey}|${String(body.siteId ?? "").slice(0, 80)}`;
    const nowMs = Number(now()) || Date.now();
    const bucket = eventBuckets.get(bucketKey);
    if (!bucket || nowMs - bucket.startedAt >= eventWindowMs) {
      eventBuckets.set(bucketKey, { startedAt: nowMs, count: 1 });
    } else {
      bucket.count += 1;
      if (bucket.count > eventRateLimit) {
        return res.status(429).json({
          ok: false,
          schema: PACK_DISTRIBUTION_API_SCHEMA,
          error: "PACK_DISTRIBUTION_EVENT_RATE_LIMITED",
          message: "访问统计上报过于频繁，请稍后再试",
        });
      }
    }
    if (eventBuckets.size > 5000) {
      for (const [key, item] of eventBuckets) {
        if (nowMs - item.startedAt >= eventWindowMs) eventBuckets.delete(key);
      }
    }
    try {
      const result = await withStore((store) =>
        store.recordEvent({
          siteId: body.siteId,
          shareId: body.shareId,
          eventType: body.event,
          path: body.path ?? null,
          referrer: body.referrer ?? null,
          userAgent: req.get?.("user-agent") ?? req.headers?.["user-agent"] ?? null,
        }),
      );
      res.status(202).json({
        ok: true,
        schema: PACK_DISTRIBUTION_API_SCHEMA,
        recorded: Boolean(result?.recorded),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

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
      const releaseId = req.params?.releaseId;
      const result = await withStore(async (store) => {
        const release = await store.getRelease({ tenantId, id: releaseId });
        if (!release) return { release: null, eventStats: null };
        const eventStats =
          typeof store.getReleaseEventStats === "function"
            ? await store.getReleaseEventStats({ tenantId, releaseId: release.id })
            : null;
        return { release, eventStats };
      });
      if (!result.release) {
        return res.status(404).json({
          ok: false,
          schema: PACK_DISTRIBUTION_API_SCHEMA,
          error: "PACK_DISTRIBUTION_RELEASE_NOT_FOUND",
          message: `发布记录不存在：${releaseId ?? ""}`,
        });
      }
      res.json({
        ok: true,
        schema: PACK_DISTRIBUTION_API_SCHEMA,
        tenantId,
        release: result.release,
        ...(result.eventStats ? { eventStats: result.eventStats } : {}),
      });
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
      const releaseId = req.params?.releaseId;
      const wantsPlatformRevoke = body.platform === true || body.platform === "true";
      let platformResult = null;
      if (wantsPlatformRevoke) {
        const existing = await withStore((store) => store.getRelease({ tenantId, id: releaseId }));
        if (!existing) {
          throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_NOT_FOUND", `发布记录不存在：${releaseId ?? ""}`, { status: 404 });
        }
        if (existing.targetId !== "fd-pages" || !existing.siteId || !existing.shareId) {
          throw new PackDistributionReleaseError(
            "PACK_DISTRIBUTION_PLATFORM_REVOKE_UNSUPPORTED",
            `记录 ${releaseId} 的目标不是可程序化撤回的 fd-pages（target=${existing.targetId || "unknown"}，需带 siteId/shareId）`,
            { status: 400 },
          );
        }
        try {
          platformResult = await revokePlatformShare(existing.siteId, existing.shareId, {
            env,
            http: true,
            now: new Date(Number(now()) || Date.now()).toISOString(),
          });
        } catch (err) {
          if (err instanceof FdPagesCliError) {
            throw new PackDistributionReleaseError(
              "PACK_DISTRIBUTION_PLATFORM_REVOKE_FAILED",
              `fd-pages 分享撤回失败：${err.message}`,
              { status: 502, details: { fdPagesCode: err.code } },
            );
          }
          throw err;
        }
      }
      const release = await withStore((store) =>
        store.revokeRelease({
          tenantId,
          id: releaseId,
          actor,
          reason: body.reason ?? null,
        }),
      );
      res.json({
        ok: true,
        schema: PACK_DISTRIBUTION_API_SCHEMA,
        tenantId,
        release,
        platformRevoked: Boolean(platformResult),
        ...(platformResult ? { platformRevocation: platformResult } : {}),
        note: platformResult
          ? platformResult.alreadyRevoked
            ? "fd-pages 分享此前已撤回（幂等确认）；台账已登记撤回"
            : "已在 fd-pages 真实撤回分享并登记台账撤回"
          : "已在发布台账登记撤回；平台侧分享/站点的撤销需由 fd-pages 等目标平台执行（可传 platform:true 调用 fd-pages 撤回）",
      });
    } catch (err) {
      sendError(res, err);
    }
  });
}
