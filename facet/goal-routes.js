// ── Goal Loop read-only HTTP faces ──────────────────────────────────────────
//
// GET /api/goal/loops?space=<name>&status=<status>
//   List goal summaries (status, pause reason, stats, open round).
// GET /api/goal/loops/:goalId
//   One goal contract + all rounds + stats + deterministic next action.
//
// Read-only and same auth posture as the capability loop face: anonymous 401,
// readable 200, no PG target → 503 (never zeroed fake data), unknown goal 404.

import {
  getGoalView,
  listGoalSummaries,
} from "../lib/goal-loop-controller.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";

export const GOAL_LOOP_API_SCHEMA = "goal-loop-api/1";

const CORS_READ = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  if (err?.code === "GOAL_NOT_FOUND") return 404;
  if (err?.code === "GOAL_LOOP_PG_REQUIRED") return 503;
  return 500;
}

export function registerGoalRoutes(
  app,
  { resolveUser, createStore = () => createGoalLoopStore({ env: process.env }), now = () => Date.now() } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerGoalRoutes requires resolveUser(req)");
  }

  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_READ)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  app.options("/api/goal/loops", optionsHandler);
  app.options("/api/goal/loops/:goalId", optionsHandler);

  const setReadHeaders = (res) => {
    for (const [k, v] of Object.entries(CORS_READ)) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
  };

  app.get("/api/goal/loops", async (req, res) => {
    setReadHeaders(res);
    if (!resolveUser(req)) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const space = typeof req.query?.space === "string" && req.query.space.trim() ? req.query.space.trim() : null;
    const status = typeof req.query?.status === "string" && req.query.status.trim() ? req.query.status.trim() : null;
    let store = null;
    try {
      store = createStore();
      const goals = await listGoalSummaries({ store, space, status });
      res.json({ ok: true, schema: GOAL_LOOP_API_SCHEMA, space, status, count: goals.length, goals });
    } catch (err) {
      res.status(errorStatus(err)).json({
        ok: false,
        error: err?.code ?? "GOAL_LOOP_READ_FAILED",
        message: err?.message ?? String(err),
      });
    } finally {
      try {
        await store?.close?.();
      } catch { /* best-effort close */ }
    }
  });

  app.get("/api/goal/loops/:goalId", async (req, res) => {
    setReadHeaders(res);
    if (!resolveUser(req)) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const goalId = String(req.params?.goalId ?? "").trim();
    if (!goalId) {
      res.status(400).json({ ok: false, error: "GOAL_ID_REQUIRED", message: "goalId 必填" });
      return;
    }
    let store = null;
    try {
      store = createStore();
      const view = await getGoalView({ store, goalId, now });
      res.json({ ok: true, schema: GOAL_LOOP_API_SCHEMA, ...view });
    } catch (err) {
      res.status(errorStatus(err)).json({
        ok: false,
        error: err?.code ?? "GOAL_LOOP_READ_FAILED",
        message: err?.message ?? String(err),
      });
    } finally {
      try {
        await store?.close?.();
      } catch { /* best-effort close */ }
    }
  });
}