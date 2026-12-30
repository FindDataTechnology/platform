// ── Facet dashboard catalog read face ───────────────────────────────────────
//
// GET /api/dashboards — the single discovery API for every board the host can
// open (built-in Facet boards + dashboards declared by installed packs).
//
// Four postures stay distinct, exactly like /api/mypacks:
//   readable        → ok:true, dashboards:[built-ins + pack boards]
//   store not ready → ok:true, built-ins only, store:{ready:false, reason}
//   pack read fails → ok:true, built-ins only, error:{reason} (built-ins still usable)
//   anonymous/hosted→ 401 {error, loginUrl}
//
// No writes here: dashboards are declared/installed through the existing pack
// install flow, never through this read face.

import * as db from "../db.js";
import {
  BUILTIN_DASHBOARDS,
  buildDashboardCatalogPayload,
} from "./dashboard-catalog.js";
import {
  createDashboardAuthorizer,
  authorizeWidgets,
} from "./dashboard-rbac.js";
import { dashboardResourceKey, normalizeWidgetAbilityIds } from "../lib/dashboard-rbac.js";

export function platformWorkbenchUrlOverrides(env = process.env) {
  const overrides = {};
  const knowledge = String(env?.FACET_KNOWLEDGE_WORKBENCH_URL || "").trim();
  const memory = String(env?.FACET_MEMORY_WORKBENCH_URL || "").trim();
  const ciyuan = String(env?.FACET_CIYUAN_WORKBENCH_URL || "").trim();
  if (knowledge) overrides.knowledge = knowledge;
  if (memory) overrides.memory = memory;
  if (ciyuan) overrides.ciyuan = ciyuan;
  return overrides;
}

export function registerDashboardRoutes(
  app,
  { resolveUser, db: dbImpl = db, builtins = BUILTIN_DASHBOARDS, rbacStore = null } = {}
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerDashboardRoutes requires resolveUser(req)");
  }
  const authorizer = rbacStore ? createDashboardAuthorizer({ store: rbacStore }) : null;

  function buildPayloadForRequest(req, { packs, store, error } = {}) {
    const payload = buildDashboardCatalogPayload({
      builtins,
      packs: packs ?? [],
      now: Date.now(),
      workspaceUrl: process.env.FACET_PLATFORM_WORKSPACE || undefined,
      workbenchUrls: platformWorkbenchUrlOverrides(process.env),
      ...(store ? { store } : {}),
      ...(error ? { error } : {}),
    });
    if (!authorizer) return payload;
    return authorizer.filterDashboards({
      req,
      resolveUser,
      dashboards: payload.dashboards ?? [],
    }).then((filtered) => ({
      ...payload,
      dashboards: filtered.dashboards,
      rbac: {
        filtered: true,
        omitted: filtered.omitted ?? 0,
        ...(filtered.reason ? { degraded: filtered.reason } : {}),
      },
    }));
  }

  app.get("/api/dashboards", async (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    try {
      if (!dbImpl.isDbReady()) {
        res.json(await buildPayloadForRequest(req, { packs: [], store: { ready: false, reason: "store_not_ready" } }));
        return;
      }
      try {
        const packs = dbImpl.listInstalledPacks();
        res.json(await buildPayloadForRequest(req, { packs }));
      } catch (err) {
        console.error("[dashboards] catalog read failed:", err?.message ?? err);
        res.json(
          await buildPayloadForRequest(req, {
            packs: [],
            error: {
              reason: "installed_packs_unreadable",
              detail: String(err?.message ?? err).slice(0, 200),
            },
          }),
        );
      }
    } catch (err) {
      console.error("[dashboards] rbac filter failed:", err?.message ?? err);
      res.status(503).json({ ok: false, error: "dashboards_rbac_unavailable" });
    }
  });

  // POST /api/dashboards/authorize — dashboard entry gate + per-widget ability
  // execution gate. Dashboard read/call permission NEVER implies widget call.
  app.post("/api/dashboards/authorize", async (req, res) => {
    if (!authorizer) return res.status(503).json({ ok: false, error: "rbac_not_configured" });
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const dashboardKey = String(body.dashboardKey ?? body.dashboard_key ?? body.dashboard?.key ?? "").trim();
    const widgets = normalizeWidgetAbilityIds(body.widgets).slice(0, 100);
    if (!dashboardKey) return res.status(400).json({ ok: false, error: "dashboardKey required" });

    let payload;
    try {
      payload = buildDashboardCatalogPayload({
        builtins,
        packs: dbImpl.isDbReady() ? dbImpl.listInstalledPacks() : [],
        now: Date.now(),
        workspaceUrl: process.env.FACET_PLATFORM_WORKSPACE || undefined,
        workbenchUrls: platformWorkbenchUrlOverrides(process.env),
      });
    } catch (err) {
      return res.status(503).json({ ok: false, error: "dashboard_catalog_unavailable", detail: String(err?.message ?? err).slice(0, 160) });
    }
    const dashboard =
      (payload.dashboards ?? []).find((d) => d.key === dashboardKey || d.id === dashboardKey) ?? null;
    if (!dashboard) return res.status(404).json({ ok: false, error: "dashboard_not_found" });

    const resource = dashboardResourceKey(dashboard);
    const entryGate = await authorizer.authorize({
      req,
      resolveUser,
      action: "call",
      resource,
      dashboard,
      context: { args: { dashboard: dashboardKey, widgets }, resource: { kind: "dashboard", key: dashboard.key } },
      audit: true,
    });
    if (!entryGate.allowed) {
      return res.status(403).json({
        ok: false,
        allowed: false,
        error: "dashboard_forbidden",
        dashboard: { key: dashboard.key, resource, allowed: false, verdict: entryGate.verdict, reason: entryGate.reason },
      });
    }
    const results = await authorizeWidgets({ authorizer, req, resolveUser, widgets, requestId: req.headers?.["x-request-id"] ?? null });
    const denied = results.filter((w) => !w.allowed);
    const ok = denied.length === 0;
    return res.status(ok ? 200 : 403).json({
      ok,
      allowed: ok,
      dashboard: { key: dashboard.key, resource, allowed: true, verdict: entryGate.verdict, reason: entryGate.reason },
      widgets: results,
      deniedWidgets: denied,
    });
  });
}