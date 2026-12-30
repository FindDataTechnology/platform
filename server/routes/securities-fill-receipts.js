// server/routes/securities-fill-receipts.js
//
// 证券成交回执与账户对账 REST 面（product-blueprints/securities-trading.yaml
// us-sec-fill-receipt / us-sec-market-order）。规则都在 lib/securities-fill-receipt.js 的纯逻辑里：
//   POST /api/securities-trading/paper/orders                       —— 提交市价单（结构化字段或 { sentence }）→ 返回机读成交回执 + fill + 成交后持仓 + 账户摘要
//   GET  /api/securities-trading/paper/orders/:orderId/receipt      —— 按订单 id 读成交回执
//   GET  /api/securities-trading/paper/accounts/:accountId          —— 账户摘要（现金/持仓/最近成交）
//   POST /api/securities-trading/paper/accounts/:accountId/reset    —— 演示账户一键复位（幂等；非演示账户 403 RESET_NOT_ALLOWED，账户不变）
//   GET  /api/securities-trading/paper/accounts/:accountId/fills    —— 成交回执列表（最新在前）
//   GET  /api/securities-trading/paper/accounts/:accountId/breakdown —— 持仓双轴拆解（标的 × 策略：市值/盈亏，含对账）
//   GET  /api/securities-trading/paper/accounts/:accountId/breakdown/cells/:cellId —— 拆解格计算证据（成交明细 + 取价口径 + 分步算式）
//   GET  /api/securities-trading/paper/accounts/:accountId/reconciliation —— 回执 ↔ 账户摘要对账
//
// 手续费由下单请求显式给出（不本地推算费率）；一句话下单缺价格时由账本注入的行情源供价，
// 没有实时行情时返回 409 error.code=no_quote 且账本不变；只读端点不依赖行情、始终可用。
// 拒单原因码业务拒绝（余额不足/持仓不足/标的不可交易/数量不合规）统一 422 且不带 receipt/fill。
// 回执字段全部机读字符串。
//
// us-sec-portfolio-breakdown：账户内成交可按 strategy 归因（缺省 default，卖出只能消耗本策略
// 持仓）；breakdown 两轴各组之和 = 账户总额；cell 证据给出成交明细、取价口径与分步算式。

import {
  SCHEMA,
  defaultPaperFillLedger,
} from "../../lib/securities-fill-receipt.js";

const BUSINESS_REJECTIONS = new Set([
  "INSUFFICIENT_CASH",
  "INSUFFICIENT_POSITION",
  "SYMBOL_NOT_TRADABLE",
  "INVALID_QUANTITY",
  "MISSING_QUANTITY",
]);
const STATE_REJECTIONS = new Set(["no_quote", "MISSING_MARK_PRICE"]);
const NOT_FOUND_REJECTIONS = new Set(["CELL_NOT_FOUND"]);
const FORBIDDEN_REJECTIONS = new Set(["RESET_NOT_ALLOWED"]);

function sendError(res, err) {
  if (err?.name === "FillReceiptError") {
    const status = FORBIDDEN_REJECTIONS.has(err.code) ? 403
      : BUSINESS_REJECTIONS.has(err.code) ? 422
      : STATE_REJECTIONS.has(err.code) ? 409
      : NOT_FOUND_REJECTIONS.has(err.code) ? 404
      : 400;
    return res.status(status).json({ ok: false, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerSecuritiesFillReceiptRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerSecuritiesFillReceiptRoutes requires app");
  const ledger = ctx.securitiesFillLedger ?? defaultPaperFillLedger;

  const accountOr404 = (req, res) => {
    const accountId = req.params?.accountId;
    if (accountId !== ledger.accountId) {
      res.status(404).json({
        ok: false,
        error: { code: "ACCOUNT_NOT_FOUND", message: `账户不存在：${accountId}` },
      });
      return false;
    }
    return true;
  };

  app.post("/api/securities-trading/paper/orders", (req, res) => {
    try {
      const body = req.body ?? {};
      const receipt = ledger.placeMarketOrder({
        ...body,
        ts: body.ts ?? new Date().toISOString(),
      });
      const summary = ledger.summary();
      const position = summary.positions.find((p) => p.symbol === receipt.symbol) ?? null;
      res.json({ ok: true, schema: SCHEMA, receipt, fill: receipt, position, summary });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/securities-trading/paper/orders/:orderId/receipt", (req, res) => {
    const receipt = ledger.receiptFor(req.params?.orderId);
    if (!receipt) {
      return res.status(404).json({
        ok: false,
        error: { code: "RECEIPT_NOT_FOUND", message: `成交回执不存在：${req.params?.orderId}` },
      });
    }
    res.json({ ok: true, schema: SCHEMA, receipt });
  });

  app.get("/api/securities-trading/paper/accounts/:accountId", (req, res) => {
    if (!accountOr404(req, res)) return;
    res.json({ ok: true, schema: SCHEMA, ...ledger.summary() });
  });

  // 演示账户一键复位（us-sec-reset-idempotent）：可重复执行、结果一致；非演示账户 403 且账户不变。
  app.post("/api/securities-trading/paper/accounts/:accountId/reset", (req, res) => {
    if (!accountOr404(req, res)) return;
    try {
      const body = req.body ?? {};
      const receipt = ledger.reset({
        ...body,
        ts: body.ts ?? new Date().toISOString(),
      });
      res.json({ ok: true, ...receipt });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/securities-trading/paper/accounts/:accountId/fills", (req, res) => {
    if (!accountOr404(req, res)) return;
    res.json({ ok: true, schema: SCHEMA, fills: ledger.fills() });
  });

  app.get("/api/securities-trading/paper/accounts/:accountId/breakdown", (req, res) => {
    if (!accountOr404(req, res)) return;
    try {
      const breakdown = ledger.portfolioBreakdown();
      res.json({ ok: true, ...breakdown });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/securities-trading/paper/accounts/:accountId/breakdown/cells/:cellId", (req, res) => {
    if (!accountOr404(req, res)) return;
    try {
      const evidence = ledger.portfolioCellEvidence(req.params?.cellId);
      res.json({ ok: true, ...evidence });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/securities-trading/paper/accounts/:accountId/reconciliation", (req, res) => {
    if (!accountOr404(req, res)) return;
    const reconciliation = ledger.reconcile();
    res.json({ ok: reconciliation.ok, schema: SCHEMA, reconciliation });
  });
}

export default { registerSecuritiesFillReceiptRoutes };