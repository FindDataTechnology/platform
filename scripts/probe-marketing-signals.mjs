#!/usr/bin/env node
// Probe the read-only marketing-signals MCP face for the
// `us-mkt-egress-failure-visible` / `us-mkt-overseas-signals` stories and
// (optionally) save a dated receipt.
//
// Usage:
//   node scripts/probe-marketing-signals.mjs [--sources a,b] [--limit 10] [--snapshot <payload.json>]
//   node scripts/probe-marketing-signals.mjs --from <payload.json>
//   node scripts/probe-marketing-signals.mjs --no-credentials --expect-failure --snapshot <payload.json>
//   node scripts/probe-marketing-signals.mjs --receipt <receipt.json> [--attempts 3] [--retry-delay-ms 2000]
//
// Token resolution (never printed): MARKETING_SIGNALS_MCP_TOKEN, then the
// local CLI registry key in ~/.facet/credentials.json (`key`). Endpoint:
// MARKETING_SIGNALS_MCP_URL or the gateway's marketing-signals route.
// `--no-credentials` sends the request without an Authorization header (to
// capture the credentials-missing failure path); `--expect-failure` exits 0
// only when the probe produced an explicit failed payload.
// `--receipt` captures tool list + overseas procurement signals + the
// credentials-missing failure probe into one dated structured receipt (token
// never written to it).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MARKETING_SIGNALS_URL,
  SIGNALS_SCHEMA,
  buildSignalsPayload,
  createMarketingSignalsClient,
  normalizeSignalsQuery,
  queryMarketingSignals,
  renderMarketingSignalsText,
} from "../lib/marketing-signals.js";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
};

function localRegistryKey() {
  try {
    const file = path.join(os.homedir(), ".facet", "credentials.json");
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof doc?.key === "string" && doc.key.trim() ? doc.key.trim() : null;
  } catch {
    return null;
  }
}

function summarize(payload, endpoint) {
  return {
    schema: payload.schema,
    endpoint: endpoint ?? null,
    status: payload.status,
    ok: payload.ok,
    query_succeeded: payload.query_succeeded,
    available: payload.available,
    captured_at: payload.captured_at,
    failed_hop: payload.failed_hop,
    failure: payload.failure,
    retry: payload.retry,
    count: payload.count,
    signal_sources: [...new Set((payload.signals ?? []).map((s) => s?.source).filter(Boolean))],
    source_failures: payload.source_failures,
    leads: (payload.leads ?? []).length,
    leads_complete: payload.leads_complete,
  };
}

function summarizePayload(payload) {
  return {
    schema: payload.schema ?? SIGNALS_SCHEMA,
    status: payload.status,
    ok: payload.ok,
    query_succeeded: payload.query_succeeded,
    available: payload.available,
    degraded: payload.degraded ?? false,
    captured_at: payload.captured_at ?? null,
    failed_hop: payload.failed_hop ?? null,
    failure: payload.failure ?? null,
    retry: payload.retry ?? null,
    count: payload.count ?? 0,
    signals: payload.signals ?? [],
    source_failures: payload.source_failures ?? [],
    leads: payload.leads ?? [],
    leads_complete: payload.leads_complete ?? false,
    answer: payload.answer ?? "",
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function toolDescriptor(tool) {
  return {
    name: tool?.name ?? null,
    description: tool?.description ?? null,
    input_schema: tool?.inputSchema ?? null,
  };
}

function responseHasUsableSignals(response) {
  if (!response || typeof response !== "object") return false;
  if (Array.isArray(response.signals) && response.signals.length > 0) return true;
  if (Array.isArray(response.entities)) {
    return response.entities.some((e) => Array.isArray(e?.signals) && e.signals.length > 0);
  }
  return false;
}

async function runProbe({ client, tool, args, attempts, retryDelayMs, timeoutMs, now, expectSignals = true }) {
  const query = normalizeSignalsQuery({ tool, ...args });
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const requestedAt = new Date(typeof now === "function" ? now() : Date.now()).toISOString();
    try {
      const response = await Promise.race([
        client.callTool(query.tool, query.args),
        new Promise((_, reject) => {
          const timer = setTimeout(() => {
            const err = new Error(`probe timed out after ${timeoutMs}ms`);
            err.name = "TimeoutError";
            err.code = "ETIMEDOUT";
            reject(err);
          }, timeoutMs);
          timer.unref?.();
        }),
      ]);
      const payload = buildSignalsPayload({
        response,
        query: { tool: query.tool, args: query.args, requested_at: requestedAt },
        now: Date.parse(requestedAt),
      });
      last = {
        tool: query.tool,
        args: query.args,
        attempts: attempt,
        requested_at: requestedAt,
        ok: payload.status === "ok",
        response,
        normalized: summarizePayload(payload),
      };
      if (!expectSignals || responseHasUsableSignals(response)) return last;
    } catch (err) {
      const queryMeta = { tool: query.tool, args: query.args, requested_at: requestedAt };
      const failed = await queryMarketingSignals({
        client: {
          async initialize() {},
          async listTools() {
            return [{ name: query.tool }];
          },
          async callTool() {
            throw err;
          },
        },
        query: queryMeta,
        now: Date.parse(requestedAt),
        timeoutMs,
      });
      last = {
        tool: query.tool,
        args: query.args,
        attempts: attempt,
        requested_at: requestedAt,
        ok: false,
        error: { code: err?.code ?? null, status: err?.status ?? null, message: String(err?.message || err).slice(0, 500) },
        normalized: summarizePayload(failed),
      };
    }
    if (attempt < attempts) await sleep(retryDelayMs);
  }
  return last;
}

async function captureReceipt({ url, token, timeoutMs, attempts, retryDelayMs, now }) {
  const client = createMarketingSignalsClient({ url, token, timeoutMs });
  let tools = [];
  let toolsError = null;
  try {
    tools = await client.listTools();
  } catch (err) {
    toolsError = { code: err?.code ?? null, status: err?.status ?? null, message: String(err?.message || err).slice(0, 300) };
  }
  const toolNames = tools.map((t) => t?.name).filter(Boolean).sort();
  const toolMap = {};
  for (const tool of tools) {
    if (tool?.name) toolMap[tool.name] = toolDescriptor(tool);
  }

  const probes = {};
  const probeDefs = [
    ["signals_recent_overseas", "signals_recent", { sources: ["worldbank-procnotices"], limit_per_source: 10 }, true],
    ["signals_recent_default", "signals_recent", { limit_per_source: 10 }, true],
    ["signals_recent_with_ted", "signals_recent", { sources: ["ted", "worldbank-procnotices"], limit_per_source: 10 }, true],
    ["signals_by_entity_overseas", "signals_by_entity", { sources: ["worldbank-procnotices"], limit_per_source: 10 }, true],
    ["signals_by_entity_default", "signals_by_entity", { limit_per_source: 10 }, true],
  ];
  for (const [key, tool, args, expectSignals] of probeDefs) {
    if (toolNames.length > 0 && !toolNames.includes(tool)) {
      probes[key] = { tool, args, ok: false, error: { code: "MCP_TOOL_NOT_REGISTERED", message: `tool ${tool} not registered` } };
      continue;
    }
    probes[key] = await runProbe({ client, tool, args, attempts, retryDelayMs, timeoutMs, now, expectSignals });
  }

  // Credential-missing path: same endpoint, no bearer token. Recorded as a
  // live failure probe; the normalized payload must be failed with zero rows.
  const noTokenClient = createMarketingSignalsClient({ url, token: null, timeoutMs: Math.min(timeoutMs, 20000) });
  let missingRaw;
  try {
    await noTokenClient.listTools();
    missingRaw = { ok: true };
  } catch (err) {
    missingRaw = {
      ok: false,
      code: err?.code ?? null,
      status: err?.status ?? null,
      message: String(err?.message || err).slice(0, 300),
    };
  }
  const missingPayload = await queryMarketingSignals({
    client: createMarketingSignalsClient({ url, token: null, timeoutMs: Math.min(timeoutMs, 20000) }),
    query: { sources: ["worldbank-procnotices"] },
    now,
    retryAfterSec: 30,
    timeoutMs: Math.min(timeoutMs, 20000),
  });
  probes.missing_credentials = {
    attempted_at: new Date(typeof now === "function" ? now() : Date.now()).toISOString(),
    token_configured: false,
    raw: missingRaw,
    normalized: summarizePayload(missingPayload),
  };

  return {
    schema: "marketing.signals-receipt/v1",
    captured_at: new Date(typeof now === "function" ? now() : Date.now()).toISOString(),
    endpoint: url,
    tool_names: toolNames,
    tools: toolMap,
    tools_error: toolsError,
    probes,
    note: "只陈述可查公开事实；无对外触达能力。token 不入回执。",
  };
}

async function main() {
  const fromPath = arg("from");
  const snapshotPath = arg("snapshot");
  const receiptPath = arg("receipt");
  const noCredentials = process.argv.includes("--no-credentials");
  const expectFailure = process.argv.includes("--expect-failure");
  if (fromPath) {
    const payload = JSON.parse(fs.readFileSync(fromPath, "utf8"));
    console.log(JSON.stringify({ ...summarize(payload), answer: payload.answer ?? renderMarketingSignalsText(payload) }, null, 2));
    return;
  }
  const url = String(process.env.MARKETING_SIGNALS_MCP_URL || DEFAULT_MARKETING_SIGNALS_URL).trim();
  const token = noCredentials ? null : process.env.MARKETING_SIGNALS_MCP_TOKEN?.trim() || localRegistryKey();

  if (receiptPath) {
    const timeoutMs = Number(arg("timeout-ms")) || 45_000;
    const attempts = Math.max(1, Number(arg("attempts")) || 3);
    const retryDelayMs = Math.max(0, Number(arg("retry-delay-ms")) || 2000);
    // The receipt always captures the missing-credential probe, so it does not
    // require a token to run; when present the token is only used for the
    // authorized probes.
    const receipt = await captureReceipt({ url, token, timeoutMs, attempts, retryDelayMs, now: Date.now });
    fs.mkdirSync(path.dirname(path.resolve(receiptPath)), { recursive: true });
    fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    const overseas = receipt.probes.signals_recent_overseas?.normalized;
    console.log(
      JSON.stringify(
        {
          receipt: receiptPath,
          captured_at: receipt.captured_at,
          tool_names: receipt.tool_names,
          signals_recent_overseas: overseas
            ? { status: overseas.status, count: overseas.count, sources: [...new Set(overseas.signals.map((s) => s?.source))] }
            : null,
          signals_recent_with_ted: receipt.probes.signals_recent_with_ted?.normalized
            ? {
                status: receipt.probes.signals_recent_with_ted.normalized.status,
                count: receipt.probes.signals_recent_with_ted.normalized.count,
                source_failures: receipt.probes.signals_recent_with_ted.normalized.source_failures,
              }
            : null,
          signals_by_entity_overseas: receipt.probes.signals_by_entity_overseas?.normalized
            ? {
                status: receipt.probes.signals_by_entity_overseas.normalized.status,
                count: receipt.probes.signals_by_entity_overseas.normalized.count,
              }
            : null,
          signals_by_entity_default: receipt.probes.signals_by_entity_default?.normalized
            ? {
                status: receipt.probes.signals_by_entity_default.normalized.status,
                count: receipt.probes.signals_by_entity_default.normalized.count,
              }
            : null,
          missing_credentials: receipt.probes.missing_credentials?.normalized
            ? {
                status: receipt.probes.missing_credentials.normalized.status,
                failure_code: receipt.probes.missing_credentials.normalized.failure?.code,
                signals: receipt.probes.missing_credentials.normalized.signals.length,
              }
            : null,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (!noCredentials && !token) {
    console.error("missing token: set MARKETING_SIGNALS_MCP_TOKEN or provide ~/.facet/credentials.json key (or pass --no-credentials to capture the failure path)");
    process.exit(2);
  }
  const timeoutMs = Number(arg("timeout-ms")) || 45_000;
  const sourcesArg = arg("sources");
  const limitArg = arg("limit");
  const query = {
    ...(sourcesArg ? { sources: sourcesArg } : {}),
    ...(limitArg ? { limit_per_source: limitArg } : {}),
  };
  const client = createMarketingSignalsClient({ url, token, timeoutMs });
  const payload = await queryMarketingSignals({ client, query, timeoutMs, retryAfterSec: 30 });
  if (snapshotPath) {
    fs.mkdirSync(path.dirname(path.resolve(snapshotPath)), { recursive: true });
    fs.writeFileSync(snapshotPath, `${JSON.stringify(payload, null, 2)}\n`);
  }
  console.log(JSON.stringify({ ...summarize(payload, url), answer: payload.answer }, null, 2));
  const failed = payload.status === "failed";
  if (expectFailure ? !failed : failed) process.exit(1);
}

main().catch((err) => {
  console.error(`probe-marketing-signals failed: ${err?.message || err}`);
  process.exit(1);
});