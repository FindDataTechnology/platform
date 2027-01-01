// Read-only HTTP faces for AI execution plans (execution-plan/1).
// GET /api/execution-plans
// GET /api/execution-plans/:planId

import { summarizeExecutionPlan, planSchedule } from "../lib/execution-plan.js";
import { listExecutionPlanRecords, readExecutionPlanRecord } from "../lib/execution-plan-store.js";

export const EXECUTION_PLAN_API_SCHEMA = "execution-plan-api/1";

const CORS_READ = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function errorStatus(err) {
  if (err?.code === "PLAN_NOT_FOUND") return 404;
  if (err?.code === "PLAN_ID_INVALID") return 400;
  if (err?.code === "PLAN_RECORD_CORRUPT") return 500;
  return 500;
}

export function registerExecutionPlanRoutes(app, { resolveUser, storeDir = null } = {}) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerExecutionPlanRoutes requires resolveUser(req)");
  }
  const dirOf = () => storeDir || null;
  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_READ)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  app.options("/api/execution-plans", optionsHandler);
  app.options("/api/execution-plans/:planId", optionsHandler);
  const setReadHeaders = (res) => {
    for (const [k, v] of Object.entries(CORS_READ)) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
  };

  app.get("/api/execution-plans", (req, res) => {
    setReadHeaders(res);
    if (!resolveUser(req)) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    try {
      const records = listExecutionPlanRecords({ dir: dirOf() });
      const plans = records.map((r) => ({
        ...summarizeExecutionPlan(r.plan),
        applied: r.applied ? { waveId: r.applied.waveId, appliedAt: r.applied.appliedAt } : null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
      res.json({ ok: true, schema: EXECUTION_PLAN_API_SCHEMA, count: plans.length, plans });
    } catch (err) {
      res.status(errorStatus(err)).json({
        ok: false,
        error: err?.code ?? "EXECUTION_PLAN_READ_FAILED",
        message: err?.message ?? String(err),
      });
    }
  });

  app.get("/api/execution-plans/:planId", (req, res) => {
    setReadHeaders(res);
    if (!resolveUser(req)) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    const planId = String(req.params?.planId ?? "").trim();
    if (!planId) {
      res.status(400).json({ ok: false, error: "PLAN_ID_REQUIRED", message: "planId required" });
      return;
    }
    try {
      const record = readExecutionPlanRecord(planId, { dir: dirOf() });
      if (!record) {
        res.status(404).json({ ok: false, error: "PLAN_NOT_FOUND", message: `execution plan not found: ${planId}` });
        return;
      }
      res.json({
        ok: true,
        schema: EXECUTION_PLAN_API_SCHEMA,
        planId,
        plan: record.plan,
        summary: summarizeExecutionPlan(record.plan),
        schedule: planSchedule(record.plan),
        applied: record.applied ?? null,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    } catch (err) {
      res.status(errorStatus(err)).json({
        ok: false,
        error: err?.code ?? "EXECUTION_PLAN_READ_FAILED",
        message: err?.message ?? String(err),
      });
    }
  });
}

export default { registerExecutionPlanRoutes };