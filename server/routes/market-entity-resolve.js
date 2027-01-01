// Anonymous read-only name → entity resolution for the marketing public face
// (us-mkt-name-to-entity). Mounted through registerMarketingDataCoverageRoutes
// so it reuses the existing /api/marketing/public/* anonymous entry (auth.js
// AUTH_EXEMPT_PREFIXES) without touching server.js or the RBAC host route
// tables:
//   GET /api/marketing/public/entities/resolve?name=茅台
//     — the visitor gives only a name (no code). Matches the live
//       list_entities directory by code / name_zh / name_en / anchor; an
//       ambiguous hit returns candidates for the visitor to choose; a miss
//       falls back to semantic_search_entities; zero hits answer explicitly
//       "没有匹配实体".
//   GET /api/marketing/public/entities/search?q=卖白酒的上市公司
//     — natural-language fuzzy find through semantic_search_entities; each
//       candidate carries its match reason; zero hits answer "没有匹配实体".
//
// The market-public MCP face is the single upstream. Configuration comes from
// the environment (same as marketing-data-coverage):
//   MARKET_PUBLIC_MCP_URL   (default https://mcp.finddatatech.cloud/market-public/mcp)
//   MARKET_PUBLIC_MCP_TOKEN (optional bearer token for the gateway route)

import {
  DEFAULT_MARKET_PUBLIC_URL,
  createMarketPublicClient,
} from "../../lib/market-concept-read.js";
import {
  RESOLVE_SCHEMA,
  SEARCH_SCHEMA,
  fetchEntityDirectory,
  resolveMarketEntity,
  semanticSearchEntities,
} from "../../lib/market-entity-resolve.js";

export const MARKET_ENTITY_RESOLVE_PATH = "/api/marketing/public/entities/resolve";
export const MARKET_ENTITY_SEARCH_PATH = "/api/marketing/public/entities/search";

function mcpConfig(env = process.env) {
  return {
    url: String(env.MARKET_PUBLIC_MCP_URL || DEFAULT_MARKET_PUBLIC_URL).trim(),
    token: env.MARKET_PUBLIC_MCP_TOKEN ? String(env.MARKET_PUBLIC_MCP_TOKEN).trim() : null,
  };
}

function parseLimit(value, fallback = 10) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(50, Math.floor(n));
}

export function registerMarketEntityResolveRoutes(app, ctx = {}) {
  const now = ctx.now ?? Date.now;
  const fetchImpl = ctx.fetchImpl ?? globalThis.fetch;
  const env = ctx.env ?? process.env;
  const cacheTtlMs = Number.isFinite(Number(ctx.cacheTtlMs)) ? Number(ctx.cacheTtlMs) : 300_000;
  const timeoutMs = Number.isFinite(Number(ctx.timeoutMs)) ? Number(ctx.timeoutMs) : 20_000;
  let cache = { at: 0, directory: null };

  const publicHeaders = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
  };
  const makeClient = () => ctx.client ?? createMarketPublicClient({ ...mcpConfig(env), fetchImpl, timeoutMs });
  const atNow = () => (typeof now === "function" ? now() : now);

  async function getDirectory(client, refresh = false) {
    const at = atNow();
    if (!refresh && cache.directory && at - cache.at < cacheTtlMs) return cache.directory;
    const directory = await fetchEntityDirectory(client);
    cache = { at, directory };
    return directory;
  }

  app.get(MARKET_ENTITY_RESOLVE_PATH, async (req, res) => {
    publicHeaders(res);
    const name = String(req.query?.name ?? req.query?.q ?? "").trim();
    if (!name) {
      return res.status(400).json({
        schema: RESOLVE_SCHEMA,
        available: true,
        status: "invalid_query",
        error: "missing name",
        answer: "缺少实体名称，无法解析。",
      });
    }
    try {
      const client = makeClient();
      const directory = await getDirectory(client, Boolean(req.query?.refresh));
      const result = await resolveMarketEntity({
        name,
        client,
        directory,
        entityType: req.query?.entity_type ? String(req.query.entity_type) : null,
        limit: parseLimit(req.query?.limit),
      });
      if (String(req.query?.format || "") === "text") {
        return res.type("text/plain; charset=utf-8").send(result.answer);
      }
      return res.json({ available: true, ...result });
    } catch (err) {
      return res.status(503).json({
        schema: RESOLVE_SCHEMA,
        available: false,
        error: "market-entity-resolve unavailable",
        ...(err?.code ? { code: String(err.code) } : {}),
      });
    }
  });

  app.get(MARKET_ENTITY_SEARCH_PATH, async (req, res) => {
    publicHeaders(res);
    const query = String(req.query?.q ?? req.query?.query ?? "").trim();
    if (!query) {
      return res.status(400).json({
        schema: SEARCH_SCHEMA,
        available: true,
        status: "invalid_query",
        error: "missing q",
        answer: "缺少自然语言查询，无法查找实体。",
      });
    }
    try {
      const client = makeClient();
      const result = await semanticSearchEntities({
        client,
        query,
        entityType: req.query?.entity_type ? String(req.query.entity_type) : null,
        limit: parseLimit(req.query?.limit),
      });
      if (String(req.query?.format || "") === "text") {
        return res.type("text/plain; charset=utf-8").send(result.answer);
      }
      return res.json({ available: true, ...result });
    } catch (err) {
      return res.status(503).json({
        schema: SEARCH_SCHEMA,
        available: false,
        error: "market-entity-search unavailable",
        ...(err?.code ? { code: String(err.code) } : {}),
      });
    }
  });
}