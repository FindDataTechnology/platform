// server/routes/securities-order-history.js
//
// 证券订单生命周期回查 REST 面（product-blueprints/securities-trading.yaml
// us-sec-order-history）。读侧视图，以限价单账本流水（原始记录）为唯一事实源：
//   GET /api/securities-trading/paper/order-history?from=&to=&page=&page_size=
//       —— 时间范围分页回查（from/to 闭区间必填；总量 total 可见，跨页订单 id 不重复）
//   GET /api/securities-trading/paper/order-history/:orderId
//       —— 按订单号回查完整生命周期（各状态带时间戳，终态 FILLED/CANCELLED 可判定）
//
// 错误映射：ORDER_NOT_FOUND → 404；INVALID_TIME_RANGE / INVALID_QUERY / INVALID_TIME → 400。

import {
  SCHEMA,
  OrderHistoryError,
  orderLifecycleFor,
  queryOrderHistory,
} from "../../lib/securities-order-history.js";
import { defaultPaperLimitOrderLedger } from "../../lib/securities-limit-order.js";

function sendError(res, err) {
  if (err?.name === "OrderHistoryError") {
    const status = err.code === "ORDER_NOT_FOUND" ? 404 : 400;
    return res.status(status).json({ ok: false, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerSecuritiesOrderHistoryRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerSecuritiesOrderHistoryRoutes requires app");
  const ledger = ctx.securitiesLimitLedger ?? defaultPaperLimitOrderLedger;

  app.get("/api/securities-trading/paper/order-history", (req, res) => {
    try {
      const q = req.query ?? {};
      const result = queryOrderHistory(ledger, {
        from: q.from,
        to: q.to,
        page: q.page,
        page_size: q.page_size,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/securities-trading/paper/order-history/:orderId", (req, res) => {
    try {
      const order = orderLifecycleFor(ledger, req.params?.orderId);
      res.json({ ok: true, schema: SCHEMA, order });
    } catch (err) {
      sendError(res, err);
    }
  });
}

export { OrderHistoryError };
export default { registerSecuritiesOrderHistoryRoutes };