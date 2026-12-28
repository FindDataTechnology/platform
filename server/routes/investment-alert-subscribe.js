// server/routes/investment-alert-subscribe.js
//
// 投研数据系列告警订阅的 REST 面（product-blueprints/investment-research.yaml
// us-inv-alert-subscribe）：
//   POST /api/investment-research/alert-subscriptions          —— 对指定系列建订阅，返回 subscription_id
//   GET  /api/investment-research/alert-subscriptions          —— 列出订阅
//   GET  /api/investment-research/alert-subscriptions/status   —— 读回每个订阅系列的当前告警状态
//   POST /api/investment-research/alert-subscriptions/evaluate —— 评估一条系列观测；规则命中触发推送
//        200 { ok:true, schema, evaluated, triggered, suppressed, results:[{ subscription_id, triggered,
//              trigger:{id, series:{indicator,source}, ...}, notification:{message, ledger, delivery} }] }
//        入参非法：400 { ok:false, error:{ code, message } }
// 状态读取只读；订阅创建/评估按请求执行，评估命中时账本先行、再经统一渠道投递。

import {
  SCHEMA,
  AlertSubscribeValidationError,
  defaultAlertSubscriptionService,
} from "../../lib/investment-alert-subscribe.js";

function sendError(res, err) {
  if (err?.name === "AlertSubscribeValidationError" || err instanceof AlertSubscribeValidationError) {
    return res.status(400).json({ ok: false, schema: SCHEMA, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    schema: SCHEMA,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerInvestmentAlertSubscribeRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerInvestmentAlertSubscribeRoutes requires app");
  const service = ctx.alertSubscriptionService ?? defaultAlertSubscriptionService;

  app.post("/api/investment-research/alert-subscriptions", (req, res) => {
    try {
      res.json(service.subscribe(req.body ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/alert-subscriptions", (_req, res) => {
    try {
      res.json(service.list());
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/alert-subscriptions/status", (req, res) => {
    try {
      res.json(service.status(req.query ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/investment-research/alert-subscriptions/evaluate", async (req, res) => {
    try {
      res.json(await service.evaluate(req.body ?? {}));
    } catch (err) {
      sendError(res, err);
    }
  });

  return service;
}

export default { registerInvestmentAlertSubscribeRoutes };
