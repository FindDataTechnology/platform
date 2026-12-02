// server/routes/environments.js — read-only environment pool surface
// (openspec: virtualized-agent-environments, tasks 1.2 / 2.5).
//
// Exposes the pool read face (per-user shadow + near-cap alerts) for an ops
// console. It is read-only and FAIL-CLOSED: without a wired `environmentPool`
// context it answers 503 rather than fabricating an empty pool (an empty pool
// would read as "all good" — the exact "unknown as pass" defect).

import { readPoolFace } from "../../lib/environment-read-face.js";

export function registerEnvironmentRoutes(ctx) {
  const { app, environmentPool } = ctx;

  app.get("/api/environments/pool", (_req, res) => {
    if (!environmentPool) {
      return res.status(503).json({ error: "environment pool not wired on this deployment" });
    }
    const face = readPoolFace({
      registry: environmentPool.registry ?? null,
      storeDb: environmentPool.storeDb ?? null,
      isHot: environmentPool.isHot ?? (() => false),
      poolOf: environmentPool.poolOf ?? (() => ({})),
    });
    return res.json(face);
  });
}
