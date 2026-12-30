// ── Collab metrics HTTP faces (collab-metrics-api/1) ────────────────────────
//
// GET /api/collab-metrics                     compute + persist one cohort snapshot
// GET /api/collab-metrics/compare             compare two persisted snapshots
// GET /api/collab-metrics/cohorts             list persisted cohorts for a tenant
// GET /api/collab-metrics/catalog             metric catalog metadata/definitions
//
// Auth posture matches /api/collab/memory and /api/collab/profiles:
// anonymous 401, missing PG 503, invalid input 400, cross-tenant 403 (never
// silently dropped/coerced), unknown profile/cohort 404, metric schema mismatch
// 409 unless `allowSchemaMismatch=1` (marked "口径不同").

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { createCollabMetricsStore } from "../lib/collab-metrics-store.js";
import { runTenantIsolationAudit } from "../lib/collab-tenant-audit.js";
import { runMetricTrend } from "../lib/collab-metrics-trend.js";
import {
  COLLAB_METRIC_API_SCHEMA,
  CollabMetricsError,
  DEFAULT_FRESHNESS_SLO_SECONDS,
  buildMetricDimensions,
  buildMetricSnapshot,
  compareMetricSnapshots,
  definitionVersionFor,
  loadMetricsCatalog,
  resolveWindowSpec,
} from "../lib/collab-metrics.js";
import { normalizeProfileActor } from "../lib/collab-profiles.js";

export const COLLAB_METRICS_SCHEMA = COLLAB_METRIC_API_SCHEMA;
const COLLAB_METRICS_API_SCHEMA = COLLAB_METRIC_API_SCHEMA;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function nonEmpty(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function parseBool(v) {
  return ["1", "true", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());
}

function parseLimit(v, def = 50, max = 200) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.trunc(n)) : def;
}

function errorStatus(err) {
  const code = err?.code ?? "";
  if (code === "COLLAB_METRICS_NOT_FOUND" || code === "COLLAB_METRICS_COHORT_NOT_FOUND" || code === "COLLAB_METRICS_PROFILE_NOT_FOUND") return 404;
  if (code === "COLLAB_METRICS_PG_REQUIRED" || code === "WORK_NARRATIVE_PG_REQUIRED" || code === "COLLAB_METRICS_CATALOG_UNAVAILABLE") return 503;
  if (code === "COLLAB_METRICS_CROSS_TENANT" || code === "COLLAB_METRICS_FORBIDDEN" || code === "COLLAB_PROFILE_CROSS_TENANT") return 403;
  if (code === "COLLAB_METRICS_INVALID" || code === "WORK_NARRATIVE_INVALID") return 400;
  if (code === "COLLAB_METRICS_SCHEMA_MISMATCH") return 409;
  return 500;
}

function sendError(res, err) {
  res.status(errorStatus(err)).json({
    ok: false,
    schema: COLLAB_METRICS_API_SCHEMA,
    error: err?.code ?? "COLLAB_METRICS_FAILED",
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

function readBlueprintVersion({ env = process.env } = {}) {
  const fromEnv = nonEmpty(env?.FACET_COLLAB_BLUEPRINT_VERSION);
  if (fromEnv) return fromEnv;
  try {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "product-blueprints", "long-term-collaboration.yaml"), "utf8");
    const doc = yaml.load(raw);
    const v = doc?.version;
    if (v !== undefined && v !== null && nonEmpty(v)) return nonEmpty(v);
  } catch {
    // fall through
  }
  return "unknown";
}

function readGitSha({ env = process.env } = {}) {
  const fromEnv = nonEmpty(env?.FACET_COLLAB_METRICS_GIT_SHA) || nonEmpty(env?.TIDE_GIT_SHA) || nonEmpty(env?.GIT_SHA);
  if (fromEnv) return fromEnv;
  try {
    const sha = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (sha) return sha;
  } catch {
    // fall through
  }
  return "unknown";
}

export function registerCollabMetricsRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    now = () => Date.now(),
    createStore = () => createCollabMetricsStore({ env }),
    adminIds = null,
    blueprintVersion = null,
    gitSha = null,
    runTenantAudit = runTenantIsolationAudit,
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerCollabMetricsRoutes requires resolveUser(req)");
  }
  const admins = Array.isArray(adminIds)
    ? adminIds
    : String(env?.FACET_COLLAB_METRICS_ADMINS ?? env?.FACET_COLLAB_MEMORY_ADMINS ?? env?.FACET_COLLAB_PROFILE_ADMINS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  const defaultBlueprintVersion = blueprintVersion ?? readBlueprintVersion({ env });
  const defaultGitSha = gitSha ?? readGitSha({ env });

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of [
    "/api/collab-metrics",
    "/api/collab-metrics/compare",
    "/api/collab-metrics/cohorts",
    "/api/collab-metrics/trend",
    "/api/collab-metrics/catalog",
    "/api/collab-metrics/token-ledger",
    "/api/collab-metrics/tenant-audit",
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
      res.status(401).json({ ok: false, schema: COLLAB_METRICS_API_SCHEMA, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return user;
  };

  function resolveTenant(user, { query = null } = {}) {
    const principal = normalizeProfileActor(actorFromUser(user, env));
    const actorTenant = principal?.tenantId || nonEmpty(env?.FACET_COLLAB_TENANT_ID) || "default";
    const requestedRaw = query?.tenant ?? query?.tenantId ?? query?.tenant_id ?? actorTenant;
    const requested = nonEmpty(requestedRaw) || actorTenant;
    const isPlatformAdmin = Boolean(
      principal && (principal.groups.includes("platform-admin") || admins.includes(principal.id) || (principal.email && admins.includes(principal.email))),
    );
    if (!isPlatformAdmin && principal?.tenantId && requested !== principal.tenantId) {
      throw new CollabMetricsError("COLLAB_METRICS_CROSS_TENANT", `不可访问其他租户的长期协作指标：actor=${principal.tenantId} requested=${requested}`, {
        fieldErrors: [{ path: "tenantId", code: "CROSS_TENANT", message: `actor=${principal.tenantId} requested=${requested}` }],
      });
    }
    return { tenantId: requested, actorTenant, principal, isPlatformAdmin };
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
        // best-effort
      }
    }
  }

  async function resolveProfileForSnapshot(store, { tenantId, query }) {
    const requestedProfileId = nonEmpty(query?.profileId ?? query?.profile_id);
    const requestedProfileVersion = nonEmpty(query?.profileVersion ?? query?.profile_version);
    if (!requestedProfileId || requestedProfileId === "system-default") {
      return {
        profileId: "system-default",
        profileVersion: requestedProfileVersion || "v1",
        fallback: true,
        config: null,
        requestedProfileId: "system-default",
      };
    }
    if (typeof store.resolveProfileContext !== "function") {
      return { profileId: requestedProfileId, profileVersion: requestedProfileVersion || "v1", fallback: false, config: null };
    }
    const ctx = await store.resolveProfileContext({ tenantId, profileId: requestedProfileId, profileVersion: requestedProfileVersion || null });
    if (ctx.fallback || ctx.profileId !== requestedProfileId) {
      throw new CollabMetricsError("COLLAB_METRICS_PROFILE_NOT_FOUND", `租户 ${tenantId} 未找到交互 profile：${requestedProfileId}${requestedProfileVersion ? `@${requestedProfileVersion}` : ""}`, {
        fieldErrors: [{ path: "profileId", code: "NOT_FOUND", message: requestedProfileId }],
      });
    }
    return ctx;
  }

  // GET /api/collab-metrics
  async function handleSnapshot(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const query = req?.query ?? {};
      const { tenantId, principal } = resolveTenant(user, { query });
      const catalog = loadMetricsCatalog({ env });
      const windowSpec = resolveWindowSpec({
        window: query.window ?? query.windowLabel ?? null,
        start: query.start ?? query.windowStart ?? null,
        end: query.end ?? query.windowEnd ?? null,
        now: now(),
        defaultWindow: catalog.defaultWindows?.health_window ?? "14d",
      });
      const result = await withStore(async (store) => {
        const profile = await resolveProfileForSnapshot(store, { tenantId, query });
        const freshnessSloSeconds =
          Number(query.freshnessSloSeconds ?? query.freshnessSlo) || Number(profile?.config?.freshnessSloSeconds) || DEFAULT_FRESHNESS_SLO_SECONDS;
        const dims = buildMetricDimensions(
          {
            tenantId,
            generation: query.generation,
            blueprintVersion: query.blueprintVersion ?? query.blueprint_version ?? defaultBlueprintVersion,
            gitSha: query.gitSha ?? query.git_sha ?? defaultGitSha,
            profileId: profile.profileId,
            profileVersion: profile.profileVersion,
            harness: query.harness,
            role: query.role,
            windowStart: windowSpec.start,
            windowEnd: windowSpec.end,
          },
          catalog,
        );
        const loaded = await store.loadMetricData({ tenantId, windowStart: windowSpec.start, windowEnd: windowSpec.end });
        const snapshot = buildMetricSnapshot({
          catalog,
          dims,
          data: loaded.data,
          freshnessSloSeconds,
          now: now(),
          windowLabel: windowSpec.label,
        });
        let persisted = null;
        if (typeof store.saveSnapshot === "function") {
          const saved = await store.saveSnapshot(snapshot);
          snapshot.computedAt = saved.computedAt ?? snapshot.computedAt;
          persisted = { saved: Boolean(saved.saved), count: saved.count ?? snapshot.metrics.length, persistedCount: saved.persistedCount ?? snapshot.metrics.length };
        }
        return {
          snapshot,
          loaded,
          profile,
          freshnessSloSeconds,
          persisted,
          actor: principal?.id ?? null,
        };
      });
      const { snapshot, loaded, profile, freshnessSloSeconds, persisted } = result;
      res.json({
        ok: true,
        schema: COLLAB_METRICS_API_SCHEMA,
        metricSchemaVersion: snapshot.metricSchemaVersion,
        catalogVersion: snapshot.catalogVersion,
        definitionVersion: snapshot.definitionVersion,
        cohortKey: snapshot.cohortKey,
        cohort: {
          cohortKey: snapshot.cohortKey,
          dimensions: snapshot.dimensions,
          label: `${snapshot.dimensions.tenantId} · ${snapshot.dimensions.generation} · ${snapshot.dimensions.profileId}@${snapshot.dimensions.profileVersion} · ${snapshot.dimensions.harness}/${snapshot.dimensions.role} · ${snapshot.window.size}`,
          profileFallback: Boolean(profile?.fallback),
          requestedProfileId: profile?.requestedProfileId ?? snapshot.dimensions.profileId,
          freshnessSloSeconds,
        },
        dimensions: snapshot.dimensions,
        window: snapshot.window,
        metrics: snapshot.metrics,
        summary: snapshot.summary,
        complete: snapshot.complete,
        sourceCounts: loaded.sourceCounts,
        sourceErrors: loaded.sourceErrors,
        computedAt: snapshot.computedAt,
        persisted,
        catalog: {
          schema: catalog.schema,
          version: catalog.version,
          metricSchemaVersion: catalog.metricSchemaVersion,
          definitionVersion: definitionVersionFor(catalog),
          northStar: catalog.northStar,
          metricCount: catalog.metrics.length,
          families: Array.from(new Set(catalog.metrics.map((m) => m.family))),
          requiredDimensions: catalog.requiredDimensions,
          regressionRules: catalog.regressionRules,
        },
      });
    } catch (err) {
      sendError(res, err);
    }
  }

  async function resolveSnapshotToken(store, token, { mode, side, query, tenantId, catalog }) {
    const raw = nonEmpty(token);
    if (!raw) throw new CollabMetricsError("COLLAB_METRICS_INVALID", "compare 需要 left 与 right 快照（cohortKey 或 generation/profile 标识）");
    if (raw.startsWith("coh:")) {
      const snap = await store.loadSnapshotByCohort(raw);
      if (!snap) throw new CollabMetricsError("COLLAB_METRICS_COHORT_NOT_FOUND", `未找到 cohort 快照：${raw}`);
      return snap;
    }
    const decode = (key) => {
      const val = nonEmpty(query?.[key] ?? query?.[key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)]);
      return val || null;
    };
    const sideStart = decode(side === "left" ? "leftWindowStart" : "rightWindowStart") ?? decode("windowStart");
    const sideEnd = decode(side === "left" ? "leftWindowEnd" : "rightWindowEnd") ?? decode("windowEnd");
    if (mode === "generation") {
      const generation = raw.replace(/^generation:/, "");
      const found = await store.findCohort({
        tenantId,
        generation,
        profileId: query?.profileId ?? query?.profile_id ?? "system-default",
        profileVersion: query?.profileVersion ?? query?.profile_version ?? null,
        harness: query?.harness ?? null,
        role: query?.role ?? null,
        windowStart: sideStart !== null ? Number(sideStart) : null,
        windowEnd: sideEnd !== null ? Number(sideEnd) : null,
        metricSchemaVersion: query?.metricSchemaVersion ? Number(query.metricSchemaVersion) : catalog.metricSchemaVersion,
      });
      if (!found) throw new CollabMetricsError("COLLAB_METRICS_COHORT_NOT_FOUND", `未找到 generation 快照：${generation}`);
      const snap = await store.loadSnapshotByCohort(found.cohort_key);
      if (!snap) throw new CollabMetricsError("COLLAB_METRICS_COHORT_NOT_FOUND", `未找到 generation 快照：${generation}`);
      return snap;
    }
    if (mode === "profile") {
      const spec = raw.replace(/^profile:/, "");
      let profileId = spec;
      let profileVersion = null;
      const at = spec.lastIndexOf("@");
      if (at > 0) {
        profileId = spec.slice(0, at);
        profileVersion = spec.slice(at + 1);
      }
      profileId = nonEmpty(profileId);
      profileVersion = nonEmpty(profileVersion) || null;
      if (!profileId) throw new CollabMetricsError("COLLAB_METRICS_INVALID", "profile 对比需要 profileId[@version]");
      const found = await store.findCohort({
        tenantId,
        generation: query?.generation ?? null,
        profileId,
        profileVersion,
        harness: query?.harness ?? null,
        role: query?.role ?? null,
        windowStart: sideStart !== null ? Number(sideStart) : null,
        windowEnd: sideEnd !== null ? Number(sideEnd) : null,
        metricSchemaVersion: query?.metricSchemaVersion ? Number(query.metricSchemaVersion) : catalog.metricSchemaVersion,
      });
      if (!found) throw new CollabMetricsError("COLLAB_METRICS_COHORT_NOT_FOUND", `未找到 profile 快照：${spec}`);
      const snap = await store.loadSnapshotByCohort(found.cohort_key);
      if (!snap) throw new CollabMetricsError("COLLAB_METRICS_COHORT_NOT_FOUND", `未找到 profile 快照：${spec}`);
      return snap;
    }
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", `不支持的对比模式：${mode}`);
  }

  // GET /api/collab-metrics/compare?mode=generation|profile&left=...&right=...
  async function handleCompare(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const query = req?.query ?? {};
      const { tenantId, principal, isPlatformAdmin } = resolveTenant(user, { query });
      const mode = nonEmpty(query.mode || "generation");
      if (mode !== "generation" && mode !== "profile") {
        throw new CollabMetricsError("COLLAB_METRICS_INVALID", `不支持的对比模式：${mode}（支持 generation|profile）`);
      }
      const catalog = loadMetricsCatalog({ env });
      const leftToken = query.left ?? query.leftCohortKey ?? query.left_cohort_key;
      const rightToken = query.right ?? query.rightCohortKey ?? query.right_cohort_key;
      const result = await withStore(async (store) => {
        const left = await resolveSnapshotToken(store, leftToken, { mode, side: "left", query, tenantId, catalog });
        const right = await resolveSnapshotToken(store, rightToken, { mode, side: "right", query, tenantId, catalog });
        const leftTenant = left?.dimensions?.tenantId;
        const rightTenant = right?.dimensions?.tenantId;
        if (!leftTenant || !rightTenant) {
          throw new CollabMetricsError("COLLAB_METRICS_INVALID", "快照缺少 tenantId 维度，拒绝比较");
        }
        if (!isPlatformAdmin && (leftTenant !== tenantId || rightTenant !== tenantId)) {
          throw new CollabMetricsError("COLLAB_METRICS_CROSS_TENANT", `不可比较其他租户的 cohort：actor=${tenantId} left=${leftTenant} right=${rightTenant}`);
        }
        if (leftTenant !== rightTenant) {
          throw new CollabMetricsError("COLLAB_METRICS_CROSS_TENANT", `跨租户 cohort 不可直接对比：left=${leftTenant} right=${rightTenant}`);
        }
        const freshnessSloSeconds = Number(query.freshnessSloSeconds ?? query.freshnessSlo) || DEFAULT_FRESHNESS_SLO_SECONDS;
        const minSamples = Number(query.minSamples ?? query.min_samples) || Number(catalog.defaultWindows?.min_samples_for_regression) || 30;
        const allowSchemaMismatch = parseBool(query.allowSchemaMismatch ?? query.allow_schema_mismatch);
        const comparison = compareMetricSnapshots({
          left,
          right,
          catalog,
          mode,
          minSamples,
          freshnessSloSeconds,
          allowSchemaMismatch,
        });
        comparison.left.tenantId = leftTenant;
        comparison.right.tenantId = rightTenant;
        let persisted = null;
        if (typeof store.saveComparison === "function") {
          const saved = await store.saveComparison(comparison, { actor: principal?.id ?? null });
          comparison.comparisonId = saved.comparisonId;
          comparison.computedAt = now();
          comparison.createdAt = saved.createdAt;
          comparison.updatedAt = saved.updatedAt;
          persisted = { saved: true, idempotent: Boolean(saved.idempotent), comparisonId: saved.comparisonId };
        }
        return { comparison, persisted };
      });
      const { comparison, persisted } = result;
      const { schema: comparisonSchema, ...rest } = comparison;
      res.json({
        ok: true,
        schema: COLLAB_METRICS_API_SCHEMA,
        comparisonSchema,
        ...rest,
        persisted,
      });
    } catch (err) {
      sendError(res, err);
    }
  }

  async function handleCohorts(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const query = req?.query ?? {};
      const { tenantId } = resolveTenant(user, { query });
      const sizeRaw = query.windowSizeMs ?? query.window_size_ms;
      let windowSizeMs = null;
      if (sizeRaw !== undefined && sizeRaw !== null && sizeRaw !== "") {
        const n = Number(sizeRaw);
        if (!Number.isFinite(n) || n <= 0) throw new CollabMetricsError("COLLAB_METRICS_INVALID", `windowSizeMs 必须是正整数：${sizeRaw}`);
        windowSizeMs = Math.trunc(n);
      }
      const cohortList = await withStore(async (store) =>
        store.listCohorts({
          tenantId,
          metricSchemaVersion: query.metricSchemaVersion ? Number(query.metricSchemaVersion) : null,
          windowSizeMs,
          limit: parseLimit(query.limit, 50, 200),
        }),
      );
      res.json({
        ok: true,
        schema: COLLAB_METRICS_API_SCHEMA,
        tenantId,
        cohorts: cohortList ?? [],
        count: Array.isArray(cohortList) ? cohortList.length : 0,
      });
    } catch (err) {
      sendError(res, err);
    }
  }

  // GET /api/collab-metrics/trend?window=24h&buckets=3 — consecutive aligned windows
  async function handleTrend(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const query = req?.query ?? {};
      const { tenantId } = resolveTenant(user, { query });
      const catalog = loadMetricsCatalog({ env });
      const win = nonEmpty(query.window) || "24h";
      const buckets = query.buckets === undefined || query.buckets === "" ? 3 : Number(query.buckets);
      if (!Number.isInteger(buckets) || buckets < 2 || buckets > 12) {
        throw new CollabMetricsError("COLLAB_METRICS_INVALID", `buckets 必须是 2..12 的整数：${query.buckets}`);
      }
      const result = await withStore(async (store) => {
        const profile = await resolveProfileForSnapshot(store, { tenantId, query });
        const freshnessSloSeconds =
          Number(query.freshnessSloSeconds ?? query.freshnessSlo) || Number(profile?.config?.freshnessSloSeconds) || DEFAULT_FRESHNESS_SLO_SECONDS;
        const minSamples = Number(query.minSamples ?? query.min_samples) || Number(catalog.defaultWindows?.min_samples_for_regression) || 30;
        const allowSchemaMismatch = parseBool(query.allowSchemaMismatch ?? query.allow_schema_mismatch);
        const trend = await runMetricTrend({
          store,
          catalog,
          tenantId,
          window: win,
          buckets,
          dimensions: {
            generation: query.generation,
            blueprintVersion: query.blueprintVersion ?? query.blueprint_version ?? defaultBlueprintVersion,
            gitSha: query.gitSha ?? query.git_sha ?? defaultGitSha,
            profileId: profile.profileId,
            profileVersion: profile.profileVersion,
            harness: query.harness,
            role: query.role,
          },
          freshnessSloSeconds,
          minSamples,
          now: now(),
          allowSchemaMismatch,
        });
        return { ...trend, profile: { profileId: profile.profileId, profileVersion: profile.profileVersion, fallback: Boolean(profile.fallback), freshnessSloSeconds } };
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  }

  async function handleCatalog(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const catalog = loadMetricsCatalog({ env });
      res.json({
        ok: true,
        schema: COLLAB_METRICS_API_SCHEMA,
        catalog: {
          schema: catalog.schema,
          version: catalog.version,
          metricSchemaVersion: catalog.metricSchemaVersion,
          updated: catalog.updated,
          blueprint: catalog.blueprint,
          northStar: catalog.northStar,
          requiredDimensions: catalog.requiredDimensions,
          defaultWindows: catalog.defaultWindows,
          regressionRules: catalog.regressionRules,
          metrics: catalog.metrics.map((m) => ({
            id: m.id,
            family: m.family,
            title: m.title,
            kind: m.kind,
            unit: m.unit,
            direction: m.direction,
            definition: m.definition,
            numerator: m.numerator,
            denominator: m.denominator,
            formula: m.formula,
            window: m.window,
            dataSources: m.dataSources,
            status: m.status,
            guardrail: m.guardrail,
            threshold: m.threshold,
            note: m.note,
          })),
        },
        metricCount: catalog.metrics.length,
      });
    } catch (err) {
      sendError(res, err);
    }
  }

  async function handleTokenLedgerList(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const query = req?.query ?? {};
      const { tenantId } = resolveTenant(user, { query });
      const start = query.start ?? query.windowStart ?? null;
      const end = query.end ?? query.windowEnd ?? null;
      const entries = await withStore(async (store) =>
        store.listTokenLedger({
          tenantId,
          changeId: query.changeId ?? query.change_id ?? null,
          start,
          end,
          limit: parseLimit(query.limit, 100, 2000),
        }),
      );
      res.json({
        ok: true,
        schema: COLLAB_METRICS_API_SCHEMA,
        tenantId,
        entries: entries ?? [],
        count: Array.isArray(entries) ? entries.length : 0,
      });
    } catch (err) {
      sendError(res, err);
    }
  }

  async function handleTokenLedgerRecord(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const body = req?.body && typeof req.body === "object" ? req.body : {};
      const query = req?.query ?? {};
      const { tenantId, principal } = resolveTenant(user, { query: { tenant: body.tenant ?? body.tenantId ?? query.tenant } });
      const entry = await withStore(async (store) =>
        store.recordTokenLedger({
          tenantId,
          changeId: body.changeId ?? body.change_id,
          tokens: body.tokens,
          inputTokens: body.inputTokens ?? body.input_tokens,
          outputTokens: body.outputTokens ?? body.output_tokens,
          model: body.model,
          harness: body.harness,
          source: body.source,
          evidenceRef: body.evidenceRef ?? body.evidence_ref,
          actor: principal?.id ?? body.actor ?? null,
          recordedAt: body.recordedAt ?? body.recorded_at ?? null,
          metadata: body.metadata,
        }),
      );
      res.status(entry.created ? 201 : 200).json({
        ok: true,
        schema: COLLAB_METRICS_API_SCHEMA,
        tenantId,
        entry,
        persisted: { saved: true, created: Boolean(entry.created), idempotent: Boolean(entry.idempotent), entryId: entry.entryId },
      });
    } catch (err) {
      sendError(res, err);
    }
  }

  async function handleTenantAudit(req, res) {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const query = req?.query ?? {};
      const body = req?.body && typeof req.body === "object" ? req.body : {};
      const { tenantId, principal } = resolveTenant(user, { query: { tenant: body.tenant ?? query.tenant } });
      const result = await withStore(async (store) => {
        if (typeof store.ensureSchema === "function") await store.ensureSchema();
        const audit = await runTenantAudit({ tenantId, actor: principal?.id ?? null, now: now() });
        const recorded =
          typeof store.recordTenantIsolationAudit === "function" ? await store.recordTenantIsolationAudit(audit) : audit;
        return { audit, recorded };
      });
      res.json({
        ok: true,
        schema: COLLAB_METRICS_API_SCHEMA,
        tenantId,
        audit: {
          ...result.audit,
          persisted: {
            saved: true,
            created: Boolean(result.recorded?.created),
            idempotent: Boolean(result.recorded?.idempotent),
            auditId: result.recorded?.auditId ?? result.audit.auditId,
          },
        },
      });
    } catch (err) {
      sendError(res, err);
    }
  }

  app.get("/api/collab-metrics/token-ledger", handleTokenLedgerList);
  app.post("/api/collab-metrics/token-ledger", handleTokenLedgerRecord);
  app.post("/api/collab-metrics/tenant-audit", handleTenantAudit);
  app.get("/api/collab-metrics/compare", handleCompare);
  app.get("/api/collab-metrics/cohorts", handleCohorts);
  app.get("/api/collab-metrics/trend", handleTrend);
  app.get("/api/collab-metrics/catalog", handleCatalog);
  app.get("/api/collab-metrics", handleSnapshot);
}