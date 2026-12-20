// server/routes/environments.js — read-only environment pool surface
// (openspec: virtualized-agent-environments, tasks 1.2 / 2.5).
//
// Exposes the pool read face (per-user shadow + near-cap alerts). Read-only and
// FAIL-CLOSED twice:
//   • no wired `environmentPool`        → 503 (never fabricate an empty = "all good" pool)
//   • `authorize(req)` returns false    → 403 (owner emails + footprints are
//                                          not public; the gateway passes an admin gate)
import { readPoolFace } from "../../lib/environment-read-face.js";

export function registerEnvironmentRoutes(ctx) {
  const { app, environmentPool, authorize } = ctx;

  app.get("/api/environments/pool", (req, res) => {
    if (typeof authorize === "function" && !authorize(req)) {
      return res.status(403).json({ error: "admin required" });
    }
    if (!environmentPool) {
      return res.status(503).json({ error: "environment pool not wired on this deployment" });
    }
    const face = readPoolFace({
      registry: environmentPool.registry ?? null,
      storeDb: environmentPool.storeDb ?? null,
      ledgerDb: environmentPool.ledgerDb ?? null,
      isHot: environmentPool.isHot ?? (() => false),
      poolOf: environmentPool.poolOf ?? (() => ({})),
    });
    return res.json(face);
  });
}
