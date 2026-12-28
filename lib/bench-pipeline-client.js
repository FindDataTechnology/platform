// ── Bench pipeline batch read (product-blueprints/bench.yaml: us-bench-batch-list) ──
//
// Reads recent evaluation batches from the bench (知验台 / law-bench) MCP tool
// `pipeline_list` over streamable HTTP and hands the rows to
// `lib/bench-batch-list.js` for the three-domain grouped view.
//
// Config (explicit, no guessing):
//   BENCH_MCP_URL    streamable-HTTP MCP endpoint
//                    (default: the zhiyantai gateway URL registered in
//                    market-catalog.json — https://mcp.finddatatech.cloud/zhiyantai/mcp)
//   BENCH_MCP_TOKEN  gateway Bearer token; falls back to FACET_MCP_KEY, then
//                    ~/.facet/credentials.json (.key / .mcpKey), the same key
//                    facet's own work-MCP wiring already uses.
//
// The `transport` seam has the same shape as `fetch` (the one `bench-ops-client`
// already injects in tests), so every branch is testable without a socket:
//   transport({url, method, headers, body, timeoutMs}) -> Response-like
//   ({ok, status, headers.get(name), text()})
//
// Honest boundary: the live `pipeline_list` (read 2026-12-27) returns six rows
// that are all contract_type="sale" and carry NO `domain` field. This module
// neither invents a domain for them (they stay in `unassigned`) nor drops them —
// callers that know the source domain can pass `defaultDomain`.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetchWithTimeout } from "./fetch-with-timeout.js";
import { BenchProposalError, REFUSALS, redact } from "./bench-proposal-client.js";
import { listBatchGroups, normalizeDomainFilter } from "./bench-batch-list.js";
import { summarizeDomainsFromStore } from "./bench-quarantine-store.js";

export const BENCH_MCP_URL_ENV = "BENCH_MCP_URL";
export const BENCH_MCP_TOKEN_ENV = "BENCH_MCP_TOKEN";
export const DEFAULT_BENCH_MCP_URL = "https://mcp.finddatatech.cloud/zhiyantai/mcp";
export const MCP_PROTOCOL_VERSION = "2025-03-26";
const DEFAULT_TIMEOUT_MS = 30_000;

function trimmed(value) {
  return String(value ?? "").trim();
}

function readCredentialsKey(env) {
  try {
    const explicit = trimmed(env?.FACET_CREDENTIALS_PATH);
    const home = trimmed(env?.HOME) || os.homedir();
    const file = explicit
      ? path.resolve(explicit)
      : path.join(home, ".facet", "credentials.json");
    if (!fs.existsSync(file)) return "";
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    return trimmed(doc?.key) || trimmed(doc?.mcpKey);
  } catch {
    return "";
  }
}

/**
 * Resolve the bench MCP target. Throws a config refusal naming the missing env
 * var before any request is attempted (same style as bench-ops-client).
 */
export function resolveBenchMcpConfig(env = process.env) {
  const e = env || {};
  const url = trimmed(e[BENCH_MCP_URL_ENV]) || DEFAULT_BENCH_MCP_URL;
  const token =
    trimmed(e[BENCH_MCP_TOKEN_ENV]) ||
    trimmed(e.FACET_MCP_KEY) ||
    readCredentialsKey(e);
  if (!token) {
    throw new BenchProposalError(
      REFUSALS.CONFIG,
      `bench pipeline MCP not configured: missing ${BENCH_MCP_TOKEN_ENV} ` +
        `(or FACET_MCP_KEY / ~/.facet/credentials.json key)`,
    );
  }
  return { url, token };
}

async function defaultTransport({ url, method = "POST", headers, body, timeoutMs }) {
  return fetchWithTimeout(
    url,
    {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    { timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS },
  );
}

function responseHeader(res, name) {
  const h = res?.headers;
  if (!h) return null;
  if (typeof h.get === "function") return h.get(name);
  const lower = name.toLowerCase();
  if (typeof h === "object") {
    for (const [k, v] of Object.entries(h)) {
      if (k.toLowerCase() === lower) return v;
    }
  }
  return null;
}

function parseRpcBody(contentType, text) {
  if (String(contentType || "").toLowerCase().includes("text/event-stream")) {
    for (const line of String(text || "").split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      try {
        const doc = JSON.parse(raw);
        if (doc && (doc.result !== undefined || doc.error !== undefined)) return doc;
      } catch {
        // keep scanning event lines; a malformed line is not a fatal frame
      }
    }
    throw new BenchProposalError(
      REFUSALS.SERVER,
      "bench MCP returned an unreadable event stream",
    );
  }
  try {
    return JSON.parse(text || "{}");
  } catch {
    throw new BenchProposalError(
      REFUSALS.SERVER,
      "bench MCP returned a non-JSON response",
    );
  }
}

async function rpc(cfg, transport, { method, params, id, sessionId, timeoutMs }) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${cfg.token}`,
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const body =
    id === undefined
      ? { jsonrpc: "2.0", method, params }
      : { jsonrpc: "2.0", id, method, params };

  let res;
  try {
    res = await transport({
      url: cfg.url,
      method: "POST",
      headers,
      body,
      timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
  } catch (err) {
    const timedOut =
      err?.code === "FETCH_TIMEOUT" ||
      err?.name === "FetchTimeoutError" ||
      err?.name === "AbortError" ||
      err?.name === "TimeoutError";
    throw new BenchProposalError(
      timedOut ? REFUSALS.TIMEOUT : REFUSALS.UNREACHABLE,
      redact(
        `${timedOut ? "bench MCP timed out" : "bench MCP unreachable"}: ${err?.message || err}`,
        cfg.token,
      ),
    );
  }

  const text = typeof res?.text === "function" ? await res.text() : "";
  const nextSession = responseHeader(res, "mcp-session-id") || sessionId || null;
  if (!res?.ok) {
    const status = Number(res?.status ?? 0);
    const detail = redact(String(text || "").slice(0, 300), cfg.token);
    const kind = status === 401 || status === 403 ? REFUSALS.AUTH : REFUSALS.SERVER;
    throw new BenchProposalError(
      kind,
      `bench MCP request failed (${status || "no status"})${detail ? `: ${detail}` : ""}`,
      { status: status || null, detail },
    );
  }
  if (id === undefined) return { doc: null, sessionId: nextSession };
  const doc = parseRpcBody(responseHeader(res, "content-type"), text);
  if (doc?.error) {
    throw new BenchProposalError(
      REFUSALS.SERVER,
      `bench MCP error: ${doc.error.message || "unknown error"}`,
    );
  }
  return { doc, sessionId: nextSession };
}

function textContentOf(result) {
  if (!Array.isArray(result?.content)) return "";
  return result.content
    .filter((c) => c && c.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("\n");
}

function extractToolResult(doc) {
  const result = doc?.result;
  if (!result || typeof result !== "object") {
    throw new BenchProposalError(
      REFUSALS.SERVER,
      "bench MCP tools/call returned no result",
    );
  }
  if (result.isError) {
    throw new BenchProposalError(
      REFUSALS.SERVER,
      `bench MCP tool error: ${textContentOf(result) || "unknown error"}`,
    );
  }
  if (result.structuredContent && typeof result.structuredContent === "object") {
    const sc = result.structuredContent;
    return sc.result !== undefined ? sc.result : sc;
  }
  const text = textContentOf(result);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function rowsOfPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    for (const key of ["batches", "rows", "runs", "pipeline", "items"]) {
      if (Array.isArray(payload[key])) return payload[key];
    }
  }
  throw new BenchProposalError(
    REFUSALS.SERVER,
    "pipeline_list answer was not a list of batches",
  );
}

/**
 * Call bench MCP `pipeline_list` and return its raw rows.
 * Validates `limit` before opening a session.
 */
export async function fetchPipelineList({ limit = 20 } = {}, opts = {}) {
  const limitValue = Number(limit);
  if (!Number.isInteger(limitValue) || limitValue <= 0) {
    throw new BenchProposalError(
      REFUSALS.CONFIG,
      `limit must be a positive integer, got ${limit}`,
    );
  }
  const env = opts.env ?? process.env;
  const cfg = resolveBenchMcpConfig(env);
  const transport = opts.transport ?? defaultTransport;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const init = await rpc(cfg, transport, {
    method: "initialize",
    id: 1,
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "paas-bench-batch-list", version: "1.0.0" },
    },
    timeoutMs,
  });
  const sessionId = init.sessionId;
  await rpc(cfg, transport, {
    method: "notifications/initialized",
    params: {},
    sessionId,
    timeoutMs,
  });
  const call = await rpc(cfg, transport, {
    method: "tools/call",
    id: 2,
    params: { name: "pipeline_list", arguments: { limit: limitValue } },
    sessionId,
    timeoutMs,
  });
  return rowsOfPayload(extractToolResult(call.doc));
}

/**
 * List evaluation batches grouped by the three domains (acc-bench-batch-1/2).
 * Invalid domain filters are refused BEFORE any network call.
 */
export async function listPipelineBatches(
  { limit = 20, domain = null, defaultDomain = null } = {},
  opts = {},
) {
  const filter = normalizeDomainFilter(domain);
  const rows = await fetchPipelineList({ limit }, opts);
  return listBatchGroups(rows, { domain: filter, defaultDomain });
}

/**
 * Domain summary over pipeline_list rows, automatically excluding quarantined
 * batches from the persisted ledger and annotating each exclusion / revocation
 * (us-bench-batch-quarantine, acc-bench-q-1/2).
 *
 * The ledger path comes from `opts.ledgerPath` or `BENCH_QUARANTINE_LEDGER`
 * (default ~/.facet/bench-batch-quarantine.json). Rows are fetched exactly once;
 * no write happens here — quarantine/revoke are separate tools.
 */
export async function summarizePipelineDomains(
  { limit = 20, defaultDomain = null } = {},
  opts = {},
) {
  const rows = await fetchPipelineList({ limit }, opts);
  return summarizeDomainsFromStore(rows, {
    path: opts.ledgerPath,
    env: opts.env,
    defaultDomain,
  });
}