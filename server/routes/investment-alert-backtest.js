// server/routes/investment-alert-backtest.js
//
// 投研告警规则历史回放的 REST 面（product-blueprints/investment-research.yaml
// us-inv-alert-backtest）。规则都在 lib/investment-alert-backtest.js 的纯逻辑里：
//   POST /api/investment-research/alert-history              —— 写入历史观测点（indicator/source/points）
//   POST /api/investment-research/alert-history/remove-range —— 删除区间（模拟历史缺口）
//   POST /api/investment-research/alert-history/cleanup      —— 保留期清档（before 之前全部删除）
//   GET  /api/investment-research/alert-history              —— 档案摘要
//   POST /api/investment-research/alert-backtest/coverage    —— 覆盖检查（不评估规则）
//   POST /api/investment-research/alert-backtest             —— 回放规则；
//        200 { ok:true, trigger_count, trigger_count_label, count_note, triggers:[{ts,summary,...}],
//              complete, missing:[...], missing_summary, notifications_sent:0, ... }
//        缺失数据时仍 200（triggers 按现有数据回放），但 complete:false、missing 逐条列缺失区间、
//        trigger_count_label 带「基于不完整数据」，绝不冒充完整回放；
//        入参非法：400 { ok:false, error:{ code, message } }。
// 回放只读历史档案，不调用任何通知/投递/账本路径 —— 不产生真实告警通知。

import {
  SCHEMA,
  AlertBacktestValidationError,
  defaultAlertHistoryArchive,
  coverageReport,
  replayAlertRule,
} from "../../lib/investment-alert-backtest.js";

function sendError(res, err) {
  if (err?.name === "AlertBacktestValidationError" || err instanceof AlertBacktestValidationError) {
    return res.status(400).json({ ok: false, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerInvestmentAlertBacktestRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerInvestmentAlertBacktestRoutes requires app");
  const archive = ctx.alertHistoryArchive ?? defaultAlertHistoryArchive;

  app.post("/api/investment-research/alert-history", (req, res) => {
    try {
      const result = archive.ingest(req.body ?? {});
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/investment-research/alert-history/remove-range", (req, res) => {
    try {
      const result = archive.removeRange(req.body ?? {});
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/investment-research/alert-history/cleanup", (req, res) => {
    try {
      const result = archive.cleanup(req.body ?? {});
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/investment-research/alert-history", (_req, res) => {
    res.json({ ok: true, schema: SCHEMA, series: archive.summary() });
  });

  app.post("/api/investment-research/alert-backtest/coverage", (req, res) => {
    try {
      res.json(coverageReport({ archive, ...(req.body ?? {}) }));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/investment-research/alert-backtest", (req, res) => {
    try {
      res.json(replayAlertRule({ archive, ...(req.body ?? {}) }));
    } catch (err) {
      sendError(res, err);
    }
  });
}

export default { registerInvestmentAlertBacktestRoutes };