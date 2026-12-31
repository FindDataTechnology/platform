// Read-only vertical directories & series for the marketing solution face
// (us-mkt-vertical-directories):
//   GET /api/solution/marketing/verticals
//     — catalog of the THREE verticals (restaurant / flower / hotel) plus the
//       market-catalog.json "四个垂类" drift note.
//   GET /api/solution/marketing/verticals/:vertical/directory
//     — pull one vertical's listed-company directory through its universe tool,
//       normalized to list_entities entity caliber (entity_type=stock, code,
//       name_zh, name_en); optional region/segment/tier filters; ?format=text.
//   GET /api/solution/marketing/verticals/:vertical/series?entity=<code>&code=<series>
//     — return the vertical's companion series for a company inside the
//       directory; an entity outside the directory is explicitly rejected
//       (422) with a hint to use generic read / read_series — never an empty
//       series pretending "that entity has no data".
//
// Configuration comes from the environment (same market-public gateway as the
// other /api/solution/marketing/* reads):
//   MARKET_PUBLIC_MCP_URL   (default https://mcp.finddatatech.cloud/market-public/mcp)
//   MARKET_PUBLIC_MCP_TOKEN (optional bearer token for the gateway route)
//
// 读面走全局会话门（与 /api/solution/marketing/values/* 同口径，不加匿名豁免）。

import {
  DEFAULT_MARKET_PUBLIC_URL,
  createMarketPublicClient,
} from "../../lib/market-concept-read.js";
import {
  VERTICAL_DIRECTORY_SCHEMA,
  VERTICAL_SERIES_SCHEMA,
  buildVerticalCatalog,
  fetchVerticalDirectory,
  isVertical,
  requestVerticalSeries,
} from "../../lib/market-vertical-directories.js";

export const MARKET_VERTICALS_PATH = "/api/solution/marketing/verticals";
export const MARKET_VERTICAL_DIRECTORY_PATH = "/api/solution/marketing/verticals/:vertical/directory";
export const MARKET_VERTICAL_SERIES_PATH = "/api/solution/marketing/verticals/:vertical/series";

function mcpConfig(env = process.env) {
  return {
    url: String(env.MARKET_PUBLIC_MCP_URL || DEFAULT_MARKET_PUBLIC_URL).trim(),
    token: env.MARKET_PUBLIC_MCP_TOKEN ? String(env.MARKET_PUBLIC_MCP_TOKEN).trim() : null,
  };
}

function pickFilters(vertical, query = {}) {
  const allowed =
    vertical === "flower"
      ? ["tier", "region"]
      : vertical === "restaurant" || vertical === "hotel"
        ? ["region", "segment"]
        : [];
  const filters = {};
  for (const key of allowed) {
    const value = query?.[key];
    if (value != null && String(value).trim()) filters[key] = String(value).trim();
  }
  return filters;
}

function parseLimit(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(5000, Math.floor(n));
}

export function registerMarketVerticalDirectoryRoutes(app, ctx = {}) {
  const now = ctx.now ?? Date.now;
  const fetchImpl = ctx.fetchImpl ?? globalThis.fetch;
  const env = ctx.env ?? process.env;
  const cacheTtlMs = Number.isFinite(Number(ctx.cacheTtlMs)) ? Number(ctx.cacheTtlMs) : 60_000;
  const timeoutMs = Number.isFinite(Number(ctx.timeoutMs)) ? Number(ctx.timeoutMs) : 20_000;
  const cache = new Map();

  const publicHeaders = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
  };
  const makeClient = () =>
    ctx.client ?? createMarketPublicClient({ ...mcpConfig(env), fetchImpl, timeoutMs });
  const atNow = () => (typeof now === "function" ? now() : now);

  async function getDirectory(client, vertical, filters, refresh) {
    const key = `${vertical}|${JSON.stringify(filters)}`;
    const at = atNow();
    const hit = cache.get(key);
    if (!refresh && hit && at - hit.at < cacheTtlMs) return hit.payload;
    const directory = await fetchVerticalDirectory({ client, vertical, filters });
    if (directory.status !== "error" && directory.available !== false) {
      cache.set(key, { at, payload: directory });
    }
    return directory;
  }

  app.get(MARKET_VERTICALS_PATH, (_req, res) => {
    publicHeaders(res);
    return res.json(buildVerticalCatalog());
  });

  app.get(MARKET_VERTICAL_DIRECTORY_PATH, async (req, res) => {
    publicHeaders(res);
    const vertical = String(req.params?.vertical ?? "").trim();
    if (!isVertical(vertical)) {
      return res.status(400).json({
        schema: VERTICAL_DIRECTORY_SCHEMA,
        available: false,
        status: "invalid_vertical",
        error: "unknown_vertical",
        answer: `未知垂类：${vertical || "(空)"}（只有 restaurant / flower / hotel）`,
      });
    }
    const filters = pickFilters(vertical, req.query);
    try {
      const client = makeClient();
      const directory = await getDirectory(client, vertical, filters, Boolean(req.query?.refresh));
      if (directory.status === "error" || directory.available === false) {
        return res.status(503).json({
          schema: VERTICAL_DIRECTORY_SCHEMA,
          available: false,
          error: "market-vertical-directory unavailable",
          code: "UPSTREAM_DIRECTORY_ERROR",
          detail: directory.detail ?? null,
        });
      }
      if (String(req.query?.format || "") === "text") {
        return res.type("text/plain; charset=utf-8").send(directory.answer);
      }
      return res.json(directory);
    } catch (err) {
      return res.status(503).json({
        schema: VERTICAL_DIRECTORY_SCHEMA,
        available: false,
        error: "market-vertical-directory unavailable",
        ...(err?.code ? { code: String(err.code) } : {}),
      });
    }
  });

  app.get(MARKET_VERTICAL_SERIES_PATH, async (req, res) => {
    publicHeaders(res);
    const vertical = String(req.params?.vertical ?? "").trim();
    if (!isVertical(vertical)) {
      return res.status(400).json({
        schema: VERTICAL_SERIES_SCHEMA,
        available: false,
        status: "invalid_vertical",
        error: "unknown_vertical",
        answer: `未知垂类：${vertical || "(空)"}（只有 restaurant / flower / hotel）`,
      });
    }
    const entity = String(req.query?.entity ?? "").trim();
    if (!entity) {
      return res.status(400).json({
        schema: VERTICAL_SERIES_SCHEMA,
        available: true,
        status: "invalid_request",
        error: "missing_entity",
        answer: "缺少 entity（垂类名录中的公司 code / ticker 或名称）。",
      });
    }
    const series = String(req.query?.code ?? req.query?.series ?? req.query?.item ?? "").trim() || null;
    const calibersRaw = req.query?.calibers;
    const calibers = calibersRaw
      ? String(calibersRaw)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
    try {
      const client = makeClient();
      const directory = await getDirectory(client, vertical, {}, Boolean(req.query?.refresh));
      const result = await requestVerticalSeries({
        client,
        vertical,
        entity,
        series,
        item: series,
        calibers,
        source_used: req.query?.source_used ? String(req.query.source_used) : null,
        start: req.query?.start ? String(req.query.start) : null,
        end: req.query?.end ? String(req.query.end) : null,
        limit: parseLimit(req.query?.limit),
        directory,
      });
      const wantsText = String(req.query?.format || "") === "text";
      if (result.status === "rejected") {
        if (wantsText) return res.status(422).type("text/plain; charset=utf-8").send(result.answer);
        return res.status(422).json({ available: true, ...result });
      }
      if (result.status === "invalid_request" || result.status === "invalid_vertical") {
        if (wantsText) return res.status(400).type("text/plain; charset=utf-8").send(result.answer);
        return res.status(400).json({ available: true, ...result });
      }
      if (result.error === "vertical_directory_unavailable") {
        return res.status(503).json({ available: false, ...result });
      }
      if (result.error === "series_upstream_error") {
        return res.status(502).json({ available: false, ...result });
      }
      if (wantsText) return res.type("text/plain; charset=utf-8").send(result.answer);
      return res.json({ available: true, ...result });
    } catch (err) {
      return res.status(503).json({
        schema: VERTICAL_SERIES_SCHEMA,
        available: false,
        error: "market-vertical-series unavailable",
        ...(err?.code ? { code: String(err.code) } : {}),
      });
    }
  });
}
