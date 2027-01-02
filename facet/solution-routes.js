// Solution projection API (read-only domain details + install state + ops read model).
//
// Reads domain data from the SPA build artifact at WEB_DIST/domains.json (or a
// runtime-mounted DOMAINS_CATALOG_FILE, shared with platform).
// Install state queries the facet's packs DB for active subscriptions.
// `/api/solutions/:id/ops` is the generic solution-ops read model: it combines
// pack-declared toolkits/dashboards from the latest published pack versions
// (packs schema) with a runtime-mounted per-domain ops config (upstream ops
// report + public probes). Nothing here is domain-specific; education is only
// data in solution-ops.json.

import fs from "node:fs";
import path from "node:path";
import { Router } from "express";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { readDomainsCatalogText, resolveDomainsCatalogCandidates } from "../lib/domains-catalog.js";
import { normalizeToolkits } from "../lib/pack-toolkit-spec.js";
import { buildSolutionAbilities, buildAbilityCatalog, hydrateDomainsPayload } from "./domain-abilities.js";
import { findDashboardDeclaration, normalizeDashboardDeclarations } from "../lib/pack-dashboard-spec.js";
import { dashboardAssetHeaders, resolveDashboardAssetPath } from "./pack-dashboard-routes.js";
import { createDashboardAuthorizer } from "./dashboard-rbac.js";
import { dashboardGroupsAllow, dashboardResourceKey, requiredGroupsOf } from "../lib/dashboard-rbac.js";

export const SOLUTION_OPS_ENV = "SOLUTION_OPS_FILE";
export const DEFAULT_SOLUTION_OPS_FILE = "/etc/solution-ops/solution-ops.json";

// Read per request: DOMAINS_CATALOG_FILE (runtime mount) overrides the bundled
// dist file, so catalog edits take effect without restarting FACET.
function loadCatalogData(fallbackFile) {
  const catalog = readDomainsCatalogText({ fallbackFile });
  if (!catalog?.data || !Array.isArray(catalog.data.domains)) return null;
  return catalog.data;
}

function loadDomains(fallbackFile) {
  const data = loadCatalogData(fallbackFile);
  if (!data) return [];
  // Canonical source: top-level abilityCatalog + domainBindings. Legacy
  // domain.abilities[] (when no canonical fields exist) is preserved as-is.
  return hydrateDomainsPayload(data);
}

function findDomain(domains, id) {
  return domains.find((d) => d.id === id) ?? null;
}

function parseJson(value) {
  if (!value) return null;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return null;
  }
}

/** Read the per-domain runtime ops config file; absent/invalid ⇒ null. */
export function readSolutionOpsConfig(
  domainId,
  { file = process.env[SOLUTION_OPS_ENV] || DEFAULT_SOLUTION_OPS_FILE } = {},
) {
  if (!file) return null;
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf-8"));
    const entry = doc?.domains?.[domainId];
    if (!entry || typeof entry !== "object") return null;
    return entry;
  } catch {
    return null;
  }
}

/** Latest published pack row for a domain binding (public/unlisted preferred). */
function latestPackBy(packsDb, { packId, name }) {
  if (!packsDb) return null;
  const sql = packId
    ? `SELECT p.id AS pack_id, pv.name AS name, pv.version AS version, pv.manifest AS manifest,
              p.visibility AS visibility, p.unlisted AS unlisted
         FROM pack_versions pv JOIN packs p ON p.id = pv.pack_id
        WHERE p.id = ?
        ORDER BY pv.published_at DESC, pv.version DESC LIMIT 1`
    : `SELECT p.id AS pack_id, pv.name AS name, pv.version AS version, pv.manifest AS manifest,
              p.visibility AS visibility, p.unlisted AS unlisted
         FROM pack_versions pv JOIN packs p ON p.id = pv.pack_id
        WHERE pv.name = ?
        ORDER BY CASE WHEN p.visibility = 'public' THEN 0 ELSE 1 END,
                 COALESCE(p.unlisted, 0) ASC,
                 pv.published_at DESC, pv.version DESC LIMIT 1`;
  try {
    const row = packsDb.prepare(sql).get(packId || name);
    if (!row) return null;
    return {
      packId: String(row.pack_id),
      name: String(row.name),
      version: row.version == null ? null : Number(row.version),
      visibility: row.visibility ?? null,
      unlisted: row.unlisted == null ? null : Number(row.unlisted),
      manifest: parseJson(row.manifest),
    };
  } catch {
    return null;
  }
}

/** Resolve latest pack rows for the domain's backing bindings/names. */
export function lookupDomainPacks(domain, packsDb) {
  const seen = new Set();
  const out = [];
  const push = (row) => {
    if (!row || seen.has(row.packId)) return;
    seen.add(row.packId);
    out.push(row);
  };
  const bindings = Array.isArray(domain?.backing?.packBindings) ? domain.backing.packBindings : [];
  for (const binding of bindings) {
    if (binding?.packId) push(latestPackBy(packsDb, { packId: binding.packId }));
    else if (binding?.displayName || binding?.name) {
      push(latestPackBy(packsDb, { name: binding.displayName || binding.name }));
    }
  }
  for (const name of Array.isArray(domain?.backing?.packs) ? domain.backing.packs : []) {
    push(latestPackBy(packsDb, { name }));
  }
  return out;
}

/**
 * Latest published public (and not unlisted) pack row for every public pack.
 * Mirrors the public catalog admission rule (visibility=public, unlisted=0)
 * and uses one window query instead of N+1 lookups. Used by the unique-asset
 * inventory; callers may cache the result briefly.
 */
export function lookupAllPublicLatestPacks(packsDb) {
  if (!packsDb) return [];
  const sql = `SELECT pack_id, name, version, manifest, visibility, unlisted FROM (
      SELECT p.id AS pack_id, pv.name AS name, pv.version AS version, pv.manifest AS manifest,
             p.visibility AS visibility, p.unlisted AS unlisted,
             ROW_NUMBER() OVER (PARTITION BY p.id ORDER BY pv.published_at DESC, pv.version DESC) AS rn
        FROM pack_versions pv JOIN packs p ON p.id = pv.pack_id
       WHERE p.visibility = 'public' AND COALESCE(p.unlisted, 0) = 0
    ) latest WHERE rn = 1`;
  try {
    return packsDb.prepare(sql).all().map((row) => ({
      packId: String(row.pack_id),
      name: String(row.name),
      version: row.version == null ? null : Number(row.version),
      visibility: row.visibility ?? null,
      unlisted: row.unlisted == null ? null : Number(row.unlisted),
      manifest: parseJson(row.manifest) ?? {},
    }));
  } catch {
    return [];
  }
}

/** Project toolkit/dashboard declarations from pack manifests; no secrets/URLs. */
export function projectPackCapabilities(packRows = [], { domainId = "" } = {}) {
  const toolkits = [];
  const dashboards = [];
  const packs = [];
  for (const row of packRows) {
    const manifest = row?.manifest || {};
    const tks = normalizeToolkits(manifest);
    const decls = normalizeDashboardDeclarations(manifest);
    for (const tk of tks) {
      toolkits.push({
        packId: row.packId,
        packName: row.name,
        version: row.version,
        ...tk,
      });
    }
    for (const decl of decls) {
      const section = decl.section || {};
      // Published-pack hosting: the domain solution page opens the board even
      // when the pack is not materialized into this standalone FACET (install
      // is a 壹座 surface). The route serves only files carried inline in the
      // latest published manifest, under the same sandbox CSP.
      const href = domainId
        ? `/api/solutions/${encodeURIComponent(domainId)}/pack-dashboard/${encodeURIComponent(row.packId)}/${encodeURIComponent(decl.id)}/`
        : decl.legacy
          ? `/api/pack-dashboard/${encodeURIComponent(row.packId)}/`
          : `/api/pack-dashboard/${encodeURIComponent(row.packId)}/${encodeURIComponent(decl.id)}/`;
      dashboards.push({
        packId: row.packId,
        packName: row.name,
        version: row.version,
        id: decl.id,
        legacy: decl.legacy === true,
        title: typeof section.title === "string" && section.title.trim()
          ? section.title.trim()
          : (row.name || decl.id),
        height: Number.isInteger(section.height) ? section.height : null,
        href,
      });
    }
    packs.push({
      packId: row.packId,
      name: row.name,
      version: row.version,
      visibility: row.visibility ?? null,
      toolkits: tks.map((t) => t.id),
      dashboards: decls.map((d) => d.id),
    });
  }
  return { packs, toolkits, dashboards };
}

/**
 * Resolve one asset of a published pack's declared dashboard from the inline
 * `files` map carried in its manifest. Mirrors the installed-pack host rules:
 * only declared files within the declared assetsDir, dotfiles/.. refused, and
 * the exact same sandbox headers (opaque origin, CORS *).
 */
export function resolvePublishedDashboardAsset({ manifest, dashboardId = null, urlPath = "" } = {}) {
  const decl = findDashboardDeclaration(manifest, dashboardId || null);
  if (!decl) return { ok: false, status: 404, code: "dashboard_undeclared" };
  const section = decl.section || {};
  const files = section.files && typeof section.files === "object" && !Array.isArray(section.files)
    ? section.files
    : null;
  if (!files) return { ok: false, status: 404, code: "dashboard_files_missing" };
  const raw = typeof urlPath === "string" ? urlPath.replace(/^\/+/, "") : "";
  const assetsDir = typeof section.assetsDir === "string" ? section.assetsDir.replace(/\/+$/, "") : "";
  const mapped = !raw
    ? section.entry
    : assetsDir && (raw === assetsDir || raw.startsWith(`${assetsDir}/`))
      ? raw
      : assetsDir ? `${assetsDir}/${raw}` : raw;
  const resolved = resolveDashboardAssetPath({
    urlPath: mapped,
    assetsDir: section.assetsDir,
    entry: section.entry,
  });
  if (!resolved.ok) return resolved;
  if (!Object.hasOwn(files, resolved.path)) {
    return { ok: false, status: 404, code: "dashboard_not_found" };
  }
  const body = files[resolved.path];
  if (typeof body !== "string") return { ok: false, status: 404, code: "dashboard_not_found" };
  return {
    ok: true,
    path: resolved.path,
    rel: resolved.rel,
    body,
    headers: dashboardAssetHeaders(resolved.path),
  };
}

async function fetchJson(url, { timeoutMs = 15000, fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    const text = await res.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: `HTTP ${res.status}`, body };
    }
    return { ok: true, status: res.status, body };
  } catch (err) {
    return { ok: false, status: null, error: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function runProbes(probes = [], { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const list = Array.isArray(probes) ? probes : [];
  return Promise.all(
    list.map(async (probe) => {
      const started = Date.now();
      const expected = Array.isArray(probe.expectStatus)
        ? probe.expectStatus.map(Number)
        : [Number(probe.expectStatus ?? 200)];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(probe.timeoutMs || timeoutMs));
      try {
        const res = await fetchImpl(probe.url, { method: "GET", signal: controller.signal });
        return {
          id: probe.id || probe.label || probe.url,
          label: probe.label || probe.id || probe.url,
          url: probe.url,
          expectedStatus: expected,
          httpStatus: res.status,
          ok: expected.includes(res.status),
          latencyMs: Date.now() - started,
        };
      } catch (err) {
        return {
          id: probe.id || probe.label || probe.url,
          label: probe.label || probe.id || probe.url,
          url: probe.url,
          expectedStatus: expected,
          httpStatus: null,
          ok: false,
          latencyMs: Date.now() - started,
          error: String(err?.message || err),
        };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

/**
 * Derive an honest operability evaluation when a domain has no domain-owned
 * ops upstream yet: public probes + declared capabilities are facts FACET can
 * observe on every request. This is NOT a domain business-quality verdict, so
 * it is labelled `source: "derived:operability"` and never replaces a real
 * upstream report. Opt-in via config.deriveEvaluation so unconfigured domains
 * still report evaluation.available=false instead of inferred green.
 */
function buildDerivedOperability({ probes = [], projected, now = Date.now(), checks: requestedChecks = null } = {}) {
  const iso = new Date(now).toISOString();
  const probeTotal = probes.length;
  const probeOk = probes.filter((p) => p.ok === true).length;
  const requested = Array.isArray(requestedChecks) && requestedChecks.length > 0
    ? requestedChecks.filter((id) => typeof id === "string" && id)
    : null;
  const available = {};
  if (probeTotal > 0 || (requested && requested.includes("public_surfaces"))) {
    available.public_surfaces = {
      id: "public_surfaces",
      label: "公开入口 / MCP 探针",
      ok: probeTotal > 0 && probeOk === probeTotal,
      detail: probeTotal > 0 ? `${probeOk}/${probeTotal} 达预期 HTTP 状态` : "未配置公开探针",
    };
  }
  const packCount = projected.packs.length;
  const toolkitCount = projected.toolkits.length;
  const dashboardCount = projected.dashboards.length;
  available.backing_pack = {
    id: "backing_pack",
    label: "领域绑定 pack 可解析",
    ok: packCount > 0,
    detail: packCount > 0 ? `${packCount} 个已发布 pack` : "未绑定可用 pack",
  };
  available.toolkit = {
    id: "toolkit",
    label: "已声明 toolkit",
    ok: toolkitCount > 0,
    detail: toolkitCount > 0 ? `${toolkitCount} 个工具包` : "未声明 toolkits[]",
  };
  available.dashboard = {
    id: "dashboard",
    label: "已声明业务看板",
    ok: dashboardCount > 0,
    detail: dashboardCount > 0 ? `${dashboardCount} 个看板` : "未声明 dashboards[]",
  };
  const defaultOrder = ["public_surfaces", "backing_pack", "toolkit", "dashboard"];
  const order = requested ? requested : defaultOrder;
  let checks = order.map((id) => available[id]).filter(Boolean);
  // Unknown ids never collapse to an empty 0/0 pass: fall back to the default suite.
  if (checks.length === 0) checks = defaultOrder.map((id) => available[id]).filter(Boolean);
  const toolkitRequired = checks.some((c) => c.id === "toolkit");
  const dashboardRequired = checks.some((c) => c.id === "dashboard");
  const passed = checks.filter((c) => c.ok === true).length;
  const allOk = passed === checks.length;
  const status = allOk ? "pass" : "fail";
  const source = "derived:operability";
  const evaluation = {
    available: true,
    status,
    source,
    summary: `${passed}/${checks.length} 项可操作性检查通过（公开探针 × 套件能力声明，非领域业务质量指标）`,
    generated_at: iso,
    checks,
    ...(requested ? { scope: requested.slice() } : {}),
  };
  const monitoring = {
    available: true,
    status,
    source,
    signals: checks.map((c) => ({ id: c.id, label: c.label, ok: c.ok, detail: c.detail })),
  };
  const metrics = [
    {
      id: "toolkits_total",
      label: "已声明工具包",
      value: toolkitCount,
      status: toolkitCount > 0 || !toolkitRequired ? "pass" : "fail",
      threshold: toolkitRequired ? "≥ 1 个 toolkit 声明" : "该域不强制要求 toolkit（仅展示声明数）",
      source: "solution-ops derived",
    },
    {
      id: "dashboards_total",
      label: "已声明业务看板",
      value: dashboardCount,
      status: dashboardCount > 0 || !dashboardRequired ? "pass" : "fail",
      threshold: dashboardRequired ? "≥ 1 个 dashboard 声明" : "该域不强制要求 dashboard（仅展示声明数）",
      source: "solution-ops derived",
    },
    {
      id: "backing_packs_total",
      label: "领域绑定套件",
      value: packCount,
      status: packCount > 0 ? "pass" : "fail",
      threshold: "≥ 1 个已发布 pack",
      source: "solution-ops derived",
    },
    {
      id: "evaluation_checks_passed",
      label: "可操作性评估通过项",
      value: `${passed}/${checks.length}`,
      status: allOk ? "pass" : status,
      threshold: "全部启用的可操作性检查通过",
      source: "solution-ops derived",
    },
  ];
  return { evaluation, monitoring, metrics };
}

/**
 * Older domain ops upstreams expose monitoring as `{health, graph, policy, usage}`
 * without a top-level status/signals envelope. Derive an honest envelope from
 * explicit health booleans/problem arrays only; never invent a status when the
 * upstream gives no machine-checkable signal.
 */
function normalizeUpstreamMonitoring(monitoring) {
  if (!monitoring || typeof monitoring !== "object" || Array.isArray(monitoring)) return monitoring;
  if (monitoring.status || Array.isArray(monitoring.signals)) return monitoring;
  const health = monitoring.health;
  if (!health || typeof health !== "object" || Array.isArray(health)) return monitoring;
  const signals = [];
  for (const [key, value] of Object.entries(health)) {
    if (typeof value === "boolean") {
      signals.push({ id: key, label: key, ok: value, detail: value ? "正常" : "异常" });
    } else if (Array.isArray(value) && /problems?$/i.test(key)) {
      signals.push({
        id: key,
        label: key,
        ok: value.length === 0,
        detail: value.length === 0 ? "无问题" : `${value.length} 项问题`,
      });
    }
  }
  if (signals.length === 0) return monitoring;
  return {
    ...monitoring,
    available: monitoring.available !== false,
    status: signals.every((s) => s.ok === true) ? "pass" : "fail",
    signals,
    source: monitoring.source ? `${monitoring.source}+health-normalized` : "upstream:health-normalized",
  };
}

/**
 * Build the generic solution-ops payload (pure over inputs; exported for tests).
 * `packRows` come from lookupDomainPacks; `config` from solution-ops.json.
 */
export async function buildSolutionOps({
  domainId,
  packRows = [],
  config = null,
  fetchImpl = fetch,
  now = Date.now(),
} = {}) {
  const projected = projectPackCapabilities(packRows, { domainId });
  // Run upstream ops fetch and public probes concurrently: a cold cluster egress
  // can take 3-5s per TLS handshake, and sequential awaits made the route exceed
  // the old 3.5s/4s timeouts under startup load. A freshly restarted pod still
  // saw qicai TLS handshakes take 8-11s on the first request (2026-12-26 prod),
  // so default to 15s (override with config.timeoutMs) and let the dashboard's
  // 60s auto-refresh recover any remaining transient failure.
  const opsTimeoutMs = Number(config?.timeoutMs) > 0 ? Math.min(Number(config.timeoutMs), 30000) : 15000;
  const [upstreamResult, probes] = await Promise.all([
    config?.opsUrl ? fetchJson(config.opsUrl, { fetchImpl, timeoutMs: opsTimeoutMs }) : Promise.resolve(null),
    config?.probes?.length ? runProbes(config.probes, { fetchImpl, timeoutMs: opsTimeoutMs }) : Promise.resolve([]),
  ]);
  const upstream = upstreamResult?.ok && upstreamResult.body ? upstreamResult.body : null;
  const upstreamError = config?.opsUrl
    ? (upstream ? null : upstreamResult?.error || "upstream_unavailable")
    : "no_ops_url_configured";
  const derived = !upstream && !config?.opsUrl && config?.deriveEvaluation === true
    ? buildDerivedOperability({ probes, projected, now, checks: config?.deriveChecks || null })
    : null;
  const evaluation = upstream?.evaluation || derived?.evaluation || {
    available: false,
    reason: upstreamError,
  };
  const monitoring = normalizeUpstreamMonitoring(upstream?.monitoring) || derived?.monitoring || {
    available: false,
    reason: upstreamError,
  };
  const metrics = Array.isArray(upstream?.metrics)
    ? [...upstream.metrics]
    : derived?.metrics
      ? [...derived.metrics]
      : [];
  if (probes.length > 0) {
    const okCount = probes.filter((p) => p.ok).length;
    metrics.unshift({
      id: "service_probes",
      label: "公开入口探针",
      value: `${okCount}/${probes.length} 可达`,
      status: okCount === probes.length ? "pass" : "fail",
      threshold: "全部配置探针达到预期 HTTP 状态",
      source: "solution-ops probes",
    });
  }
  const available = Boolean(config || packRows.length > 0);
  return {
    schema: "solution-ops/v1",
    domain: domainId,
    generated_at: new Date(now).toISOString(),
    available,
    ...(available ? {} : { reason: "no_solution_ops_declared" }),
    packs: projected.packs,
    toolkits: projected.toolkits,
    dashboards: projected.dashboards,
    evaluation,
    monitoring,
    metrics,
    probes,
    upstream: config?.opsUrl
      ? {
          url: config.opsUrl,
          ok: Boolean(upstream),
          status: upstreamResult?.status ?? null,
          error: upstreamError,
          generated_at: upstream?.generated_at ?? null,
        }
      : derived
        ? {
            url: derived.evaluation.source,
            ok: true,
            status: null,
            error: null,
            generated_at: derived.evaluation.generated_at,
            derived: true,
          }
        : null,
  };
}

/**
 * Mount `/api/solutions*` on an express app.
 *
 * @param {import("express").Express} app
 * @param {object} opts
 * @param {(req: any) => ({email: string, groups?: string[]} | null)} opts.resolveUser
 * @param {string} opts.dataRoot  FACET_DATA_ROOT (packs.db lives here)
 * @param {string} [opts.webDist] FACET_WEB_DIST (the built SPA dir holding domains.json)
 */
export function registerSolutionRoutes(app, { resolveUser, dataRoot, webDist, rbacStore = null }) {
  const dashboardAuthorizer = rbacStore ? createDashboardAuthorizer({ store: rbacStore, channel: "facet-solution-dashboard" }) : null;
  const router = Router();

  // Fallback is the bundled FACET SPA file; a DOMAINS_CATALOG_FILE runtime
  // mount (shared with platform) takes precedence and is re-read per request.
  const fallbackFile = path.join(webDist || path.join(dataRoot, "web", "dist"), "domains.json");
  const domains = loadDomains(fallbackFile);

  let packsDb = null;
  try {
    packsDb = openFacetDatabase({ file: path.join(dataRoot, "packs.db"), label: "packs" }).db;
  } catch {
    packsDb = null;
  }
  let allPublicPacksCache = null;
  const allPublicPackRows = () => {
    if (allPublicPacksCache && Date.now() - allPublicPacksCache.at < 15000) return allPublicPacksCache.rows;
    const rows = lookupAllPublicLatestPacks(packsDb);
    allPublicPacksCache = { at: Date.now(), rows };
    return rows;
  };

  // ── GET /api/solutions/:id/ops ─────────────────────────────────────────────
  // Public read model (CORS * so pack dashboards in sandboxed iframe can read
  // it): pack-declared toolkits/dashboards + configured upstream ops report
  // (evaluation + monitoring) + live public probes. No credentials/learner data.
  const opsCache = new Map();
  router.get("/:id/ops", async (req, res) => {
    const domain = findDomain(loadDomains(fallbackFile), req.params.id);
    if (!domain) {
      return res.status(404).json({ error: "domain not found" });
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=15");
    res.setHeader("X-Content-Type-Options", "nosniff");

    const cacheKey = domain.id;
    const cached = opsCache.get(cacheKey);
    if (!req.query?.refresh && cached && Date.now() - cached.at < 15_000) {
      return res.json(cached.payload);
    }
    try {
      const config = readSolutionOpsConfig(domain.id);
      const packRows = lookupDomainPacks(domain, packsDb);
      const payload = await buildSolutionOps({ domainId: domain.id, packRows, config });
      opsCache.set(cacheKey, { at: Date.now(), payload });
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        schema: "solution-ops/v1",
        domain: domain.id,
        available: false,
        error: String(err?.message || err).slice(0, 200),
      });
    }
  });

  // ── GET /api/solutions/:id/pack-dashboard/:packId/:dashboardId/* ────────────
  // Anonymous hosting for dashboards declared by a domain-bound pack's latest
  // published manifest (`dashboards[].files`). Works without installing the pack
  // on this standalone FACET; bytes are restricted to declared assets under the
  // declared assetsDir and served with the same `sandbox allow-scripts` CSP.
  const publishedDashboardHandler = async (req, res) => {
    try {
      const domain = findDomain(loadDomains(fallbackFile), req.params.id);
      if (!domain) return res.status(404).end();
      const packId = String(req.params.packId ?? "");
      const dashboardId = String(req.params.dashboardId ?? "") || null;
      const row = lookupDomainPacks(domain, packsDb).find((p) => p.packId === packId);
      if (!row) return res.status(404).end();
      const decl = findDashboardDeclaration(row.manifest, dashboardId);
      if (!decl) return res.status(404).end();
      const requiredGroups = requiredGroupsOf(decl.section ?? {});
      const dashboardEntry = {
        key: decl.legacy ? `pack:${packId}` : `pack:${packId}:${decl.id}`,
        requiredGroups,
      };
      const user = typeof resolveUser === "function" ? resolveUser(req) : null;
      if (requiredGroups.length > 0) {
        if (!user || !dashboardGroupsAllow(dashboardEntry, user)) {
          return res.status(403).json({ ok: false, error: "dashboard_forbidden", reason: "required_groups_not_met" });
        }
      }
      if (dashboardAuthorizer && user) {
        const gate = await dashboardAuthorizer.authorize({
          req, resolveUser,
          action: "read",
          resource: dashboardResourceKey(dashboardEntry),
          dashboard: dashboardEntry,
          audit: true,
        });
        if (!gate.allowed) return res.status(403).json({ ok: false, error: "dashboard_forbidden", reason: gate.reason });
      }
      const asset = resolvePublishedDashboardAsset({
        manifest: row.manifest,
        dashboardId,
        urlPath: req.params?.[0] ?? "",
      });
      if (!asset.ok) return res.status(asset.status).end();
      for (const [name, value] of Object.entries(asset.headers)) res.setHeader(name, value);
      res.status(200).end(Buffer.from(asset.body, "utf8"));
    } catch {
      res.status(500).end();
    }
  };
  router.get("/:id/pack-dashboard/:packId/:dashboardId", publishedDashboardHandler);
  router.get("/:id/pack-dashboard/:packId/:dashboardId/*", publishedDashboardHandler);

  // ── GET /api/solutions/:id/abilities ───────────────────────────────────────
  // Managed ability-layer read model: normalized abilities + a live integrity
  // report against the latest manifests of the domain's bound packs.
  router.get("/:id/abilities", (req, res) => {
    const domain = findDomain(loadDomains(fallbackFile), req.params.id);
    if (!domain) {
      return res.status(404).json({ error: "domain not found" });
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=15");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const packRows = lookupDomainPacks(domain, packsDb);
      res.json(buildSolutionAbilities(domain, packRows));
    } catch (err) {
      res.status(500).json({
        schema: "solution-abilities/v1",
        domain: domain.id,
        ok: false,
        error: String(err?.message || err).slice(0, 200),
      });
    }
  });

  // ── GET /api/solutions/:id ──────────────────────────────────────────────────
  // Anonymous read: returns domain detail by id from domains.json.
  router.get("/:id", (req, res) => {
    const domain = findDomain(loadDomains(fallbackFile), req.params.id);
    if (!domain) {
      return res.status(404).json({ error: "domain not found" });
    }
    res.json(domain);
  });

  // ── GET /api/solutions/:id/install-state ───────────────────────────────────
  // Requires login. Returns subscription status for each packBinding.
  router.get("/:id/install-state", (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    }

    const domain = findDomain(loadDomains(fallbackFile), req.params.id);
    if (!domain) {
      return res.status(404).json({ error: "domain not found" });
    }

    const bindings = domain.backing?.packBindings ?? [];
    if (!bindings.length) {
      return res.json({ domains: [] });
    }

    if (!packsDb) {
      // DB not available — return all unsubscribed
      return res.json({
        domains: bindings.map((b) => ({ packId: b.packId, subscribed: false })),
      });
    }

    const email = user.email;
    const stmt = packsDb.prepare(
      `SELECT pack_id FROM subscriptions WHERE email = ? AND unsubscribed_at IS NULL`
    );
    const rows = stmt.all(email);
    const subscribedPackIds = new Set(rows.map((r) => r.pack_id));

    res.json({
      domains: bindings.map((b) => ({
        packId: b.packId,
        subscribed: subscribedPackIds.has(b.packId),
      })),
    });
  });

  // ── GET /api/solutions/:id/evidence ────────────────────────────────────────
  // Placeholder until run-domain provides a stable run id.
  router.get("/:id/evidence", (_req, res) => {
    res.json({
      available: false,
      reason: "no stable run id provider yet",
    });
  });

  // ── GET /api/ability-catalog ───────────────────────────────────────────────
  // Cross-domain ability catalog: same managed report as /api/solutions/:id/abilities,
  // aggregated across every domain that authors an ability layer.
  const readCoverageDispositions = () => {
    try {
      const file = path.join(webDist || path.join(dataRoot, "web", "dist"), "ability-coverage.json");
      const doc = JSON.parse(fs.readFileSync(file, "utf-8"));
      return doc && typeof doc === "object" ? doc : null;
    } catch {
      return null;
    }
  };

  // 首页与看板会并发拉这份 660KB 的目录，而它每次请求都要读整份 domains.json、
  // hydrate 出全部能力、再建 74 条能力视图。输入指纹（catalog 文件 + 覆盖声明
  // 文件的 size/mtime）不变时在 15s 内复用同一份响应——与下面 Cache-Control:
  // max-age=15 同口径，改过的目录文件仍会立刻被下一次请求读进来。
  const ABILITY_CATALOG_TTL_MS = Number(process.env.FACET_ABILITY_CATALOG_TTL_MS || 15000) || 0;
  const catalogResponseMemo = { at: 0, stamp: "", payload: null };
  const catalogInputStamp = () => {
    const parts = resolveDomainsCatalogCandidates({ env: process.env, fallbackFile }).map((file) => {
      try {
        const st = fs.statSync(file);
        return `${file}|${st.size}|${st.mtimeMs}`;
      } catch {
        return `${file}|-`;
      }
    });
    try {
      const st = fs.statSync(path.join(webDist || path.join(dataRoot, "web", "dist"), "ability-coverage.json"));
      parts.push(`coverage|${st.size}|${st.mtimeMs}`);
    } catch {
      parts.push("coverage|-");
    }
    return parts.join(";");
  };

  const buildCatalogResponse = () => {
    const stamp = catalogInputStamp();
    const now = Date.now();
    if (
      ABILITY_CATALOG_TTL_MS > 0 &&
      catalogResponseMemo.payload &&
      catalogResponseMemo.stamp === stamp &&
      now - catalogResponseMemo.at < ABILITY_CATALOG_TTL_MS
    ) {
      return catalogResponseMemo.payload;
    }
    const data = loadCatalogData(fallbackFile);
    const domains = data ? hydrateDomainsPayload(data) : [];
    const packRowsByDomainId = new Map();
    for (const domain of domains) {
      if (Array.isArray(domain?.abilities) && domain.abilities.length > 0) {
        packRowsByDomainId.set(domain.id, lookupDomainPacks(domain, packsDb));
      }
    }
    const payload = buildAbilityCatalog(domains, packRowsByDomainId, new Date(), {
      abilityCatalog: Array.isArray(data?.abilityCatalog) ? data.abilityCatalog : undefined,
      domainBindings: Array.isArray(data?.domainBindings) ? data.domainBindings : undefined,
      allPackRows: allPublicPackRows(),
      coverageDispositions: readCoverageDispositions(),
    });
    catalogResponseMemo.at = now;
    catalogResponseMemo.stamp = stamp;
    catalogResponseMemo.payload = payload;
    return payload;
  };

  app.get("/api/ability-catalog", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=15");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      res.json(buildCatalogResponse());
    } catch (err) {
      res.status(500).json({
        schema: "ability-catalog/v1",
        ok: false,
        error: String(err?.message || err).slice(0, 200),
      });
    }
  });

  // ── GET /api/ability-inventory ─────────────────────────────────────────────
  // Unique-asset inventory (packs/skills/toolkits/MCP/dashboards) plus the
  // ability binding summary. Distinct from /api/ability-catalog's domain view.
  app.get("/api/ability-inventory", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=15");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const catalog = buildCatalogResponse();
      res.json({
        ...(catalog.inventory ?? { schema: "ability-inventory/v1", generated_at: new Date().toISOString() }),
        summary: catalog.summary,
        abilityCatalog: catalog.abilities,
        bindings: catalog.bindings,
      });
    } catch (err) {
      res.status(500).json({
        schema: "ability-inventory/v1",
        ok: false,
        error: String(err?.message || err).slice(0, 200),
      });
    }
  });

  app.use("/api/solutions", router);
  return { domainsCount: domains.length };
}