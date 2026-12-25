// ── Facet toolkit catalog read face ────────────────────────────────────────
//
// GET /api/toolkits — every named toolkit declared by installed packs
// (`manifest.toolkits[]`, one pack can declare several). Same auth/store
// postures as /api/mypacks and /api/dashboards:
//   readable        → ok:true, toolkits:[...]
//   store not ready → ok:true, toolkits:[], store:{ready:false, reason}
//   read fails      → ok:true, toolkits:[], error:{reason, detail}
//   anonymous       → 401 {error, loginUrl}

import * as db from "../db.js";
import { buildToolkitCatalogPayload } from "./toolkit-catalog.js";

export function registerToolkitRoutes(app, { resolveUser, db: dbImpl = db } = {}) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerToolkitRoutes requires resolveUser(req)");
  }

  app.get("/api/toolkits", (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const now = Date.now();
    const workspaceUrl = process.env.FACET_PLATFORM_WORKSPACE || undefined;
    res.setHeader("Cache-Control", "no-store");

    if (!dbImpl.isDbReady()) {
      res.json(
        buildToolkitCatalogPayload({
          packs: [],
          now,
          workspaceUrl,
          store: { ready: false, reason: "store_not_ready" },
        })
      );
      return;
    }
    try {
      const packs = dbImpl.listInstalledPacks();
      res.json(buildToolkitCatalogPayload({ packs, now, workspaceUrl }));
    } catch (err) {
      console.error("[toolkits] catalog read failed:", err?.message ?? err);
      res.json(
        buildToolkitCatalogPayload({
          packs: [],
          now,
          workspaceUrl,
          error: {
            reason: "installed_packs_unreadable",
            detail: String(err?.message ?? err).slice(0, 200),
          },
        })
      );
    }
  });
}
