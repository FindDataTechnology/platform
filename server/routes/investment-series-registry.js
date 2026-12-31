// server/routes/investment-series-registry.js
//
// 投研数据系列登记册的 REST 面（product-blueprints/investment-research.yaml
// us-inv-series-registry）。逻辑都在 lib/investment-series-registry.js：
//   POST /api/investment-research/series-registry/register
//        body 单条系列或 { series:[...] }；每条必填 indicator/name、caliber_description
//        （口径说明）、frequency（更新频率）、source（来源）、last_updated（最后更新时间）；
//        可选 source_status（active|stopped）与 stale_after_days。
//        200 { ok:true, schema, registered_at, received, registered, updated, total, series:[...] }
//   GET  /api/investment-research/series-registry?q=&source=&frequency=&status=&as_of=
//        浏览登记册：每条列出 name、caliber_description、frequency(+frequency_label)、source、
//        last_updated、status、status_label、stale、on_shelf；q 为关键词过滤（多词 AND）。
//        来源停更或超过 stale_after_days 未更新的系列标 status=source_stopped、
//        status_label=「来源停更」、on_shelf=false，不出现在 status=active 的结果里。
//        200 { ok:true, schema, as_of, total, count, active_count, stale_count, filter, series:[...] }
// 入参非法：400 { ok:false, schema, error:{ code, message, field? } }。

import {
  SCHEMA,
  SeriesRegistryValidationError,
  defaultSeriesRegistryService,
} from "../../lib/investment-series-registry.js";

function sendError(res, err) {
  if (err?.name === "SeriesRegistryValidationError" || err instanceof SeriesRegistryValidationError) {
    return res.status(400).json({ ok: false, schema: SCHEMA, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    schema: SCHEMA,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerInvestmentSeriesRegistryRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerInvestmentSeriesRegistryRoutes requires app");
  const service = ctx.seriesRegistryService ?? defaultSeriesRegistryService;

  app.post("/api/investment-research/series-registry/register", (req, res) => {
    try {
      res.json(service.register(req.body ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/series-registry", (req, res) => {
    try {
      const query = req.query ?? {};
      const input = {};
      if (query.q !== undefined) input.q = query.q;
      if (query.keyword !== undefined) input.keyword = query.keyword;
      if (query.source !== undefined) input.source = query.source;
      if (query.frequency !== undefined) input.frequency = query.frequency;
      if (query.status !== undefined) input.status = query.status;
      if (query.as_of !== undefined) input.as_of = query.as_of;
      res.json(service.browse(input));
    } catch (err) {
      sendError(res, err);
    }
  });

  return service;
}

export default { registerInvestmentSeriesRegistryRoutes };