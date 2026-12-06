// ── 工作台读面路由（agent-fleet-workbench-dashboard §3） ─────────────────────
//
// `GET /api/workbench` — 只读。沿用 facet 既有的 resolveUser 语义：
// 有身份要求时匿名返回 401，与 `/api/fleets/*` 一致。
//
// 只读是硬约束（spec: fleet-work-visibility「只读」）：本路由不写任何表。

import { buildWorkbenchView } from "../server/workbench/index.js";

/**
 * @param {import("express").Express} app
 * @param {{resolveUser: Function, fleetDb: object|null}} ctx
 */
export function registerWorkbenchRoute(app, { resolveUser, fleetDb } = {}) {
  app.get("/api/workbench", (req, res) => {
    try {
      const user = typeof resolveUser === "function" ? resolveUser(req) : null;
      if (!user) return res.status(401).json({ error: "Authentication required" });

      if (!fleetDb) {
        // 读面不可用不是「没有波次」——必须区分，否则会误读成「一切正常」。
        return res.status(503).json({
          error: "workbench_unavailable",
          detail: "fleet database not initialised",
        });
      }

      const view = buildWorkbenchView(fleetDb, { now: Date.now() });
      res.json(view);
    } catch (err) {
      console.error("[workbench] read error:", err?.message);
      res.status(500).json({ error: "workbench_read_failed" });
    }
  });
}