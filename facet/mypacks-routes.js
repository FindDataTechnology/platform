// ── MyPacks read face (openspec: add-facet-pack-dashboard-ia 1.1) ────────────
//
// GET /api/mypacks — a read-only projection of this deployment's installed_packs
// table, same shape as the cell's /api/mypacks (D1: {packs} + manifest) so the
// SPA's MyPacksView and the pack-native dashboard's packRows consume it with
// zero adaptation.
//
// Four states, separated on purpose (D2 — a zero must never stand in for
// "I could not read it"):
//   rows            → ok:true, packs:n
//   readable, empty → ok:true, packs:[]
//   DB not ready    → ok:true, packs:[], store:{ready:false, reason:"store_not_ready"}
//   read throws     → ok:false, error.reason:"installed_packs_unreadable"
//
// Writes are NOT handled here: facet/index.js mounts this route BEFORE its
// app.all("/api/mypacks") 501 stub, so POST/PUT/PATCH/DELETE still fall through
// to INSTALL_IS_A_BASE_SURFACE. HEAD is claimed by the stub first (R1: a HEAD
// must not ride the GET handler as a silent 200 read).

import * as db from "../db.js";

/** Project a listInstalledPacks() result into the read face payload. Pure. */
export function buildMypacksPayload({ packs = [], now = Date.now(), store = null } = {}) {
  return {
    ok: true,
    packs,
    sources: ["installed_packs"],
    sampledAt: now,
    ...(store ? { store } : {}),
  };
}

/**
 * Register GET /api/mypacks. resolveUser is the composed resolver from
 * facet/index.js (proxy/session + localIdentity fallback), so local mode's
 * anonymous request IS owner@local and hosted mode's anonymous is null → 401,
 * the same seam registerTideOverviewRoutes uses (D3).
 *
 * Optional `db` parameter (test seam): production always passes the real
 * db module; tests pass a mock.
 */
export function registerMypacksRoutes(app, { resolveUser, db: dbImpl = db } = {}) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerMypacksRoutes requires resolveUser(req)");
  }

  app.get("/api/mypacks", (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }

    const now = Date.now();

    if (!dbImpl.isDbReady()) {
      res.setHeader("Cache-Control", "no-store");
      res.json(buildMypacksPayload({ packs: [], now, store: { ready: false, reason: "store_not_ready" } }));
      return;
    }

    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(buildMypacksPayload({ packs: dbImpl.listInstalledPacks(), now }));
    } catch (err) {
      // Loud while this face is new (same discipline as tide-overview).
      console.error("[mypacks] read failed:", err?.message ?? err);
      res.status(200).json({
        ok: false,
        error: {
          reason: "installed_packs_unreadable",
          detail: String(err?.message ?? err).slice(0, 200),
        },
        sources: ["installed_packs"],
        sampledAt: now,
      });
    }
  });
}
