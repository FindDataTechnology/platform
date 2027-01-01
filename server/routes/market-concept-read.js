// server/routes/market-concept-read.js
//
// Verified-concept value reads for the marketing domain
// (product-blueprints/marketing.yaml us-mkt-verified-value-read):
//   GET /api/solution/marketing/values/read?entity_code=600000&concept=12&dates=2025-01-02,2025-01-01
//     — resolves entity code through list_entities, resolves the concept
//       against list_concepts and REJECTS unknown / unverified / deprecated
//       concepts (422) before calling upstream `read`. Returns `rows`
//       [{date, value, unit, source_used, from_cache}] (date IS the point
//       as-of; no independent as_of) and `missing` / `missing_dates` for
//       dates with value=null — never an estimate.
//   GET /api/solution/marketing/values/series?entity_code=600000&concept=12&start=2025-01-01&end=2025-02-10
//     — `read_series` cache-only over [start, end] with fill_gaps=false;
//       returns points [{date, value, unit, source_used}] plus derived
//       `gaps` (missing dates / count-window difference, marked derived) and
//       derived `source_switches` — missing dates are left blank, never
//       interpolated.
//
// Configuration (same market-public gateway as the other solution routes):
//   MARKET_PUBLIC_MCP_URL   (default https://mcp.finddatatech.cloud/market-public/mcp)
//   MARKET_PUBLIC_MCP_TOKEN (optional bearer token for the gateway route)
//
// 读面走全局会话门（与 /api/marketing/* 运营读面同口径，不加匿名豁免）。
// 未核验/已废弃/未知概念 422，概念代码歧义 409，非法参数 400，上游不可用诚实 503。

import {
  DEFAULT_MARKET_PUBLIC_URL,
  READ_SCHEMA,
  SERIES_SCHEMA,
  createMarketPublicClient,
  fetchConceptCatalog,
  fetchEntityDirectory,
  readMarketSeries,
  readMarketValue,
} from "../../lib/market-concept-read.js";
import { registerMarketingSignalsRoutes } from "./marketing-signals.js";

export const MARKET_CONCEPT_READ_PATH = "/api/solution/marketing/values/read";
export const MARKET_CONCEPT_SERIES_PATH = "/api/solution/marketing/values/series";

function mcpConfig(env = process.env) {
  return {
    url: String(env.MARKET_PUBLIC_MCP_URL || DEFAULT_MARKET_PUBLIC_URL).trim(),
    token: env.MARKET_PUBLIC_MCP_TOKEN ? String(env.MARKET_PUBLIC_MCP_TOKEN).trim() : null,
  };
}

function parseList(value) {
  if (Array.isArray(value)) return value.flatMap((v) => parseList(v));
  if (value == null) return [];
  return String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function statusForResult(result) {
  if (result.status === "ok" || result.status === "no_value" || result.status === "empty") return 200;
  if (result.status === "invalid_request") return 400;
  if (result.status === "ambiguous") return 409;
  if (result.status === "rejected") return 422;
  return 503;
}

export function registerMarketConceptReadRoutes(app, ctx = {}) {
  if (!app) throw new Error("registerMarketConceptReadRoutes requires app");
  // 同属营销 solution 只读面：境外信号查询（us-mkt-egress-failure-visible）复用同一已挂载入口，
  // 不改 server.js / RBAC 宿主写路由表（GET 读面，与 /values/* 同口径）。
  registerMarketingSignalsRoutes(app, ctx);
  const now = ctx.now ?? Date.now;
  const fetchImpl = ctx.fetchImpl ?? globalThis.fetch;
  const env = ctx.env ?? process.env;
  const cacheTtlMs = Number.isFinite(Number(ctx.cacheTtlMs)) ? Number(ctx.cacheTtlMs) : 300_000;
  const timeoutMs = Number.isFinite(Number(ctx.timeoutMs)) ? Number(ctx.timeoutMs) : 20_000;
  let cache = { at: 0, concepts: null, directory: null };

  const headers = (res) => {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
  };
  const makeClient = () => ctx.client ?? createMarketPublicClient({ ...mcpConfig(env), fetchImpl, timeoutMs });
  const atNow = () => (typeof now === "function" ? now() : now);

  async function getCatalog(client, refresh = false) {
    const at = atNow();
    if (!refresh && cache.concepts && at - cache.at < cacheTtlMs) {
      return { concepts: cache.concepts, directory: cache.directory };
    }
    const concepts = await fetchConceptCatalog(client);
    // Only verified, non-deprecated concepts can pass the gate, so their entity
    // types are the only directory sections a readable request can need.
    const entityTypes = [
      ...new Set(
        concepts
          .filter((c) => c?.verified === true && c?.deprecated !== true)
          .map((c) => c?.entity_type)
          .filter(Boolean),
      ),
    ].sort();
    const directory = entityTypes.length ? await fetchEntityDirectory(client, { entityTypes }) : [];
    cache = { at, concepts, directory };
    return { concepts, directory };
  }

  app.get(MARKET_CONCEPT_READ_PATH, async (req, res) => {
    headers(res);
    const conceptRef = req.query?.concept ?? req.query?.concept_id ?? req.query?.concept_code ?? null;
    const entityCode = req.query?.entity_code ?? req.query?.code ?? null;
    const entityId = req.query?.entity_id ?? null;
    const entityType = req.query?.entity_type ? String(req.query.entity_type) : null;
    const dates = parseList(req.query?.dates ?? req.query?.date);
    if (conceptRef == null || String(conceptRef).trim() === "") {
      return res.status(400).json({
        schema: READ_SCHEMA,
        available: true,
        status: "invalid_request",
        reason: "concept_required",
        error: "missing concept",
        answer: "缺少概念参数（concept 或 concept_id）。",
      });
    }
    if ((entityCode == null || String(entityCode).trim() === "") && (entityId == null || String(entityId).trim() === "")) {
      return res.status(400).json({
        schema: READ_SCHEMA,
        available: true,
        status: "invalid_request",
        reason: "entity_required",
        error: "missing entity_code",
        answer: "缺少实体参数（entity_code 或 entity_id + entity_type）。",
      });
    }
    if (dates.length === 0) {
      return res.status(400).json({
        schema: READ_SCHEMA,
        available: true,
        status: "invalid_request",
        reason: "dates_required",
        error: "missing dates",
        answer: "缺少 dates（逗号分隔的 YYYY-MM-DD 列表）。",
      });
    }
    try {
      const client = makeClient();
      const { concepts, directory } = await getCatalog(client, Boolean(req.query?.refresh));
      const result = await readMarketValue({
        client,
        concepts,
        directory,
        conceptRef,
        entityCode: entityCode == null ? null : String(entityCode),
        entityId: entityId == null ? null : String(entityId),
        entityType,
        dates,
      });
      const status = statusForResult(result);
      if (status !== 200) {
        const unavailable = result.status === "failed";
        return res.status(status).json({
          available: !unavailable,
          ...(unavailable ? { error: "market-concept-read unavailable" } : {}),
          ...result,
        });
      }
      if (String(req.query?.format || "") === "text") {
        return res.type("text/plain; charset=utf-8").send(result.answer);
      }
      return res.json({ available: true, ...result });
    } catch (err) {
      return res.status(503).json({
        schema: READ_SCHEMA,
        available: false,
        status: "failed",
        error: "market-concept-read unavailable",
        ...(err?.code ? { code: String(err.code) } : {}),
      });
    }
  });

  app.get(MARKET_CONCEPT_SERIES_PATH, async (req, res) => {
    headers(res);
    const conceptRef = req.query?.concept ?? req.query?.concept_id ?? req.query?.concept_code ?? null;
    const entityCode = req.query?.entity_code ?? req.query?.code ?? null;
    const entityId = req.query?.entity_id ?? null;
    const entityType = req.query?.entity_type ? String(req.query.entity_type) : null;
    const start = req.query?.start != null ? String(req.query.start) : null;
    const end = req.query?.end != null ? String(req.query.end) : null;
    if (conceptRef == null || String(conceptRef).trim() === "") {
      return res.status(400).json({
        schema: SERIES_SCHEMA,
        available: true,
        status: "invalid_request",
        reason: "concept_required",
        error: "missing concept",
        answer: "缺少概念参数（concept 或 concept_id）。",
      });
    }
    if ((entityCode == null || String(entityCode).trim() === "") && (entityId == null || String(entityId).trim() === "")) {
      return res.status(400).json({
        schema: SERIES_SCHEMA,
        available: true,
        status: "invalid_request",
        reason: "entity_required",
        error: "missing entity_code",
        answer: "缺少实体参数（entity_code 或 entity_id + entity_type）。",
      });
    }
    if (!start || !end) {
      return res.status(400).json({
        schema: SERIES_SCHEMA,
        available: true,
        status: "invalid_request",
        reason: "window_invalid",
        error: "missing start/end",
        answer: "缺少日期窗口 start / end。",
      });
    }
    try {
      const client = makeClient();
      const { concepts, directory } = await getCatalog(client, Boolean(req.query?.refresh));
      const result = await readMarketSeries({
        client,
        concepts,
        directory,
        conceptRef,
        entityCode: entityCode == null ? null : String(entityCode),
        entityId: entityId == null ? null : String(entityId),
        entityType,
        start,
        end,
      });
      const status = statusForResult(result);
      if (status !== 200) {
        const unavailable = result.status === "failed";
        return res.status(status).json({
          available: !unavailable,
          ...(unavailable ? { error: "market-concept-series unavailable" } : {}),
          ...result,
        });
      }
      if (String(req.query?.format || "") === "text") {
        return res.type("text/plain; charset=utf-8").send(result.answer);
      }
      return res.json({ available: true, ...result });
    } catch (err) {
      return res.status(503).json({
        schema: SERIES_SCHEMA,
        available: false,
        status: "failed",
        error: "market-concept-series unavailable",
        ...(err?.code ? { code: String(err.code) } : {}),
      });
    }
  });
}