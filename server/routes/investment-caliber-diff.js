// server/routes/investment-caliber-diff.js
//
// 投研同一指标两口径并排对比的 REST 面（product-blueprints/investment-research.yaml
// us-inv-caliber-diff）。逻辑都在 lib/investment-caliber-diff.js：
//   POST /api/investment-research/caliber-readings —— 登记口径读数（indicator/caliber/value/source/as_of）
//   GET  /api/investment-research/caliber-readings —— 列出已登记读数（可按 indicator/caliber 过滤）
//   POST /api/investment-research/caliber-diff     —— 并排对比指定指标的对账/快报两口径
//   GET  /api/investment-research/caliber-diff     —— 同上（查询参数 indicator / calibers / left / right）
//        200 { ok:true, schema, indicator, calibers:[{caliber,label,value,source,as_of,...}, ...],
//              delta, delta_abs, delta_pct, delta_definition, missing, missing_message, summary }
//        某口径缺数据时仍 200：该口径 status=missing、value=null、message=「该口径缺报」，
//        comparable:false、delta:null，绝不以零值参与对比；
//        入参非法：400 { ok:false, schema, error:{ code, message } }。
// 对比是纯读取；登记读数按请求执行。

import {
  SCHEMA,
  CaliberDiffValidationError,
  defaultCaliberDiffService,
} from "../../lib/investment-caliber-diff.js";

function sendError(res, err) {
  if (err?.name === "CaliberDiffValidationError" || err instanceof CaliberDiffValidationError) {
    return res.status(400).json({ ok: false, schema: SCHEMA, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    schema: SCHEMA,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerInvestmentCaliberDiffRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerInvestmentCaliberDiffRoutes requires app");
  const service = ctx.caliberDiffService ?? defaultCaliberDiffService;

  app.post("/api/investment-research/caliber-readings", (req, res) => {
    try {
      res.json(service.record(req.body ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/caliber-readings", (req, res) => {
    try {
      res.json(service.readings(req.query ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/investment-research/caliber-diff", (req, res) => {
    try {
      res.json(service.compare(req.body ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/caliber-diff", (req, res) => {
    try {
      const query = req.query ?? {};
      const input = { indicator: query.indicator };
      if (query.calibers !== undefined) input.calibers = query.calibers;
      if (query.left !== undefined || query.right !== undefined) {
        input.left = query.left;
        input.right = query.right;
      }
      res.json(service.compare(input));
    } catch (err) {
      sendError(res, err);
    }
  });

  return service;
}

export default { registerInvestmentCaliberDiffRoutes };