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
  { resolveUser, db: dbImpl = db, builtins = BUILTIN_DASHBOARDS } = {}
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerDashboardRoutes requires resolveUser(req)");
  }

  app.get("/api/dashboards", (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }

    const now = Date.now();
    const workspaceUrl = process.env.FACET_PLATFORM_WORKSPACE || undefined;
    const workbenchUrls = platformWorkbenchUrlOverrides(process.env);
    res.setHeader("Cache-Control", "no-store");

    if (!dbImpl.isDbReady()) {
      res.json(
        buildDashboardCatalogPayload({
          builtins,
          packs: [],
          now,
          workspaceUrl,
          workbenchUrls,
          store: { ready: false, reason: "store_not_ready" },
        })
      );
      return;
    }

    try {
      const packs = dbImpl.listInstalledPacks();
      res.json(buildDashboardCatalogPayload({ builtins, packs, now, workspaceUrl, workbenchUrls }));
    } catch (err) {
      console.error("[dashboards] catalog read failed:", err?.message ?? err);
      res.json(
        buildDashboardCatalogPayload({
          builtins,
          packs: [],
          now,
          workspaceUrl,
          workbenchUrls,
          error: {
            reason: "installed_packs_unreadable",
            detail: String(err?.message ?? err).slice(0, 200),
          },
        })
      );
    }
  });
}