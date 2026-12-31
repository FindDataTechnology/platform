// server/routes/securities-limit-orders.js
//
// 证券限价单挂单/改单/撤单 REST 面（product-blueprints/securities-trading.yaml
// us-sec-limit-order）。规则都在 lib/securities-limit-order.js 的纯逻辑里：
//   POST /api/securities-trading/paper/limit-orders                    —— 提交限价单（冻结资金/持仓）
//   GET  /api/securities-trading/paper/limit-orders                    —— 查挂单列表（status/open/symbol/side 过滤）
//   GET  /api/securities-trading/paper/limit-orders/journal            —— 账本流水（含 CANCEL 释放记录）
//   GET  /api/securities-trading/paper/limit-orders/summary            —— 账户摘要（现金/冻结/可用/持仓/订单分布）
//   GET  /api/securities-trading/paper/limit-orders/:orderId           —— 按订单号查状态
//   POST /api/securities-trading/paper/limit-orders/:orderId/amend     —— 改价/改量（返回旧/新状态对照）
//   POST /api/securities-trading/paper/limit-orders/:orderId/cancel    —— 撤单（释放冻结并记账）
//   POST /api/securities-trading/paper/quotes                          —— 确定性行情 + 撮合挂单
//   GET  /api/securities-trading/paper/quotes                          —— 确定性行情历史
//
// 错单不静默成功：不存在的订单号返回 404 + ORDER_NOT_FOUND（「订单不存在」）；
// 终态订单改/撤返回 409 + ORDER_NOT_OPEN；其余业务拒绝（余额不足/持仓不足/标的不可交易/
// 数量不合规）返回 422 且带明确 error.code，不改动账户/订单/流水。

import {
  SCHEMA,
  LimitOrderError,
  defaultPaperLimitOrderLedger,
} from "../../lib/securities-limit-order.js";

const BUSINESS_REJECTIONS = new Set([
  "INSUFFICIENT_CASH",
  "INSUFFICIENT_POSITION",
  "SYMBOL_NOT_TRADABLE",
  "INVALID_QUANTITY",
  "MISSING_QUANTITY",
]);
const CONFLICTS = new Set(["ORDER_NOT_OPEN", "DUPLICATE_ORDER_ID", "QUOTE_CONFLICT", "QUOTE_OUT_OF_ORDER"]);

function sendError(res, err) {
  if (err?.name === "LimitOrderError") {
    let status = 400;
    if (err.code === "ORDER_NOT_FOUND") status = 404;
    else if (BUSINESS_REJECTIONS.has(err.code)) status = 422;
    else if (CONFLICTS.has(err.code)) status = 409;
    return res.status(status).json({ ok: false, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerSecuritiesLimitOrderRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerSecuritiesLimitOrderRoutes requires app");
  const ledger = ctx.securitiesLimitLedger ?? defaultPaperLimitOrderLedger;

  app.post("/api/securities-trading/paper/limit-orders", (req, res) => {
    try {
      const body = req.body ?? {};
      const order = ledger.placeLimitOrder({
        ...body,
        ts: body.ts ?? new Date().toISOString(),
      });
      res.json({ ok: true, schema: SCHEMA, order });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/securities-trading/paper/limit-orders", (req, res) => {
    try {
      const q = req.query ?? {};
      const orders = ledger.orders({
        status: q.status,
        open: q.open,
        symbol: q.symbol,
        side: q.side,
      });
      res.json({ ok: true, schema: SCHEMA, orders });
    } catch (err) {
      sendError(res, err);
    }
  });

  // 静态路径必须先于 /:orderId 注册，避免被参数路由吞掉。
  app.get("/api/securities-trading/paper/limit-orders/journal", (req, res) => {
    const entries = ledger.journal({ order_id: req.query?.order_id });
    res.json({ ok: true, schema: SCHEMA, entries });
  });

  app.get("/api/securities-trading/paper/limit-orders/summary", (req, res) => {
    res.json({ ok: true, schema: SCHEMA, ...ledger.summary() });
  });

  app.get("/api/securities-trading/paper/limit-orders/:orderId", (req, res) => {
    const order = ledger.orderFor(req.params?.orderId);
    if (!order) {
      return res.status(404).json({
        ok: false,
        error: { code: "ORDER_NOT_FOUND", message: `订单不存在：${req.params?.orderId}` },
      });
    }
    res.json({ ok: true, schema: SCHEMA, order });
  });

  app.post("/api/securities-trading/paper/limit-orders/:orderId/amend", (req, res) => {
    try {
      const body = req.body ?? {};
      const result = ledger.amendOrder(req.params?.orderId, {
        ...body,
        ts: body.ts ?? new Date().toISOString(),
      });
      res.json({ ok: true, schema: SCHEMA, previous: result.previous, order: result.order });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/securities-trading/paper/limit-orders/:orderId/cancel", (req, res) => {
    try {
      const body = req.body ?? {};
      const result = ledger.cancelOrder(req.params?.orderId, {
        ts: body.ts ?? new Date().toISOString(),
      });
      res.json({ ok: true, schema: SCHEMA, order: result.order, released: result.released });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/securities-trading/paper/quotes", (req, res) => {
    try {
      const body = req.body ?? {};
      const result = ledger.applyQuote({
        ...body,
        ts: body.ts ?? new Date().toISOString(),
      });
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/securities-trading/paper/quotes", (req, res) => {
    const symbol = req.query?.symbol;
    const quotes = symbol ? ledger.quoteFeed.history(symbol) : ledger.quoteFeed.list();
    res.json({ ok: true, schema: SCHEMA, quotes });
  });
}

export { LimitOrderError };
export default { registerSecuritiesLimitOrderRoutes };