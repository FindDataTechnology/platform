// Cluster monitoring (agent-cluster-platform).
//
// Honest-surface rewrite 2026-10-21: this file previously also served
// /api/monitoring/providers (hardcoded fabricated provider metrics) and
// /api/monitoring/tasks (constant zeros); the provider endpoint is deleted
// (no real data source exists behind it) and /tasks now reads the live task
// engine. Every number served here is computed from real state.

import { getClusterDatabase } from "./clusters-db.js";
import * as engine from "../../task-engine.js";
import { healthSnapshot } from "../health-snapshot.js";
import { secretMatches } from "../auth.js";

const clusterDb = getClusterDatabase();

const bearerOf = (header) => {
  const raw = String(header || "");
  return raw.startsWith("Bearer ") ? raw.slice(7) : "";
};

export function createMonitoringRoutes(app) {
  // GET /api/monitoring/report-rejections — posts whose reports were refused by
  // the flood gate inside the rolling window (fix-fleet-report-delivery 3.1).
  // Without this, a post can be silently muzzled for hours: the refusal only
  // ever appeared as a 429 in a tool result the model saw, and the ledger kept
  // an empty row that read like "the post stopped reporting". Honest surface:
  // only posts that were actually refused appear — no zero-padded rows.
  app.get("/api/monitoring/report-rejections", (req, res) => {
    try {
      const stats =
        typeof req.app?.locals?.reportRejectionStats === "function"
          ? req.app.locals.reportRejectionStats()
          : { total: 0, byMember: {} };
      res.json({
        ...stats,
        byMember: Object.entries(stats.byMember ?? {})
          .map(([memberId, v]) => ({ memberId, count: v.count, lastAt: v.lastAt }))
          .sort((a, b) => b.count - a.count),
      });
    } catch (err) {
      console.error("[monitoring] report-rejections handler error:", err?.message || err);
      if (!res.headersSent) res.status(500).json({ error: err?.message || "internal error" });
    }
  });

  // GET /api/monitoring/clusters - cluster metrics from clusters.db
  app.get("/api/monitoring/clusters", (_req, res) => {
    try {
      const clusters = clusterDb.listAll().map((cluster) => ({
        id: cluster.id,
        name: cluster.name,
        status: cluster.status,
        agentCount: cluster.agents.length,
        totalExecutions: cluster.totalExecutions,
        totalTokensUsed: cluster.totalTokensUsed,
        tokensPerExecution:
          cluster.totalExecutions > 0
            ? Math.floor(cluster.totalTokensUsed / cluster.totalExecutions)
            : 0,
        lastUsedAt: cluster.lastUsedAt,
        createdAt: cluster.createdAt,
      }));

      const totalExecutions = clusters.reduce((sum, c) => sum + c.totalExecutions, 0);
      const totalTokens = clusters.reduce((sum, c) => sum + c.totalTokensUsed, 0);

      res.json({
        summary: {
          totalClusters: clusters.length,
          activeClusters: clusters.filter((c) => c.status === "ready").length,
          totalExecutions,
          totalTokens,
          averageTokensPerExecution: totalExecutions > 0 ? Math.floor(totalTokens / totalExecutions) : 0,
        },
        clusters: clusters.sort((a, b) => b.lastUsedAt - a.lastUsedAt),
      });
    } catch (err) {
      console.error("[cluster] handler error:", err);
      if (!res.headersSent) res.status(500).json({ error: err.message || "internal error" });
    }
  });

  // GET /api/monitoring/tasks - task metrics from the live task engine
  // (cluster tasks included; clusterName/agentCount ride the client shape).
  app.get("/api/monitoring/tasks", (_req, res) => {
    try {
      const tasks = engine.listTasks();
      const byState = (pred) => tasks.filter(pred).length;
      res.json({
        summary: {
          totalTasks: tasks.length,
          activeTasks: byState((t) => t.state === "running" || t.state === "queued"),
          clusterTasks: byState((t) => t.target?.type === "cluster" || t.clusterId != null),
          pausedTasks: byState((t) => t.paused),
        },
        tasks: tasks.slice(0, 50).map((t) => ({
          id: t.id,
          type: t.type,
          status: t.status,
          state: t.state,
          paused: t.paused,
          clusterId: t.clusterId ?? null,
          clusterName: t.clusterName ?? null,
          agentCount: t.agentCount ?? null,
          lastRun: t.lastRun,
          nextRun: t.nextRun,
        })),
      });
    } catch (err) {
      console.error("[cluster] handler error:", err);
      if (!res.headersSent) res.status(500).json({ error: err.message || "internal error" });
    }
  });

  // GET /api/ops/mcp-declaration-drift — machine reader for the wake drift
  // face (surface-mcp-declaration-drift). `/api/ops/` is exempt from the
  // session gate and this route authenticates itself with the existing
  // PACK_USAGE_TOKEN (same convention as /api/ops/pack-usage): an operations
  // CronJob has no browser session, and a monitoring read must not open the
  // whole /api/monitoring/health payload to an anonymous caller. Only the
  // drift fields cross this boundary — no memory, clusters or uptime.
  app.get("/api/ops/mcp-declaration-drift", (req, res) => {
    const token = process.env.PACK_USAGE_TOKEN?.trim();
    if (!token) return res.status(503).json({ error: "drift read surface not configured" });
    if (!secretMatches(bearerOf(req.headers.authorization), token)) {
      return res.status(401).json({ error: "ops credential required" });
    }
    const wake = typeof req.app?.locals?.wakeMetrics === "function" ? req.app.locals.wakeMetrics() : null;
    res.json({
      at: wake?.at ?? null,
      mcpUnregistered: wake?.mcpUnregistered ?? null,
      mcpUnregisteredKnown: wake?.mcpUnregisteredKnown ?? null,
      mcpUnregisteredAmbiguous: wake?.mcpUnregisteredAmbiguous ?? null,
      mcpDeclaredCount: wake?.mcpDeclaredCount ?? null,
      mcpRegisteredCount: wake?.mcpRegisteredCount ?? null,
    });
  });

  // GET /api/monitoring/health - process + cluster-store health
  //
  // retire-orphan-platform-state 4.3: this used to hardcode `status: "healthy"`,
  // so a cluster store that could not be read (wrong DB file / empty store /
  // reader that degraded to a snapshot) still answered healthy with zeros. The
  // verdict now comes from healthSnapshot(): unreadable source ⇒ `degraded` +
  // the reason, and `clusters: null` instead of a fabricated 0.
  app.get("/api/monitoring/health", (_req, res) => {
    try {
      const body = healthSnapshot({
        readClusters: () => ({ total: clusterDb.count(), active: clusterDb.countActive() }),
        uptime: process.uptime(),
        memory: {
          used: Math.round((process.memoryUsage().heapUsed / 1024 / 1024) * 100) / 100 + "MB",
          total: Math.round((process.memoryUsage().heapTotal / 1024 / 1024) * 100) / 100 + "MB",
        },
        // Wired by server.js; absent in tests that build the route standalone.
        wake: typeof _req.app?.locals?.wakeMetrics === "function" ? _req.app.locals.wakeMetrics() : null,
      });
      if (body.degraded) console.error("[monitoring] health degraded:", body.degraded.join("; "));
      res.json(body);
    } catch (err) {
      console.error("[cluster] handler error:", err);
      if (!res.headersSent) res.status(500).json({ error: err.message || "internal error" });
    }
  });
}
