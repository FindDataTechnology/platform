// server/routes/investment-dashboard-caliber.js
//
// 投研看板读数与 fd-daas-mcp 系列取数同口径的 REST 面
// （product-blueprints/investment-research.yaml us-inv-dashboard-caliber）：
//   POST /api/investment-research/dashboard/refresh
//        body { series:[...alerts_list_series 系列], latest?:[{indicator,source,rows:[{date,value}]}],
//               refreshed_at? }
//        200 { ok:true, schema, refreshed_at, refresh_date, total, count, filters, readings:[...],
//              kpi:{metrics:[{key,label,value,hint:"刷新时间 <latest_date>",source}]},
//              grid:{widgets:[{id,title,data:{...reading}}]} }
//        每条 reading 带 source（如 astock）、latest_date、refresh_time（= latest_date）、
//        value/value_date（来自 alerts_get_series_latest 最新行，未给则 null）、source_label。
//   GET  /api/investment-research/dashboard?indicator=&source=
//        按指标/来源筛选看板（FilterBar values），返回同上的视图（readings/kpi/grid/filters）。
//   POST /api/investment-research/dashboard/calibrate
//        body { series:[...最新 alerts_list_series 系列] }
//        200 { ok:true, schema, calibrated_at, checked, matched, mismatched, all_match,
//              mismatches:[{series_key, reasons:[...]}], points:[{series_key, indicator, source,
//              dashboard_latest_date, dashboard_refresh_time, series_latest_date, match}] }
//   GET  /api/investment-research/dashboard/calibration
//        读回最近一次校准结果。
// 未 refresh 就读看板/校准：400 { ok:false, error:{ code:"DASHBOARD_NOT_BUILT" } }；
// 入参非法：400 具名 error.code（INVALID_SERIES / INVALID_READINGS / INVALID_FILTER / INVALID_REFRESHED_AT）。

import {
  SCHEMA,
  DashboardCaliberValidationError,
  defaultDashboardCaliberService,
} from "../../lib/investment-dashboard-caliber.js";

function sendError(res, err) {
  if (err?.name === "DashboardCaliberValidationError" || err instanceof DashboardCaliberValidationError) {
    return res.status(400).json({ ok: false, schema: SCHEMA, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    schema: SCHEMA,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerInvestmentDashboardCaliberRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerInvestmentDashboardCaliberRoutes requires app");
  const service = ctx.dashboardCaliberService ?? defaultDashboardCaliberService;

  app.post("/api/investment-research/dashboard/refresh", (req, res) => {
    try {
      res.json(service.refresh(req.body ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/dashboard", (req, res) => {
    try {
      const query = req.query ?? {};
      const input = {};
      if (query.indicator !== undefined) input.indicator = query.indicator;
      if (query.source !== undefined) input.source = query.source;
      res.json(service.dashboard(input));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/investment-research/dashboard/calibrate", (req, res) => {
    try {
      res.json(service.calibrate(req.body ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/dashboard/calibration", (_req, res) => {
    try {
      res.json(service.calibration());
    } catch (err) {
      sendError(res, err);
    }
  });

  return service;
}

export default { registerInvestmentDashboardCaliberRoutes };