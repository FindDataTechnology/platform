// server/routes/marketing-campaign-review.js
//
// 战役可回查（product-blueprints/marketing.yaml us-mkt-campaign-review）：
// 线索按战役归组，复盘有读数。数据在 app.db 的 marketing_campaigns /
// marketing_leads / marketing_lead_campaign_links（迁移 v161），读面走会话门
// （与 /api/marketing/events/summary 同口径，不加匿名豁免）。
//
//   POST /api/marketing/campaigns                        —— 建战役（id 可选）
//   GET  /api/marketing/campaigns                        —— 战役列表 + 每个战役的线索读数
//   GET  /api/marketing/campaigns/:campaignId/review     —— 打开某战役的复盘读数（acc-mkt-rev-1）
//   POST /api/marketing/leads                            —— 信号转成线索并关联战役
//   GET  /api/marketing/leads/:leadId/history            —— 线索完整归属历史（acc-mkt-rev-2）
//   POST /api/marketing/leads/:leadId/status             —— 线索状态（新/跟进中/关闭）
//   POST /api/marketing/leads/:leadId/reassign           —— 线索改归另一战役（acc-mkt-rev-2）
//
// 错单不静默成功：不存在的战役/线索 404，重复 id / 已在该战役 409，参数非法 400。

import { getDb } from "../../db.js";
import {
  SCHEMA,
  CampaignReviewError,
  MarketingCampaignStore,
} from "../../lib/marketing-campaign-review.js";

function sendError(res, err) {
  if (err?.name === "CampaignReviewError") {
    return res.status(err.status || 400).json({ ok: false, schema: SCHEMA, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    schema: SCHEMA,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerMarketingCampaignReviewRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerMarketingCampaignReviewRoutes requires app");

  const resolveStore = () => {
    if (ctx.marketingCampaignStore) return ctx.marketingCampaignStore;
    const db = getDb();
    if (!db) {
      throw new CampaignReviewError("DATABASE_UNAVAILABLE", "database unavailable", 503);
    }
    return new MarketingCampaignStore({ db });
  };

  app.post("/api/marketing/campaigns", (req, res) => {
    try {
      const campaign = resolveStore().createCampaign(req.body ?? {});
      res.json({ ok: true, schema: SCHEMA, campaign });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/marketing/campaigns", (_req, res) => {
    try {
      res.json({ ok: true, schema: SCHEMA, campaigns: resolveStore().listCampaigns() });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/marketing/campaigns/:campaignId/review", (req, res) => {
    try {
      const review = resolveStore().campaignReview(req.params?.campaignId);
      res.json({ ok: true, schema: SCHEMA, review });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/marketing/leads", (req, res) => {
    try {
      const { lead, assignment } = resolveStore().createLead(req.body ?? {});
      res.json({ ok: true, schema: SCHEMA, lead, assignment });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/marketing/leads/:leadId/history", (req, res) => {
    try {
      const history = resolveStore().leadHistory(req.params?.leadId);
      res.json({ ok: true, schema: SCHEMA, ...history });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/marketing/leads/:leadId/status", (req, res) => {
    try {
      const result = resolveStore().setLeadStatus(req.params?.leadId, req.body?.status);
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/marketing/leads/:leadId/reassign", (req, res) => {
    try {
      const body = req.body ?? {};
      const result = resolveStore().reassignLead(req.params?.leadId, {
        campaign_id: body.campaign_id ?? body.to_campaign_id,
        reason: body.reason,
      });
      res.json({ ok: true, schema: SCHEMA, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });
}

export default { registerMarketingCampaignReviewRoutes };