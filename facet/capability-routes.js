// ── Facet capability loop read face ─────────────────────────────────────────
//
// GET /api/capability/loop?days=7 — one read-only JSON face for the
// verification-driven growth loop (attribution + draft proposals), served by
// the same lib/capability-loop.js the CLI/collector/patrol use. Four postures:
//   readable        → 200 { ok:true, schema, days, since, until, attribution, proposals, ... }
//   unreadable book → 503 { ok:false, error:"capability_loop_unreadable", detail } (no zeroed numbers)
//   anonymous       → 401 { error, loginUrl }
//   unknown method  → express handles
// CORS read is open without credentials, exactly like the tide read faces.
//
// No writes here: drafts stay status="draft" + requiresHumanApproval and are
// approved/applied by a human, never through this read face.

import { readCapabilityLoop } from "../lib/capability-loop.js";

export const CAPABILITY_LOOP_API_SCHEMA = "capability-loop-api/1";
export const CAPABILITY_LOOP_DEFAULT_DAYS = 7;
export const CAPABILITY_LOOP_MAX_DAYS = 90;

export function clampCapabilityLoopDays(raw) {
  const text = String(raw ?? "").trim();
  if (!/^-?\d+$/.test(text)) return CAPABILITY_LOOP_DEFAULT_DAYS;
  const n = Number.parseInt(text, 10);
  return Math.min(CAPABILITY_LOOP_MAX_DAYS, Math.max(1, n));
}

export function registerCapabilityRoutes(
  app,
  { resolveUser, readLoop = readCapabilityLoop, now = () => Date.now(), env = process.env } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerCapabilityRoutes requires resolveUser(req)");
  }
  const corsRead = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-facet-token, x-facet-user");
    res.setHeader("Access-Control-Allow-Credentials", "false");
  };
  app.options("/api/capability/loop", (_req, res) => {
    corsRead(res);
    res.sendStatus(204);
  });
  app.get("/api/capability/loop", (req, res) => {
    corsRead(res);
    res.setHeader("Cache-Control", "no-store");
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const days = clampCapabilityLoopDays(req.query?.days);
    const until = now();
    const since = until - days * 24 * 3600 * 1000;
    try {
      const loop = readLoop({ since, until, env });
      res.json({
        ok: true,
        schema: CAPABILITY_LOOP_API_SCHEMA,
        days,
        since,
        until,
        root: loop.root,
        space: loop.space,
        backend: loop.backend,
        packsDir: loop.packsDir,
        packs: loop.packs,
        skipped: loop.skipped,
        attribution: loop.attribution,
        proposals: loop.proposals,
      });
    } catch (err) {
      res.status(503).json({
        ok: false,
        schema: CAPABILITY_LOOP_API_SCHEMA,
        error: "capability_loop_unreadable",
        detail: String(err?.message ?? err).slice(0, 300),
        days,
        since,
        until,
      });
    }
  });
}