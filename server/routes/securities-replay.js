// server/routes/securities-replay.js
//
// 证券策略确定性重放的 REST 面（product-blueprints/securities-trading.yaml
// us-sec-deterministic-replay）。规则都在 lib/securities-replay.js 的纯逻辑里：
//   POST /api/securities-trading/market-data          —— 写入确定性行情（symbol/timeframe/bars）
//   POST /api/securities-trading/market-data/cleanup  —— 保留期清档（before 之前全部删除）
//   GET  /api/securities-trading/archive              —— 档案摘要
//   POST /api/securities-trading/replay               —— 重放；
//        成功：200 { ok:true, fills:[...], input_digest, result_digest, ... }
//        缺数据：409 { ok:false, error:{ code:"REPLAY_DATA_MISSING", message, missing:[{symbol,timeframe,from,to,missing_bars}] } }
//        缺数据响应不带 fills —— 不产出缺数据的伪完整结果。

import {
  SCHEMA,
  defaultMarketDataArchive,
  replayStrategy,
  coverageReport,
} from "../../lib/securities-replay.js";

function sendError(res, err) {
  if (err?.code === "REPLAY_DATA_MISSING" && Array.isArray(err.missing)) {
    return res.status(409).json({ ok: false, error: err.toJSON() });
  }
  if (err?.name === "ReplayValidationError") {
    return res.status(400).json({ ok: false, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerSecuritiesReplayRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerSecuritiesReplayRoutes requires app");
  const archive = ctx.securitiesReplayArchive ?? defaultMarketDataArchive;

  app.post("/api/securities-trading/market-data", (req, res) => {
    try {
      const result = archive.ingest(req.body ?? {});
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/securities-trading/market-data/cleanup", (req, res) => {
    try {
      const result = archive.cleanup(req.body ?? {});
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/securities-trading/archive", (_req, res) => {
    res.json({ ok: true, schema: SCHEMA, series: archive.summary() });
  });

  // 覆盖检查（诊断用，不执行策略）：缺数据时同样返回 missing 区间。
  app.post("/api/securities-trading/replay/coverage", (req, res) => {
    try {
      res.json({ ok: true, schema: SCHEMA, ...coverageReport(archive, req.body ?? {}) });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/securities-trading/replay", (req, res) => {
    try {
      const result = replayStrategy({ ...(req.body ?? {}), archive });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });
}

export default { registerSecuritiesReplayRoutes };