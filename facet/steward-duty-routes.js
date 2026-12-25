// ── 主理人值守台只读 HTTP 面 ─────────────────────────────────────────────────
//
// GET /api/steward-duty/overview?limit=12
//   聚合 ~/.facet/data/steward-duty/reports/*.json、共享 facet work 里的
//   30 分钟值守卡、主理人收件箱的未结升级。只读，不写报告、不推进卡、不 ack。
//
// Same auth posture as /api/goal/loops: authenticated 200, anonymous 401.
// Local posture resolves the local owner without a login, so the sandboxed
// pack dashboard can read it from the same 127.0.0.1 host.

import os from "node:os";
import {
  buildStewardDutyOverview,
  DEFAULT_RECENT_REPORTS,
  STEWARD_DUTY_OVERVIEW_SCHEMA,
} from "../lib/steward-duty-overview.js";

export const STEWARD_DUTY_OVERVIEW_ROUTE = "/api/steward-duty/overview";

const CORS_READ = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function parseLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_RECENT_REPORTS;
  return Math.min(50, Math.trunc(n));
}

export function registerStewardDutyRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    home = os.homedir(),
    now = () => Date.now(),
    buildOverview = buildStewardDutyOverview,
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerStewardDutyRoutes requires resolveUser(req)");
  }

  const setHeaders = (res) => {
    for (const [k, v] of Object.entries(CORS_READ)) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
  };

  app.options(STEWARD_DUTY_OVERVIEW_ROUTE, (_req, res) => {
    setHeaders(res);
    res.sendStatus(204);
  });

  app.get(STEWARD_DUTY_OVERVIEW_ROUTE, async (req, res) => {
    setHeaders(res);
    if (!resolveUser(req)) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const recentLimit = parseLimit(req.query?.limit);
      const overview = await buildOverview({ env, home, now: now(), recentLimit });
      res.json({ ...overview, schema: STEWARD_DUTY_OVERVIEW_SCHEMA });
    } catch (err) {
      res.status(500).json({
        ok: false,
        schema: STEWARD_DUTY_OVERVIEW_SCHEMA,
        error: err?.code ?? "STEWARD_DUTY_OVERVIEW_FAILED",
        message: String(err?.message ?? err).slice(0, 300),
      });
    }
  });
}