// Marketing overseas signals readout — calls the read-only
// `marketing-signals` MCP face (signals_recent / signals_by_entity) and makes
// failure states explicit.
//
// The story this serves is `us-mkt-egress-failure-visible`:
//   - an egress layer timeout MUST return an explicit failed state naming the
//     hop that failed (`failed_hop = "egress"`), with a retry window;
//   - it MUST NOT be collapsed into "query succeeded but returned no rows";
//   - a retry after the egress layer recovers MUST return signals, and a
//     failed query MUST NOT publish partial leads.
//
// The MCP face's measured shapes (2026-12-28 live probe):
//   signals_recent({sources?, limit_per_source?}) ->
//     {status:"ok", count, signals:[{source, entity, event, date, line,
//      capability, signal, detail}], source_failures:[{source, reason}], note}
// A source failure is surfaced in `source_failures`; when no signal survives
// and a failure is present we classify the response as `failed`, never `empty`.

import { createMarketPublicClient } from "./market-concept-read.js";

export const SIGNALS_SCHEMA = "marketing.signals/v1";
export const DEFAULT_MARKETING_SIGNALS_URL = "https://mcp.finddatatech.cloud/marketing-signals/mcp";
export const MARKETING_SIGNALS_TOOLS = Object.freeze(["signals_recent", "signals_by_entity"]);
export const DEFAULT_RETRY_AFTER_SEC = 30;
export const DEFAULT_LIMIT_PER_SOURCE = 10;
export const MAX_LIMIT_PER_SOURCE = 50;

export const HOP_MCP = "marketing-signals-mcp";
export const HOP_EGRESS = "egress";
export const HOP_OVERSEAS_SOURCE = "overseas-source";

export const HOP_LABELS = Object.freeze({
  [HOP_MCP]: Object.freeze({ zh: "营销信号 MCP（marketing-signals）", en: "Marketing-signals MCP" }),
  [HOP_EGRESS]: Object.freeze({ zh: "出口层（fd-proxy-service）", en: "Egress layer (fd-proxy-service)" }),
  [HOP_OVERSEAS_SOURCE]: Object.freeze({ zh: "境外数据源", en: "Overseas data source" }),
});

export function hopLabel(hop, zh = true) {
  const label = HOP_LABELS[hop];
  if (!label) return hop ? String(hop) : "";
  return zh ? label.zh : label.en;
}

export function createMarketingSignalsClient({
  url = DEFAULT_MARKETING_SIGNALS_URL,
  token = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20_000,
  clientInfo = { name: "facet-marketing-signals", version: "1.0" },
} = {}) {
  return createMarketPublicClient({ url, token, fetchImpl, timeoutMs, clientInfo });
}

function invalidQuery(message) {
  const err = new Error(message);
  err.code = "INVALID_QUERY";
  return err;
}

/**
 * Normalize HTTP/CLI query input into `{tool, args}`.
 * `sources` accepts either a comma-separated string or an array.
 */
export function normalizeSignalsQuery(input = {}) {
  const nestedArgs = input?.args && typeof input.args === "object" ? input.args : null;
  const tool = String(input?.tool ?? "signals_recent").trim() || "signals_recent";
  if (!MARKETING_SIGNALS_TOOLS.includes(tool)) {
    throw invalidQuery(`unknown signals tool: ${tool} (allowed: ${MARKETING_SIGNALS_TOOLS.join(", ")})`);
  }
  let sources = null;
  const rawSources = input?.sources ?? nestedArgs?.sources;
  if (Array.isArray(rawSources)) {
    sources = rawSources.map((s) => String(s).trim()).filter(Boolean);
  } else if (typeof rawSources === "string" && rawSources.trim()) {
    sources = rawSources
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (sources) sources = [...new Set(sources)];
  const rawLimit = input?.limit_per_source ?? nestedArgs?.limit_per_source;
  let limitPerSource = DEFAULT_LIMIT_PER_SOURCE;
  if (rawLimit !== undefined && rawLimit !== null && rawLimit !== "") {
    limitPerSource = Number(rawLimit);
    if (!Number.isFinite(limitPerSource) || !Number.isInteger(limitPerSource) || limitPerSource < 1 || limitPerSource > MAX_LIMIT_PER_SOURCE) {
      throw invalidQuery(`limit_per_source must be an integer between 1 and ${MAX_LIMIT_PER_SOURCE}`);
    }
  }
  const args = { limit_per_source: limitPerSource };
  if (sources && sources.length > 0) args.sources = sources;
  return { tool, args };
}

function errorMessage(err) {
  return String(err?.message ?? err ?? "signals query failed").slice(0, 300);
}

function relabel(message) {
  return message.replace(/market-public/g, "marketing-signals");
}

export function isTimeoutError(err) {
  const name = String(err?.name ?? "");
  const code = err?.code;
  const message = errorMessage(err);
  return (
    name === "AbortError" ||
    name === "TimeoutError" ||
    code === "ABORT_ERR" ||
    code === "ETIMEDOUT" ||
    code === 20 ||
    String(code) === "20" ||
    Number(err?.status) === 504 ||
    /timed?\s*out|timeout|aborted|abort/i.test(message)
  );
}

/**
 * Map a thrown MCP/fetch error to the hop where it failed.
 * `phase === "connect"` covers initialize / tools/list (the MCP hop itself);
 * `phase === "call"` covers the tool call, where an abort/timeout means the
 * request reached marketing-signals and waited on the egress layer.
 */
export function classifySignalsError(err, { phase = "call" } = {}) {
  const status = Number(err?.status);
  const rawCode = String(err?.code ?? "");
  const message = relabel(errorMessage(err));

  if (isTimeoutError(err) || status === 504) {
    if (phase === "connect") {
      return { hop: HOP_MCP, code: "MCP_TIMEOUT", message, retryable: true };
    }
    return { hop: HOP_EGRESS, code: "EGRESS_TIMEOUT", message, retryable: true };
  }
  if (rawCode === "MCP_CREDENTIALS_MISSING") {
    return {
      hop: HOP_MCP,
      code: "MCP_CREDENTIALS_MISSING",
      message: /凭据/.test(message) ? message : `凭据缺失：${message}`,
      retryable: false,
      credentials_missing: true,
    };
  }
  if (rawCode === "MCP_UNAUTHORIZED" || status === 401 || status === 403) {
    const detail = /凭据|credential/i.test(message) ? message : `${message}（凭据缺失或无效）`;
    return { hop: HOP_MCP, code: "MCP_UNAUTHORIZED", message: detail, retryable: false, credentials_missing: true };
  }
  if (rawCode === "MCP_TOOL_NOT_REGISTERED") {
    return { hop: HOP_MCP, code: "MCP_TOOL_NOT_REGISTERED", message, retryable: false };
  }
  if (rawCode === "MCP_CLIENT_MISSING") {
    return { hop: HOP_MCP, code: "MCP_CLIENT_MISSING", message, retryable: false };
  }
  if (rawCode === "MCP_TOOL_ERROR") {
    if (/egress|proxy|fd-proxy|timed?\s*out|timeout|upstream|source/i.test(message)) {
      return { hop: HOP_EGRESS, code: "EGRESS_ERROR", message, retryable: true };
    }
    return { hop: HOP_MCP, code: "MCP_TOOL_ERROR", message, retryable: true };
  }
  if (rawCode === "MCP_RPC_ERROR") {
    return { hop: HOP_MCP, code: "MCP_RPC_ERROR", message, retryable: true };
  }
  if (rawCode === "MCP_HTTP_ERROR") {
    return { hop: HOP_MCP, code: "MCP_HTTP_ERROR", message, retryable: true };
  }
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|fetch failed|network/i.test(`${rawCode} ${message}`)) {
    return { hop: HOP_MCP, code: "MCP_UNREACHABLE", message, retryable: true };
  }
  return { hop: HOP_MCP, code: "SIGNALS_QUERY_FAILED", message, retryable: true };
}

/** Classify one `source_failures[]` entry from the upstream response. */
export function classifySourceFailure(entry) {
  const source = entry && typeof entry === "object" && entry.source != null ? String(entry.source) : null;
  const rawReason = entry && typeof entry === "object" ? entry.reason ?? entry.error ?? entry.message : entry;
  const reason = String(rawReason ?? "source failure").slice(0, 300);
  if (/timeout|timed?\s*out|abort|deadline|etimedout/i.test(reason)) {
    return { source, reason, failed_hop: HOP_EGRESS, code: "EGRESS_TIMEOUT", retryable: true };
  }
  if (/egress|proxy|fd-proxy|transport|network|connect|connection\s*refused|unreachable|urlopen|取数失败|upstream|502|503|504|failed to fetch/i.test(reason)) {
    return { source, reason, failed_hop: HOP_EGRESS, code: "EGRESS_ERROR", retryable: true };
  }
  return { source, reason, failed_hop: HOP_OVERSEAS_SOURCE, code: "SOURCE_FAILURE", retryable: true };
}

/** Derive complete lead candidates from returned signal rows (never partial). */
export function deriveLeadCandidates(signals = []) {
  return (Array.isArray(signals) ? signals : [])
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      source: s.source ?? null,
      entity: s.entity ?? null,
      event: s.event ?? null,
      date: s.date ?? null,
      line: s.line ?? null,
      capability: s.capability ?? null,
      signal: s.signal ?? null,
    }));
}

function isoAt(ms) {
  return new Date(ms).toISOString();
}

function retryInfo({ retryable, retryAfterSec, nowMs }) {
  if (!retryable) {
    return {
      retryable: false,
      retry_after_sec: null,
      retry_after_at: null,
      hint: "需先修复上游凭据/配置后再重试",
    };
  }
  const sec = Number.isFinite(Number(retryAfterSec)) && Number(retryAfterSec) > 0 ? Number(retryAfterSec) : DEFAULT_RETRY_AFTER_SEC;
  return {
    retryable: true,
    retry_after_sec: sec,
    retry_after_at: isoAt(nowMs + sec * 1000),
    hint: `建议 ${sec} 秒后重试；出口层恢复后重跑同一查询`,
  };
}

function buildHops({ mcpOk, status, failedHop, sourceFailures }) {
  const failureDetail = sourceFailures.length
    ? sourceFailures.map((f) => `${f.source ?? "?"}: ${f.reason}`).join("; ")
    : null;
  const egressOk = status !== "failed" && failedHop !== HOP_EGRESS;
  const sourceOk = !(failedHop === HOP_OVERSEAS_SOURCE) && sourceFailures.length === 0;
  return [
    {
      name: HOP_MCP,
      label: hopLabel(HOP_MCP, false),
      ok: mcpOk !== false,
      detail: mcpOk === false ? "initialize / tools/list failed" : "initialize / tools/list ok",
    },
    {
      name: HOP_EGRESS,
      label: hopLabel(HOP_EGRESS, false),
      ok: egressOk,
      detail: failedHop === HOP_EGRESS ? failureDetail || "egress timeout/failure" : failureDetail || (status === "failed" ? "skipped" : "ok"),
    },
    {
      name: HOP_OVERSEAS_SOURCE,
      label: hopLabel(HOP_OVERSEAS_SOURCE, false),
      ok: sourceOk,
      detail: sourceFailures.length
        ? sourceFailures.map((f) => f.source ?? "?").join(", ")
        : status === "failed"
          ? "skipped/failed upstream"
          : "ok",
    },
  ];
}

/**
 * Normalize signal rows from either measured tool shape:
 *   signals_recent    -> { signals: [{source, entity, event, date, ...}] }
 *   signals_by_entity -> { entity_count, entities: [{entity, signals: [...]}] }
 */
export function extractSignalRows(response) {
  if (Array.isArray(response?.signals)) {
    return response.signals.filter((s) => s && typeof s === "object");
  }
  if (Array.isArray(response?.entities)) {
    const rows = [];
    for (const group of response.entities) {
      if (!group || typeof group !== "object" || !Array.isArray(group.signals)) continue;
      for (const s of group.signals) {
        if (!s || typeof s !== "object") continue;
        rows.push(group.entity && !s.entity ? { ...s, entity: group.entity } : s);
      }
    }
    return rows;
  }
  return [];
}

/**
 * Build the visitor-facing payload from an upstream tool response. Pure.
 * Status is one of:
 *   ok       — signals returned and no source failed
 *   empty    — query succeeded but there are genuinely no signals
 *   partial  — some signals returned, but at least one source failed
 *   failed   — no signals and an upstream/egress failure is present
 */
export function buildSignalsPayload({
  response,
  query = null,
  now = Date.now,
  retryAfterSec = DEFAULT_RETRY_AFTER_SEC,
  mcpOk = true,
  startedAt = null,
} = {}) {
  const nowMs = typeof now === "function" ? now() : Number(now);
  const capturedAt = isoAt(Number.isFinite(nowMs) ? nowMs : Date.now());
  const rawSignals = extractSignalRows(response);
  const rawFailures = Array.isArray(response?.source_failures) ? response.source_failures : [];
  const sourceFailures = rawFailures.map(classifySourceFailure);
  const upstreamError = /^(error|failed|unavailable)$/i.test(String(response?.status ?? ""));

  let status = "ok";
  let failedHop = null;
  let failure = null;

  if (rawSignals.length === 0 && (sourceFailures.length > 0 || upstreamError)) {
    status = "failed";
    const first = sourceFailures[0] ?? null;
    failedHop = first?.failed_hop ?? HOP_EGRESS;
    const code = first?.code ?? (upstreamError ? "EGRESS_ERROR" : "SOURCE_FAILURE");
    const message = first
      ? `source ${first.source ?? "unknown"} failed: ${first.reason}`
      : String(response?.error ?? response?.message ?? "marketing-signals upstream returned an error").slice(0, 300);
    const retry = retryInfo({ retryable: first ? first.retryable : true, retryAfterSec, nowMs });
    failure = {
      hop: failedHop,
      hop_label: hopLabel(failedHop),
      code,
      message,
      retryable: retry.retryable,
      retry_after_sec: retry.retry_after_sec,
      retry_after_at: retry.retry_after_at,
    };
  } else if (rawSignals.length === 0) {
    status = "empty";
  } else if (sourceFailures.length > 0 || upstreamError) {
    status = "partial";
    const first = sourceFailures[0] ?? null;
    failedHop = first?.failed_hop ?? HOP_EGRESS;
    const code = first?.code ?? "EGRESS_ERROR";
    const message = first
      ? `source ${first.source ?? "unknown"} failed: ${first.reason}`
      : String(response?.error ?? response?.message ?? "marketing-signals upstream returned an error").slice(0, 300);
    const retry = retryInfo({ retryable: first ? first.retryable : true, retryAfterSec, nowMs });
    failure = {
      hop: failedHop,
      hop_label: hopLabel(failedHop),
      code,
      message,
      retryable: retry.retryable,
      retry_after_sec: retry.retry_after_sec,
      retry_after_at: retry.retry_after_at,
    };
  }

  const retry = failure
    ? retryInfo({ retryable: failure.retryable, retryAfterSec, nowMs })
    : null;
  const leadsComplete = status === "ok";
  const payload = {
    schema: SIGNALS_SCHEMA,
    status,
    ok: status !== "failed",
    query_succeeded: status !== "failed",
    available: status !== "failed",
    degraded: status === "partial",
    captured_at: capturedAt,
    query: query
      ? {
          tool: query.tool,
          args: query.args,
          requested_at: query.requested_at ?? isoAt(startedAt ?? nowMs),
        }
      : null,
    count: rawSignals.length,
    signals: rawSignals,
    source_failures: sourceFailures,
    failed_hop: failedHop,
    failure,
    retry,
    hops: buildHops({ mcpOk, status, failedHop, sourceFailures }),
    leads: leadsComplete ? deriveLeadCandidates(rawSignals) : [],
    leads_complete: leadsComplete,
    partial_results: false,
    note: response?.note ?? "只陈述可查公开事实；无对外触达能力。",
  };
  payload.answer = renderMarketingSignalsText(payload);
  return payload;
}

/** Build an explicit failed payload from a thrown error (never an empty result). */
export function buildSignalsFailure({
  error,
  phase = "call",
  query = null,
  now = Date.now,
  retryAfterSec = DEFAULT_RETRY_AFTER_SEC,
  mcpOk = false,
  startedAt = null,
} = {}) {
  const nowMs = typeof now === "function" ? now() : Number(now);
  const normalizedNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const capturedAt = isoAt(normalizedNow);
  const classified = classifySignalsError(error, { phase });
  const retry = retryInfo({ retryable: classified.retryable, retryAfterSec, nowMs: normalizedNow });
  const failure = {
    hop: classified.hop,
    hop_label: hopLabel(classified.hop),
    code: classified.code,
    message: classified.message,
    retryable: retry.retryable,
    credentials_missing: classified.credentials_missing === true,
    retry_after_sec: retry.retry_after_sec,
    retry_after_at: retry.retry_after_at,
  };
  const payload = {
    schema: SIGNALS_SCHEMA,
    status: "failed",
    ok: false,
    query_succeeded: false,
    available: false,
    degraded: false,
    captured_at: capturedAt,
    query: query
      ? {
          tool: query.tool,
          args: query.args,
          requested_at: query.requested_at ?? isoAt(startedAt ?? normalizedNow),
        }
      : null,
    count: 0,
    signals: [],
    source_failures: [],
    failed_hop: classified.hop,
    failure,
    retry,
    hops: buildHops({ mcpOk, status: "failed", failedHop: classified.hop, sourceFailures: [] }),
    leads: [],
    leads_complete: false,
    partial_results: false,
    note: "只陈述可查公开事实；无对外触达能力。",
  };
  payload.answer = renderMarketingSignalsText(payload);
  return payload;
}

/** Human-readable answer: failure and empty must read differently. */
export function renderMarketingSignalsText(payload = {}) {
  const when = payload.captured_at ?? "";
  const lines = [];
  if (payload.status === "failed") {
    lines.push(`境外信号查询失败（不是「没有信号」）· ${when}`);
    lines.push(`失败跳：${payload.failure?.hop_label ?? hopLabel(payload.failed_hop)}（${payload.failed_hop ?? "unknown"}）`);
    lines.push(`错误：${payload.failure?.code ?? "UNKNOWN"} — ${payload.failure?.message ?? ""}`);
    if (payload.failure?.credentials_missing) {
      lines.push("凭据缺失或无效：境外信号查询需要有效凭据（MARKETING_SIGNALS_MCP_TOKEN），未返回任何信号行。");
    }
    const r = payload.retry;
    if (r?.retryable) {
      lines.push(`重试时机：建议 ${r.retry_after_sec} 秒后重试（最早 ${r.retry_after_at}）；出口层恢复后重跑同一查询。`);
    } else {
      lines.push(`重试时机：${r?.hint ?? "暂不可重试"}`);
    }
    if (payload.source_failures?.length) {
      lines.push(`失败来源：${payload.source_failures.map((f) => `${f.source ?? "?"}（${f.reason}）`).join("；")}`);
    }
    lines.push("失败期间的查询不产生半截线索（leads=0）。");
    return lines.join("\n");
  }
  if (payload.status === "empty") {
    lines.push(`境外信号查询成功，但没有信号（0 条）· ${when}`);
    const sources = payload.query?.args?.sources;
    lines.push(`查询范围：${Array.isArray(sources) && sources.length ? sources.join(",") : "默认已验证源"}`);
    lines.push("这是「查询成功但无结果」，不是取回失败。");
    return lines.join("\n");
  }
  lines.push(
    `境外信号${payload.status === "partial" ? "（部分来源失败）" : ""}（${payload.count ?? 0} 条）· ${when}`,
  );
  if (!Array.isArray(payload.signals) || payload.signals.length === 0) {
    lines.push("- （无信号）");
  } else {
    for (const s of payload.signals) {
      const entity = s.entity ? `${s.entity} · ` : "";
      lines.push(`- ${s.date ?? "日期未知"} · ${s.source ?? "来源未知"} · ${entity}${s.event ?? s.signal ?? ""}`);
    }
  }
  if (payload.status === "partial" && payload.failure) {
    lines.push(
      `部分来源失败：${payload.failure.hop_label ?? hopLabel(payload.failed_hop)}（${payload.failure.code ?? "ERROR"}）— ${payload.failure.message ?? ""}`,
    );
    if (payload.retry?.retryable) {
      lines.push(`重试时机：建议 ${payload.retry.retry_after_sec} 秒后重试（最早 ${payload.retry.retry_after_at}）。`);
    }
  }
  return lines.join("\n");
}

function withTimeout(promise, timeoutMs, label) {
  const ms = Number(timeoutMs);
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve(promise);
  let timer = null;
  const timed = Promise.resolve(promise);
  // Avoid an unhandled rejection from the losing promise after the timeout wins.
  timed.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.name = "TimeoutError";
      err.code = "ETIMEDOUT";
      reject(err);
    }, ms);
  });
  return Promise.race([timed, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Query the marketing-signals MCP face.
 * `leadSink` (optional) receives complete lead candidates ONLY when the query
 * returned a complete `ok` result; a failed (or partial) query never calls it.
 */
export async function queryMarketingSignals({
  client,
  query: queryInput = {},
  now = Date.now,
  retryAfterSec = DEFAULT_RETRY_AFTER_SEC,
  timeoutMs = 20_000,
  leadSink = null,
} = {}) {
  const nowMs = typeof now === "function" ? now() : Number(now);
  const normalizedNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const query = normalizeSignalsQuery(queryInput);
  const queryMeta = {
    tool: query.tool,
    args: query.args,
    requested_at: isoAt(normalizedNow),
  };

  if (!client || typeof client.callTool !== "function") {
    const err = new Error("marketing-signals client unavailable");
    err.code = "MCP_CLIENT_MISSING";
    return buildSignalsFailure({ error: err, phase: "connect", query: queryMeta, now: normalizedNow, retryAfterSec, startedAt: normalizedNow });
  }

  // Hop 1: MCP handshake + tool registration.
  try {
    if (typeof client.initialize === "function") {
      await withTimeout(client.initialize(), timeoutMs, "marketing-signals initialize");
    }
    if (typeof client.listTools === "function") {
      const tools = await withTimeout(client.listTools(), timeoutMs, "marketing-signals tools/list");
      const names = (Array.isArray(tools) ? tools : []).map((t) => t?.name).filter(Boolean);
      if (names.length > 0 && !names.includes(query.tool)) {
        const err = new Error(`tool ${query.tool} not registered on marketing-signals (tools: ${names.join(", ")})`);
        err.code = "MCP_TOOL_NOT_REGISTERED";
        throw err;
      }
    }
  } catch (err) {
    return buildSignalsFailure({ error: err, phase: "connect", query: queryMeta, now: normalizedNow, retryAfterSec, startedAt: normalizedNow });
  }

  // Hop 2: tool call, where a timeout means the egress layer did not answer.
  let response;
  try {
    response = await withTimeout(client.callTool(query.tool, query.args), timeoutMs, `${query.tool} (egress)`);
  } catch (err) {
    return buildSignalsFailure({ error: err, phase: "call", query: queryMeta, now: normalizedNow, retryAfterSec, startedAt: normalizedNow, mcpOk: true });
  }
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    const err = new Error("marketing-signals returned an unexpected non-object response");
    err.code = "MCP_TOOL_ERROR";
    return buildSignalsFailure({ error: err, phase: "call", query: queryMeta, now: normalizedNow, retryAfterSec, startedAt: normalizedNow, mcpOk: true });
  }

  const payload = buildSignalsPayload({
    response,
    query: queryMeta,
    now: normalizedNow,
    retryAfterSec,
    mcpOk: true,
    startedAt: normalizedNow,
  });
  if (payload.status === "ok" && typeof leadSink === "function" && payload.leads.length > 0) {
    await leadSink(payload.leads);
  }
  return payload;
}

export async function fetchMarketingSignals({ client, ...options } = {}) {
  return queryMarketingSignals({ client, ...options });
}