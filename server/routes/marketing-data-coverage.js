// server/routes/marketing-data-coverage.js
//
// 公开数据覆盖浏览（product-blueprints/marketing.yaml us-mkt-data-coverage-browse）：
// 匿名访客问「你们有哪些数据」时，先给已核验的概念清单（concept id、名称与
// 已核验标记，不含未核验/已废弃概念），再给按概念分项的覆盖计数
// （data_stats({concept_id}) 实测形状 rows / latest_date / last_fetch），
// 并附实体名录实际行数与口径差异，供访客在提问前对「能问到什么」有预期。
//
// 公开面（匿名可达，前缀 /api/marketing/public/ 在 auth.js AUTH_EXEMPT_PREFIXES 里）：
//   GET /api/marketing/public/data-coverage[?format=text][&refresh=1]
//   —— 只读公开数据（market-public 公开面的概念/覆盖/名录），不涉及任何用户数据。
//
// 配置（与 market-concept-read 同一 market-public 网关）：
//   MARKET_PUBLIC_MCP_URL   （默认 https://mcp.finddatatech.cloud/market-public/mcp）
//   MARKET_PUBLIC_MCP_TOKEN （网关 bearer token；未配置/401/不可达时诚实 503）
//
// 不做估算、不伪造计数：上游不可用返回 503 { available:false }；概念/名录
// 对不上时以实际返回为准并标出差异（discrepancies）。

import { allowedOrigins } from "./marketing-events.js";
import { registerMarketEntityResolveRoutes } from "./market-entity-resolve.js";
import {
  COVERAGE_SCHEMA,
  browseMarketDataCoverage,
  createMarketPublicClient,
  DEFAULT_MARKET_PUBLIC_URL,
} from "../../lib/marketing-data-coverage.js";

export const MARKET_DATA_COVERAGE_PATH = "/api/marketing/public/data-coverage";

function mcpConfig(env = process.env) {
  return {
    url: String(env.MARKET_PUBLIC_MCP_URL || DEFAULT_MARKET_PUBLIC_URL).trim(),
    token: env.MARKET_PUBLIC_MCP_TOKEN ? String(env.MARKET_PUBLIC_MCP_TOKEN).trim() : null,
  };
}

export function registerMarketingDataCoverageRoutes(app, ctx = {}) {
  if (!app) throw new Error("registerMarketingDataCoverageRoutes requires app");
  // 访客名字→实体解析（us-mkt-name-to-entity）同属 /api/marketing/public/* 匿名只读面，
  // 复用本已挂载入口，不改 server.js / RBAC 宿主写路由表（与 marketing-signals 复用
  // market-concept-read 入口同一做法）。
  registerMarketEntityResolveRoutes(app, ctx);
  const now = ctx.now ?? Date.now;
  const fetchImpl = ctx.fetchImpl ?? globalThis.fetch;
  const env = ctx.env ?? process.env;
  const cacheTtlMs = Number.isFinite(Number(ctx.cacheTtlMs)) ? Number(ctx.cacheTtlMs) : 300_000;
  const timeoutMs = Number.isFinite(Number(ctx.timeoutMs)) ? Number(ctx.timeoutMs) : 30_000;
  const atNow = () => (typeof now === "function" ? now() : now);
  let cache = { at: 0, view: null };

  // 与 marketing-inquiries 公开面同一道 CORS 门：只对白名单 origin 回 ACAO，
  // 不允许凭据；无 Origin（curl / 服务端）放行。
  const cors = (req, res, next) => {
    const origin = String(req.headers.origin || "");
    if (origin && allowedOrigins().has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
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
      schema: COVERAGE_SCHEMA,
      error: { code: "ORIGIN_NOT_ALLOWED", message: "origin not allowed" },
    });
    return true;
  };

  const respond = (req, res, view) => {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (String(req.query?.format || "") === "text") {
      return res.type("text/plain; charset=utf-8").send(view.answer);
    }
    return res.json({ available: true, ...view });
  };

  app.options(MARKET_DATA_COVERAGE_PATH, cors);
  app.get(MARKET_DATA_COVERAGE_PATH, cors, async (req, res) => {
    if (originRefused(req, res)) return;
    const at = atNow();
    const refresh = ["1", "true", "yes"].includes(String(req.query?.refresh || "").toLowerCase());
    if (!refresh && cache.view && at - cache.at < cacheTtlMs) {
      return respond(req, res, cache.view);
    }
    try {
      const client =
        ctx.client ??
        createMarketPublicClient({
          ...mcpConfig(env),
          fetchImpl,
          timeoutMs,
        });
      const view = await browseMarketDataCoverage({ client, now: () => new Date(atNow()) });
      if (view?.status !== "ok") {
        return res.status(503).json({
          schema: COVERAGE_SCHEMA,
          available: false,
          status: "failed",
          error: "market-data-coverage unavailable",
        });
      }
      cache = { at: atNow(), view };
      return respond(req, res, view);
    } catch (err) {
      return res.status(503).json({
        schema: COVERAGE_SCHEMA,
        available: false,
        status: "failed",
        error: "market-data-coverage unavailable",
        ...(err?.code ? { code: String(err.code) } : {}),
      });
    }
  });
}

export default { registerMarketingDataCoverageRoutes };