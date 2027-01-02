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
import { DASHBOARD_ACTIONS } from "../lib/rbac-decision.js";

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

  // 一次 /api/dashboards 要把 27 份看板 spec（内置板 + 每块板的 widget 与数据源）
  // 全量重建一遍。这份目录与"谁在看"无关，只有已装包会改它，所以按包签名记忆
  // 一小段时间，让连点、并发与页面重新挂载共用同一次构建。
  const CATALOG_BUILD_TTL_MS = Number(process.env.FACET_DASHBOARD_CATALOG_TTL_MS || 10000) || 0;
  const catalogMemo = { at: 0, key: "", payload: null };
  const packsSignature = (packs) =>
    (packs ?? [])
      .map((p) => `${p?.id ?? p?.packId ?? p?.pack_id ?? ""}@${p?.version ?? ""}#${p?.installedAt ?? p?.installed_at ?? ""}`)
      .join(",");

  function buildBasePayload(packs, extra = {}) {
    return buildDashboardCatalogPayload({
      builtins,
      packs: packs ?? [],
      now: Date.now(),
      workspaceUrl: process.env.FACET_PLATFORM_WORKSPACE || undefined,
      workbenchUrls: platformWorkbenchUrlOverrides(process.env),
      ...extra,
    });
  }

  function basePayloadFor(packs) {
    const key = packsSignature(packs);
    const now = Date.now();
    if (CATALOG_BUILD_TTL_MS > 0 && catalogMemo.payload && catalogMemo.key === key && now - catalogMemo.at < CATALOG_BUILD_TTL_MS) {
      return catalogMemo.payload;
    }
    const payload = buildBasePayload(packs);
    catalogMemo.at = Date.now();
    catalogMemo.key = key;
    catalogMemo.payload = payload;
    return payload;
  }

  function buildPayloadForRequest(req, { packs, store, error } = {}) {
    const payload = store || error ? buildBasePayload(packs ?? [], { ...(store ? { store } : {}), ...(error ? { error } : {}) }) : basePayloadFor(packs ?? []);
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

  function catalogForCurrentStore() {
    if (!dbImpl.isDbReady()) return buildBasePayload([]);
    return basePayloadFor(dbImpl.listInstalledPacks());
  }

  // 开机就把这份目录构建一次（不占请求路径），首个页面挂载直接命中记忆。
  const warmTimer = setTimeout(() => {
    try {
      catalogForCurrentStore();
    } catch {
      // 预热失败不影响任何请求：真实请求会自己重建。
    }
  }, 0);
  if (typeof warmTimer?.unref === "function") warmTimer.unref();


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
      payload = catalogForCurrentStore();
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

  // POST /api/dashboards/actions — 看板动作闸（bind-ability-to-dashboard）。
  // body: { dashboardKey, action: "read"|"run"|"update_self"|"publish"|"evaluate", widgets? }
  // 五个动作映射成 dashboard.<verb>，统一走 lib/rbac-decision.js 的 evaluate()
  // （deny 优先、未知 fail-closed、策略不缓存）。拒绝 403 带 decisionId——
  // 它对应 rbac_decisions 里刚落的那一行；未知动作不在这里拦，交给 evaluate 拒并留痕。
  app.post("/api/dashboards/actions", async (req, res) => {
    if (!authorizer) return res.status(503).json({ ok: false, error: "rbac_not_configured" });
    const user = resolveUser(req);
    if (!user) return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const dashboardKey = String(body.dashboardKey ?? body.dashboard_key ?? "").trim();
    if (!dashboardKey) return res.status(400).json({ ok: false, error: "dashboardKey required" });
    const rawAction = String(body.action ?? "read").trim() || "read";
    const verb = rawAction.startsWith("dashboard.") ? rawAction.slice("dashboard.".length) : rawAction;
    const action = `dashboard.${verb}`;
    const known = DASHBOARD_ACTIONS.includes(action);

    let dashboard = null;
    try {
      const payload = catalogForCurrentStore();
      dashboard = (payload.dashboards ?? []).find((d) => d.key === dashboardKey || d.id === dashboardKey) ?? null;
    } catch {
      dashboard = null;
    }
    const resource = dashboard ? dashboardResourceKey(dashboard) : `dashboard:${dashboardKey}`;

    const gate = await authorizer.authorize({
      req,
      resolveUser,
      action,
      resource,
      dashboard,
      context: { args: { dashboard: dashboardKey }, resource: { kind: "dashboard", key: dashboardKey } },
      audit: true,
    });
    if (!gate.allowed) {
      return res.status(403).json({
        ok: false,
        allowed: false,
        error: known ? "dashboard_action_forbidden" : "unknown_action",
        dashboardKey,
        action,
        verdict: gate.verdict,
        reason: gate.reason,
        decisionId: gate.decisionId ?? null,
      });
    }
    if (verb === "run") {
      const widgets = normalizeWidgetAbilityIds(body.widgets).slice(0, 100);
      if (widgets.length > 0) {
        const results = await authorizeWidgets({
          authorizer,
          req,
          resolveUser,
          widgets,
          requestId: req.headers?.["x-request-id"] ?? null,
        });
        const denied = results.filter((w) => !w.allowed);
        if (denied.length > 0) {
          return res.status(403).json({
            ok: false,
            allowed: false,
            error: "widget_forbidden",
            dashboardKey,
            action,
            widgets: results,
            deniedWidgets: denied,
          });
        }
      }
    }
    return res.json({
      ok: true,
      allowed: true,
      dashboardKey,
      action,
      verdict: gate.verdict,
      decisionId: gate.decisionId ?? null,
    });
  });
}