// server/routes/investment-alert-delivery-log.js
//
// 投研订阅告警投递回执日志 REST 面（product-blueprints/investment-research.yaml
// us-inv-alert-delivery-log）。规则都在 lib/alert-delivery-log.js：
//   POST /api/investment-research/alerts/trigger          —— 记录触发过的告警并按渠道投递（deliver:false 只登记）
//   POST /api/investment-research/alerts/:alertId/retry   —— 对失败渠道重试；成功后同一告警追加补投记录
//   GET  /api/investment-research/alerts/delivery-log     —— 查投递日志（可按 subscriptionId / alertId 过滤）
//
// 每条日志含触发时间（triggeredAt）、投递时间（deliveredAt，失败为 null）、
// 渠道回执状态（receipt.status/code/reason）与失败原因（failureReason）。
// 路由注册在全局鉴权闸之后（与其它业务写面同规）；本模块只做输入校验与日志读写。

import path from "node:path";
import { storeDir } from "../../paths.js";
import {
  ALERT_DELIVERY_LOG_SCHEMA,
  AlertDeliveryLogError,
  createAlertDeliveryLog,
} from "../../lib/alert-delivery-log.js";

export const ALERT_DELIVERY_LOG_PATH = "/api/investment-research/alerts/delivery-log";
export const ALERT_TRIGGER_PATH = "/api/investment-research/alerts/trigger";
export const ALERT_RETRY_PATH = "/api/investment-research/alerts/:alertId/retry";

export function alertDeliveryLogFile() {
  return path.join(storeDir("data"), "investment-alert-delivery-log.json");
}

function statusFor(err) {
  if (err.code === "ALERT_NOT_FOUND" || err.code === "CHANNEL_NOT_ATTEMPTED") return 404;
  if (err.code === "NO_FAILED_DELIVERY" || err.code === "ALERT_ID_CONFLICT") return 409;
  return 400;
}

function sendError(res, err) {
  if (err instanceof AlertDeliveryLogError) {
    return res.status(statusFor(err)).json({
      ok: false,
      error: { code: err.code, message: err.message },
    });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerInvestmentAlertDeliveryLogRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerInvestmentAlertDeliveryLogRoutes requires app");
  const log = ctx.alertDeliveryLog ?? createAlertDeliveryLog({
    file: ctx.alertDeliveryLogFile ?? alertDeliveryLogFile(),
    deliver: ctx.deliver,
    now: ctx.now ?? Date.now,
  });

  app.post("/api/investment-research/alerts/trigger", async (req, res) => {
    try {
      const body = req.body ?? {};
      const recorded = log.recordAlert(body);
      let entries = [];
      if (body.deliver !== false) {
        const out = await log.deliverAlert({ alertId: recorded.alert.alertId });
        entries = out.entries;
      }
      res.status(recorded.created ? 201 : 200).json({
        ok: true,
        schema: ALERT_DELIVERY_LOG_SCHEMA,
        created: recorded.created,
        alert: recorded.alert,
        entries,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/investment-research/alerts/:alertId/retry", async (req, res) => {
    try {
      const alertId = req.params?.alertId;
      const out = await log.retryAlert({
        alertId,
        channel: req.body?.channel ?? null,
      });
      res.json({
        ok: true,
        schema: ALERT_DELIVERY_LOG_SCHEMA,
        alert: out.alert,
        entries: out.entries,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/alerts/delivery-log", (req, res) => {
    try {
      const query = req.query ?? {};
      const out = log.getLog({
        subscriptionId: query.subscriptionId ?? query.subscription_id ?? null,
        alertId: query.alertId ?? query.alert_id ?? null,
        limit: query.limit ?? null,
      });
      res.json({ ok: true, ...out });
    } catch (err) {
      sendError(res, err);
    }
  });
}

export default { registerInvestmentAlertDeliveryLogRoutes };