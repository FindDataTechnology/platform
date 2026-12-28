// server/routes/marketing-inquiries.js
//
// 访客咨询进对接队列（product-blueprints/marketing.yaml us-mkt-inquiry-handoff）：
// 公开落地页客服台提交咨询 → 返回可核受理编号 → 营销侧队列可见（含来源页）→
// 运营回写状态（已联系 / 已转线索）→ 访客凭编号查状态。
//
// 公开面（匿名可达，前缀 /api/marketing/public/ 在 auth.js AUTH_EXEMPT_PREFIXES 里）：
//   POST /api/marketing/public/inquiries              —— 访客提交一条咨询（acc-mkt-inq-1）
//   GET  /api/marketing/public/inquiries/:receiptNo   —— 访客凭受理编号查状态（acc-mkt-inq-2）
//   两条公开路由自带门：origin allowlist（同 marketing-events 采集门）、字段校验、
//   受理编号随机不可枚举；跨站请求 403，非法字段 400，未知编号 404，库不可用 503。
//
// 运营面（走全局会话门，不加匿名豁免）：
//   GET  /api/marketing/inquiries/queue               —— 对接队列（含来源页、状态计数）
//   POST /api/marketing/inquiries/:receiptNo/status   —— 状态回写（已联系 / 已转线索）
//
// 错单不静默成功：非法状态 400，未知受理编号 404，缺必填字段 400。

import express from "express";
import { getDb } from "../../db.js";
import { allowedOrigins } from "./marketing-events.js";
import { SCHEMA, InquiryHandoffError, MarketingInquiryStore } from "../../lib/marketing-inquiry-handoff.js";

function sendError(res, err) {
  if (err?.name === "InquiryHandoffError") {
    return res.status(err.status || 400).json({ ok: false, schema: SCHEMA, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    schema: SCHEMA,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerMarketingInquiryRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerMarketingInquiryRoutes requires app");

  const resolveStore = () => {
    if (ctx.marketingInquiryStore) return ctx.marketingInquiryStore;
    const db = getDb();
    if (!db) {
      throw new InquiryHandoffError("DATABASE_UNAVAILABLE", "database unavailable", 503);
    }
    return new MarketingInquiryStore({ db });
  };

  // 公开路由的 CORS：只对白名单 origin 回 ACAO，且不允许凭据。
  const cors = (req, res, next) => {
    const origin = String(req.headers.origin || "");
    if (origin && allowedOrigins().has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  };

  const originRefused = (req, res) => {
    const origin = String(req.headers.origin || "");
    if (!origin || allowedOrigins().has(origin)) return false;
    res.status(403).json({
      ok: false,
      schema: SCHEMA,
      error: { code: "ORIGIN_NOT_ALLOWED", message: "origin not allowed" },
    });
    return true;
  };

  // ── public: visitor submits an inquiry (acc-mkt-inq-1) ───────────────────
  app.options("/api/marketing/public/inquiries", cors);
  app.post("/api/marketing/public/inquiries", cors, express.json({ limit: "16kb" }), (req, res) => {
    if (originRefused(req, res)) return;
    try {
      const inquiry = resolveStore().submitInquiry(req.body ?? {});
      res.json({
        ok: true,
        schema: SCHEMA,
        receipt_no: inquiry.receipt_no,
        status: inquiry.status,
        status_label: inquiry.status_label,
        inquiry,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ── public: visitor checks status by receipt number (acc-mkt-inq-2) ──────
  app.options("/api/marketing/public/inquiries/:receiptNo", cors);
  app.get("/api/marketing/public/inquiries/:receiptNo", cors, (req, res) => {
    if (originRefused(req, res)) return;
    try {
      const inquiry = resolveStore().inquiryStatus(req.params?.receiptNo);
      res.json({ ok: true, schema: SCHEMA, inquiry });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ── ops: marketing-side queue (acc-mkt-inq-1) ────────────────────────────
  app.get("/api/marketing/inquiries/queue", (req, res) => {
    try {
      const result = resolveStore().queue({ status: req.query?.status });
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ── ops: status write-back (acc-mkt-inq-2) ───────────────────────────────
  app.post("/api/marketing/inquiries/:receiptNo/status", (req, res) => {
    try {
      const body = req.body ?? {};
      const result = resolveStore().updateStatus(req.params?.receiptNo, body.status, { note: body.note });
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });
}

export default { registerMarketingInquiryRoutes };