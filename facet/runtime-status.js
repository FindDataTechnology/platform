// ── Local FACET runtime read face ───────────────────────────────────────────
//
// Read-only projection of ~/.facet/runtime (release manager state, leases,
// disk watermark, manager self-update state, recent structured events) for
// both humans (/runtime dashboard) and agents (/api/runtime/status JSON).
//
// Only mounted when the service runs through facet-service.mjs, which injects
// FACET_RUNTIME_DIR. A hosted/plain source deployment has no runtime dir and
// gets 404 rather than exposing local filesystem details.

import { runtimeStatus } from "../scripts/facet-runtime.mjs";

export function buildRuntimeStatus({ runtimeDir, env = process.env, config = null } = {}) {
  const dir = runtimeDir || env.FACET_RUNTIME_DIR;
  if (!dir) {
    const err = new Error("runtime status unavailable: FACET_RUNTIME_DIR is not set");
    err.code = "FACET_RUNTIME_UNAVAILABLE";
    throw err;
  }
  return runtimeStatus({ runtimeDir: dir, config });
}

export function registerRuntimeRoutes(app, { env = process.env } = {}) {
  app.get("/api/runtime/status", (_req, res) => {
    if (!env.FACET_RUNTIME_DIR) {
      return res.status(404).json({ ok: false, error: "runtime status unavailable (not running under the local runtime wrapper)" });
    }
    try {
      return res.json(buildRuntimeStatus({ runtimeDir: env.FACET_RUNTIME_DIR, env }));
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });
}