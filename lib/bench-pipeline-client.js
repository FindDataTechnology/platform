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
import {
  buildDomainListView,
  buildDomainUnitsView,
  normalizeUnitDomain,
  resolveDomainEntry,
  DEFAULT_UNITS_LIMIT,
  MAX_UNITS_LIMIT,
} from "./bench-domain-units.js";
import {
  readQuarantineLedger,
  summarizeDomainsFromStore,
} from "./bench-quarantine-store.js";
import { buildCrossDomainView } from "./bench-cross-domain-view.js";
import {
  DOMAIN_LIVE_KEYS,
  buildDomainPipelineListView,
  buildSelfHealRunArgs,
  normalizeConfigDomain,
  normalizeDomainSelfHealReceipt,
} from "./bench-rubric-config.js";
import {
  bindDomainPromptInStore,
  clearDomainPromptBindingInStore,
  getDomainEvalConfig,
  listDomainEvalConfigs,
} from "./bench-rubric-config-store.js";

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
 * Call one tool on the bench (知验台 / zhiyantai) MCP with the standard
 * streamable-HTTP handshake (initialize → notifications/initialized →
 * tools/call) and return the unwrapped tool result.
 */
export async function callBenchMcpTool(toolName, args = {}, opts = {}) {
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
      clientInfo: {
        name: opts.clientName ?? "paas-bench-mcp",
        version: "1.0.0",
      },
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
    params: { name: toolName, arguments: args },
    sessionId,
    timeoutMs,
  });
  return extractToolResult(call.doc);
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
  const payload = await callBenchMcpTool(
    "pipeline_list",
    { limit: limitValue },
    { ...opts, clientName: "paas-bench-batch-list" },
  );
  return rowsOfPayload(payload);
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

/**
 * Cross-domain latest-progress view over pipeline_list rows
 * (us-bench-cross-domain-view, acc-bench-cross-1/2): one row per domain with
 * the most recent batch's score / n_passed / n_criteria / pass_rate, and an
 * explicit「暂无批次」row for a domain that has not run yet.
 *
 * Rows are fetched exactly once; quarantined batches (persisted ledger at
 * `opts.ledgerPath` / BENCH_QUARANTINE_LEDGER, or an explicit
 * `opts.quarantineLedger`) are excluded from the latest-pick and annotated.
 */
export async function crossDomainViewFromPipeline(
  { limit = 20, defaultDomain = null } = {},
  opts = {},
) {
  const rows = await fetchPipelineList({ limit }, opts);
  const quarantineLedger =
    opts.quarantineLedger !== undefined
      ? opts.quarantineLedger
      : readQuarantineLedger({ path: opts.ledgerPath, env: opts.env });
  return buildCrossDomainView(rows, {
    defaultDomain,
    quarantineLedger,
  });
}

// ── 按领域查看领域单元与指标覆盖（us-bench-domain-units）──────────────────────

function domainRowsOfPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    for (const key of ["domains", "rows", "items"]) {
      if (Array.isArray(payload[key])) return payload[key];
    }
  }
  throw new BenchProposalError(
    REFUSALS.SERVER,
    "domain_list answer was not a list of domains",
  );
}

function unitRowsOfPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    for (const key of ["units", "rows", "items"]) {
      if (Array.isArray(payload[key])) return payload[key];
    }
  }
  throw new BenchProposalError(
    REFUSALS.SERVER,
    "domain_units answer was not a list of units",
  );
}

function normalizeDomainUnitsRequest({
  domain,
  kind = null,
  query = null,
  includeDeleted = false,
  limit,
} = {}) {
  const canonical = normalizeUnitDomain(domain);
  const limitValue =
    limit === undefined || limit === null ? DEFAULT_UNITS_LIMIT : Number(limit);
  if (
    !Number.isInteger(limitValue) ||
    limitValue <= 0 ||
    limitValue > MAX_UNITS_LIMIT
  ) {
    throw new BenchProposalError(
      REFUSALS.CONFIG,
      `limit must be an integer between 1 and ${MAX_UNITS_LIMIT}, got ${limit}`,
    );
  }
  const kindValue =
    kind === null || kind === undefined ? null : trimmed(kind) || null;
  const queryValue =
    query === null || query === undefined ? null : trimmed(query) || null;
  const includeDeletedValue =
    includeDeleted === true || includeDeleted === "true";
  return {
    canonical,
    limit: limitValue,
    kind: kindValue,
    query: queryValue,
    includeDeleted: includeDeletedValue,
  };
}

/** Call bench MCP `domain_list` and return its raw domain rows. */
export async function fetchDomainList(opts = {}) {
  const payload = await callBenchMcpTool("domain_list", {}, {
    ...opts,
    clientName: "paas-bench-domain-list",
  });
  return domainRowsOfPayload(payload);
}

/** Domain list view: all domains + the three evaluation domains' availability. */
export async function domainListViewFromMcp(opts = {}) {
  return buildDomainListView(await fetchDomainList(opts));
}

async function fetchDomainUnitsWithEntry(req, opts) {
  const domainListRows = await fetchDomainList(opts);
  const entry = resolveDomainEntry(domainListRows, req.canonical);
  if (!entry) {
    throw new BenchProposalError(
      REFUSALS.SERVER,
      `domain_list does not contain benchmark domain ${req.canonical}`,
    );
  }
  const callArgs = { domain: entry.key, limit: req.limit };
  if (req.kind) callArgs.kind = req.kind;
  if (req.query) callArgs.query = req.query;
  if (req.includeDeleted) callArgs.include_deleted = true;
  const payload = await callBenchMcpTool("domain_units", callArgs, {
    ...opts,
    clientName: "paas-bench-domain-units",
  });
  return { domainListRows, entry, callArgs, rows: unitRowsOfPayload(payload) };
}

/**
 * Call bench MCP `domain_list` then `domain_units` for one evaluation domain
 * (resolving the live key from domain_list, e.g. ontology → data-ontology) and
 * return the raw unit rows. Invalid domain/limit is refused before any call.
 */
export async function fetchDomainUnits(args = {}, opts = {}) {
  const req = normalizeDomainUnitsRequest(args);
  const { rows } = await fetchDomainUnitsWithEntry(req, opts);
  return rows;
}

/**
 * Per-domain unit/coverage view over domain_list → domain_units (and, unless
 * `includeContext:false`, domain_context for full-domain unit counts).
 * A domain_context failure never discards the units — it is reported in
 * `context_error` and the coverage stays scoped to the returned page.
 */
export async function domainUnitsViewFromMcp(args = {}, opts = {}) {
  const req = normalizeDomainUnitsRequest(args);
  const { domainListRows, entry, rows } = await fetchDomainUnitsWithEntry(
    req,
    opts,
  );
  const domainListView = buildDomainListView(domainListRows);
  let context = null;
  let contextError = null;
  if (opts.includeContext !== false) {
    try {
      const payload = await callBenchMcpTool(
        "domain_context",
        { domain: entry.key },
        { ...opts, clientName: "paas-bench-domain-context" },
      );
      context =
        payload && typeof payload === "object" && !Array.isArray(payload)
          ? (payload.result ?? payload)
          : null;
    } catch (err) {
      contextError =
        err instanceof BenchProposalError
          ? `${err.kind}: ${err.message}`
          : String(err?.message ?? err);
    }
  }
  const view = buildDomainUnitsView(rows, {
    domain: req.canonical,
    domainKey: entry.key,
    kind: req.kind,
    query: req.query,
    context,
  });
  return {
    ...view,
    domain_list: {
      available_domains: domainListView.available_domains,
      missing_domains: domainListView.missing_domains,
      eval_domains: domainListView.eval_domains,
    },
    context_error: contextError,
  };
}
// ── 按域管理评测配置（us-bench-rubric-config）────────────────────────────────

function configStoreOpts(opts = {}) {
  return {
    path: opts.configPath ?? opts.domainConfigPath ?? opts.path,
    env: opts.env,
    at: opts.at,
  };
}

function configRefusal(message) {
  return new BenchProposalError(REFUSALS.CONFIG, message);
}

function promptRowsOfPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    for (const key of ["prompts", "result", "rows", "items"]) {
      if (Array.isArray(payload[key])) return payload[key];
    }
  }
  throw new BenchProposalError(
    REFUSALS.SERVER,
    "prompt_list answer was not a list of prompts",
  );
}

function promptRecordOfPayload(payload) {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    if (payload.result && typeof payload.result === "object" && !Array.isArray(payload.result)) {
      return payload.result;
    }
    if (payload.prompt && typeof payload.prompt === "object" && !Array.isArray(payload.prompt)) {
      return payload.prompt;
    }
    return payload;
  }
  throw new BenchProposalError(
    REFUSALS.SERVER,
    "prompt answer was not a prompt record",
  );
}

function requirePromptField(value, name, context) {
  const text = String(value ?? "").trim();
  if (!text) {
    throw configRefusal(`${context}: missing ${name}`);
  }
  return text;
}

function buildPromptCreateArgs(input = {}, context = "prompt_create") {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("prompt_create input must be an object");
  }
  const args = {
    name: requirePromptField(input.name, "name", context),
    contract_type: requirePromptField(
      input.contract_type ?? input.contractType,
      "contract_type",
      context,
    ),
    purpose: requirePromptField(input.purpose, "purpose", context),
    content: requirePromptField(input.content, "content", context),
  };
  if (input.description !== undefined && input.description !== null) {
    args.description = input.description;
  }
  const promptType = input.prompt_type ?? input.promptType;
  if (promptType !== undefined && promptType !== null) args.prompt_type = promptType;
  return args;
}

/** Call bench MCP `prompt_list` (optionally scoped to one domain's live key). */
export async function fetchPromptList({ domain = null } = {}, opts = {}) {
  const args = {};
  if (domain !== null && domain !== undefined) {
    const canonical = normalizeConfigDomain(domain);
    args.domain = DOMAIN_LIVE_KEYS[canonical];
  }
  const payload = await callBenchMcpTool("prompt_list", args, {
    ...opts,
    clientName: "paas-bench-prompt-list",
  });
  return promptRowsOfPayload(payload);
}

/** Call bench MCP `prompt_create` and return the created prompt record. */
export async function createPrompt(input = {}, opts = {}) {
  const args = buildPromptCreateArgs(input);
  const payload = await callBenchMcpTool("prompt_create", args, {
    ...opts,
    clientName: "paas-bench-prompt-create",
  });
  return promptRecordOfPayload(payload);
}

/** Call bench MCP `prompt_get` by name and return the full prompt record. */
export async function getPrompt(name, opts = {}) {
  const promptName = requirePromptField(name, "name", "prompt_get");
  const payload = await callBenchMcpTool("prompt_get", { name: promptName }, {
    ...opts,
    clientName: "paas-bench-prompt-get",
  });
  return promptRecordOfPayload(payload);
}

/** Call bench MCP `prompt_delete` by numeric prompt id. */
export async function deletePrompt(promptId, opts = {}) {
  const id = Number(promptId);
  if (!Number.isInteger(id) || id <= 0) {
    throw configRefusal(`prompt_delete requires a positive integer prompt_id, got ${promptId}`);
  }
  const payload = await callBenchMcpTool("prompt_delete", { prompt_id: id }, {
    ...opts,
    clientName: "paas-bench-prompt-delete",
  });
  return promptRecordOfPayload(payload);
}

function isPromptNotFound(err) {
  return (
    err instanceof BenchProposalError &&
    err.kind === REFUSALS.SERVER &&
    /not found/i.test(String(err.message ?? ""))
  );
}

/**
 * Create a prompt for one domain through prompt_create and bind it to that
 * domain's config slot only. Missing fields fall back to the domain's own
 * existing config; nothing is guessed from another domain.
 */
export async function createDomainPrompt(args = {}, opts = {}) {
  const canonical = normalizeConfigDomain(args.domain);
  const storeOpts = configStoreOpts(opts);
  const existing = getDomainEvalConfig(canonical, storeOpts);
  const spec = {
    name: args.name ?? existing?.prompt_name,
    contract_type:
      args.contract_type ??
      args.contractType ??
      existing?.prompt_contract_type ??
      existing?.contract_type,
    purpose: args.purpose ?? existing?.prompt_purpose,
    content: args.content ?? existing?.prompt_content,
    description: args.description ?? existing?.prompt_description,
    prompt_type: args.prompt_type ?? args.promptType ?? existing?.prompt_type,
  };
  const prompt = await createPrompt(spec, opts);
  const bound = bindDomainPromptInStore(canonical, prompt, storeOpts);
  return {
    domain: canonical,
    created: true,
    prompt,
    config: bound.view,
    config_path: bound.path,
  };
}

/**
 * Ensure the prompt configured for one domain exists upstream (prompt_get,
 * creating it with prompt_create when missing and the domain config carries
 * the prompt body/contract_type/purpose). Fails closed when config is missing
 * pieces needed to create the prompt.
 */
export async function ensureDomainPrompt(domain, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  const storeOpts = configStoreOpts(opts);
  const config = getDomainEvalConfig(canonical, storeOpts);
  if (!config || !config.prompt_name) {
    throw configRefusal(
      `domain ${canonical} has no prompt configured (set prompt / prompt_name first)`,
    );
  }
  try {
    const prompt = await getPrompt(config.prompt_name, opts);
    return { domain: canonical, created: false, prompt, prompt_name: config.prompt_name };
  } catch (err) {
    if (!isPromptNotFound(err)) throw err;
  }
  const spec = {
    name: config.prompt_name,
    contract_type: config.prompt_contract_type ?? config.contract_type,
    purpose: config.prompt_purpose,
    content: config.prompt_content,
    description: config.prompt_description,
    prompt_type: config.prompt_type,
  };
  const missing = ["contract_type", "purpose", "content"].filter(
    (field) => !String(spec[field] ?? "").trim(),
  );
  if (missing.length) {
    throw configRefusal(
      `domain ${canonical} prompt ${JSON.stringify(config.prompt_name)} not found upstream ` +
        `and config lacks ${missing.join(", ")} to create it`,
    );
  }
  const prompt = await createPrompt(spec, opts);
  const bound = bindDomainPromptInStore(canonical, prompt, storeOpts);
  return {
    domain: canonical,
    created: true,
    prompt,
    prompt_name: config.prompt_name,
    config: bound.view,
  };
}

/** Read the prompt configured for one domain via prompt_get. */
export async function getDomainPrompt(domain, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  const config = getDomainEvalConfig(canonical, configStoreOpts(opts));
  if (!config || !config.prompt_name) {
    throw configRefusal(
      `domain ${canonical} has no prompt configured (set prompt / prompt_name first)`,
    );
  }
  const prompt = await getPrompt(config.prompt_name, opts);
  return { domain: canonical, prompt_name: config.prompt_name, prompt };
}

/**
 * Delete the prompt configured for one domain: prompt_get resolves its id,
 * prompt_delete removes it, then only this domain's prompt binding is cleared.
 */
export async function deleteDomainPrompt(domain, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  const storeOpts = configStoreOpts(opts);
  const config = getDomainEvalConfig(canonical, storeOpts);
  if (!config || !config.prompt_name) {
    throw configRefusal(
      `domain ${canonical} has no prompt configured (set prompt / prompt_name first)`,
    );
  }
  const prompt = await getPrompt(config.prompt_name, opts);
  const promptId = Number(prompt?.id);
  if (!Number.isInteger(promptId) || promptId <= 0) {
    throw new BenchProposalError(
      REFUSALS.SERVER,
      `prompt_get for ${config.prompt_name} returned no usable id`,
    );
  }
  await deletePrompt(promptId, opts);
  const cleared = clearDomainPromptBindingInStore(canonical, storeOpts);
  return {
    domain: canonical,
    deleted: true,
    prompt_id: promptId,
    prompt_name: config.prompt_name,
    config: cleared.view,
    config_path: cleared.path,
  };
}

/**
 * Run one self-heal pipeline using a domain's configured rubric + prompt +
 * temperature. Refuses before any network call when the domain config is
 * missing/incomplete or an argument tries to override the domain's standard.
 */
export async function runDomainSelfHeal(domain, args = {}, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  const storeOpts = configStoreOpts(opts);
  const config = getDomainEvalConfig(canonical, storeOpts);
  if (!config) {
    throw configRefusal(
      `domain ${canonical} eval config not set (configure rubric_name / prompt / temperature / contract_type first)`,
    );
  }
  let runArgs;
  try {
    runArgs = buildSelfHealRunArgs(config, args);
  } catch (err) {
    if (err instanceof RangeError) throw configRefusal(err.message);
    throw err;
  }
  const ensured = await ensureDomainPrompt(canonical, opts);
  const raw = await callBenchMcpTool("self_heal_pipeline_run", runArgs, {
    ...opts,
    clientName: "paas-bench-domain-self-heal",
  });
  let receipt;
  try {
    receipt = normalizeDomainSelfHealReceipt(raw, { domain: canonical, config });
  } catch (err) {
    if (err instanceof RangeError || err instanceof TypeError) {
      throw new BenchProposalError(REFUSALS.SERVER, err.message);
    }
    throw err;
  }
  return {
    ...receipt,
    prompt_verified: true,
    prompt_created: ensured.created === true,
  };
}

/**
 * Call pipeline_list and return only the batches belonging to one domain's
 * configured rubric_name (acc-bench-rubric-2). Refuses before any network call
 * when the domain has no rubric_name configured.
 */
export async function pipelineListForDomain(domain, { limit = 20 } = {}, opts = {}) {
  const canonical = normalizeConfigDomain(domain);
  const listed = listDomainEvalConfigs(configStoreOpts(opts));
  const target = listed.by_domain[canonical];
  if (!target || !target.rubric_name) {
    throw configRefusal(
      `domain ${canonical} has no rubric_name configured (set rubric_name first)`,
    );
  }
  const siblingConfigs = listed.domains
    .filter((view) => view.domain !== canonical && view.rubric_name)
    .map((view) => ({ domain: view.domain, rubric_name: view.rubric_name }));
  const rows = await fetchPipelineList({ limit }, opts);
  return buildDomainPipelineListView(rows, target, { siblingConfigs });
}
