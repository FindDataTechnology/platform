// Read-only overseas-signals route for the marketing domain.
//
// Wraps the `marketing-signals` MCP face (signals_recent / signals_by_entity)
// and keeps failure states explicit: an egress-layer timeout becomes 503 with
// `status:"failed"`, `failed_hop:"egress"`, a failure code and retry timing,
// never an empty 200 result. Empty is a separate `status:"empty"` 200 state.
// Failures and empty results are never cached, so a retry after the egress
// layer recovers performs a fresh upstream query.
//
// Configuration comes from the environment (never borrows user credentials):
//   MARKETING_SIGNALS_MCP_URL   (default https://mcp.finddatatech.cloud/marketing-signals/mcp)
//   MARKETING_SIGNALS_MCP_TOKEN (bearer token for the gateway route; when absent
//                               the route returns an explicit credential-missing
//                               503 instead of querying or fabricating rows)
//   MARKETING_SIGNALS_TIMEOUT_MS (optional, default 20000)
//   MARKETING_SIGNALS_RETRY_AFTER_SEC (optional, default 30)

import {
  DEFAULT_MARKETING_SIGNALS_URL,
  DEFAULT_RETRY_AFTER_SEC,
  SIGNALS_SCHEMA,
  buildSignalsFailure,
  createMarketingSignalsClient,
  normalizeSignalsQuery,
  queryMarketingSignals,
} from "../../lib/marketing-signals.js";

export const MARKETING_SIGNALS_PATH = "/api/solution/marketing/signals";

export function marketingSignalsMcpConfig(env = process.env) {
  return {
    url: String(env.MARKETING_SIGNALS_MCP_URL || DEFAULT_MARKETING_SIGNALS_URL).trim(),
    token: env.MARKETING_SIGNALS_MCP_TOKEN ? String(env.MARKETING_SIGNALS_MCP_TOKEN).trim() : null,
  };
}

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function registerMarketingSignalsRoutes(app, ctx = {}) {
  if (!app) throw new Error("registerMarketingSignalsRoutes requires app");
  const now = ctx.now ?? Date.now;
  const fetchImpl = ctx.fetchImpl ?? globalThis.fetch;
  const env = ctx.env ?? process.env;
  const timeoutMs = positiveNumber(ctx.timeoutMs ?? env.MARKETING_SIGNALS_TIMEOUT_MS, 20_000);
  const retryAfterSec = positiveNumber(ctx.retryAfterSec ?? env.MARKETING_SIGNALS_RETRY_AFTER_SEC, DEFAULT_RETRY_AFTER_SEC);
  const leadSink = typeof ctx.leadSink === "function" ? ctx.leadSink : null;

  const publicHeaders = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
  };

  app.get(MARKETING_SIGNALS_PATH, async (req, res) => {
    publicHeaders(res);
    let payload;
    try {
      const query = normalizeSignalsQuery({
        tool: req.query?.tool,
        sources: req.query?.sources,
        limit_per_source: req.query?.limit_per_source,
      });
      let client = ctx.signalsClient ?? ctx.marketingSignalsClient ?? null;
      if (!client) {
        const config = marketingSignalsMcpConfig(env);
        if (!config.token) {
          const credErr = new Error("凭据缺失：未配置 MARKETING_SIGNALS_MCP_TOKEN（marketing-signals 网关需要 bearer token）");
          credErr.code = "MCP_CREDENTIALS_MISSING";
          payload = buildSignalsFailure({
            error: credErr,
            phase: "connect",
            query,
            now,
            retryAfterSec,
            mcpOk: false,
          });
        } else {
          client = createMarketingSignalsClient({
            ...config,
            fetchImpl,
            timeoutMs,
          });
        }
      }
      if (!payload) {
        payload = await queryMarketingSignals({
          client,
          query,
          now,
          retryAfterSec,
          timeoutMs,
          leadSink,
        });
      }
    } catch (err) {
      if (err?.code === "INVALID_QUERY") {
        return res.status(400).json({
          schema: SIGNALS_SCHEMA,
          status: "failed",
          ok: false,
          query_succeeded: false,
          available: false,
          failed_hop: "request",
          error: { code: "INVALID_QUERY", message: String(err.message || err).slice(0, 300) },
        });
      }
      // Unexpected route error: still an explicit failure, never empty.
      payload = buildSignalsFailure({
        error: err,
        phase: "connect",
        now,
        retryAfterSec,
      });
    }

    const failed = payload.status === "failed";
    if (failed && payload.retry?.retryable && payload.retry.retry_after_sec != null) {
      res.setHeader("Retry-After", String(payload.retry.retry_after_sec));
    }
    const status = failed ? 503 : 200;
    if (String(req.query?.format || "") === "text") {
      return res.status(status).type("text/plain; charset=utf-8").send(payload.answer);
    }
    return res.status(status).json(payload);
  });
}