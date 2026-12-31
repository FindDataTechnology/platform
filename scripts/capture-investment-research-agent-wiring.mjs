#!/usr/bin/env node
// Capture a dated agent-direct MCP receipt for product-blueprints/investment-research.yaml
// story `us-inv-agent-wiring` (acc-inv-wire-1 / acc-inv-wire-2).
//
// The connection is NOT hand-rolled from a bare URL: it goes through the same
// agent wiring path a session uses — `buildWorkMcpPlan` (facet/cli/work-mcp.mjs)
// turns a capability-set/1 selection of `fd-daas-mcp` into ACP `mcpServers`
// rows, taking `configTemplate.url` from the tracked market-catalog.json and
// attaching the operator's own Bearer invocation key (FACET_MCP_KEY or
// ~/.facet/credentials.json; never written to the receipt).
//
// The row's URL + Authorization header are then used to speak Streamable-HTTP
// MCP: initialize → notifications/initialized → tools/list → tools/call
// alerts_list_series twice in a row. The receipt stores the full series arrays
// of both calls so the story probe (scripts/test-investment-research-stories.mjs)
// can assert caliber parity and latest_date monotonic non-regression offline.
//
// Usage: node scripts/capture-investment-research-agent-wiring.mjs
// Exit: 0=captured | 2=missing credential / wiring/transport not usable
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorkMcpPlan, resolveMcpInvocationKey } from "../facet/cli/work-mcp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/agent-direct-alerts-list-series-2026-12-27.json";
const ACTIVE_RECEIPT_PATH = path.join(ROOT, "openspec/changes/investment-research-agent-wiring-evidence", RECEIPT_REL);
const RECEIPT_PATH = (() => {
  if (fs.existsSync(ACTIVE_RECEIPT_PATH)) return ACTIVE_RECEIPT_PATH;
  try {
    const dir = fs.readdirSync(path.join(ROOT, "openspec/changes/archive"))
      .find((n) => n.endsWith("-investment-research-agent-wiring-evidence"));
    if (dir) return path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
  } catch { /* archive dir not present yet */ }
  return ACTIVE_RECEIPT_PATH;
})();

const CAPABILITY_SET = {
  schema: "capability-set/1",
  selected: [
    {
      id: "pack:柏讯 · 投研三镜头:mcp.fd-daas-mcp",
      kind: "mcp",
      pack: "柏讯 · 投研三镜头",
      ref: "fd-daas-mcp",
      summary: "fd-daas-mcp",
    },
  ],
};

function fail(code, msg) {
  console.error(`capture-investment-research-agent-wiring: ${code}: ${msg}`);
  process.exit(2);
}

function parseRpcPayload(contentType, text) {
  if ((contentType || "").includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      try {
        const doc = JSON.parse(raw);
        if (doc && (doc.result !== undefined || doc.error !== undefined)) return doc;
      } catch { /* keep scanning */ }
    }
    throw new Error("SSE response carried no JSON-RPC payload");
  }
  return JSON.parse(text);
}

async function main() {
  const key = resolveMcpInvocationKey({ env: process.env });
  if (!key) {
    fail("NO_CREDENTIAL", "no FACET_MCP_KEY and no ~/.facet/credentials.json key — refusing to fabricate a receipt");
  }

  // Real agent wiring path: capability-set/1 → ACP mcpServers row.
  const plan = buildWorkMcpPlan({
    capabilitySet: CAPABILITY_SET,
    packsDir: null,
    harness: "claude",
    env: process.env,
    cwd: ROOT,
    key,
    operatorConfig: { exists: false, servers: {} },
    catalogFile: path.join(ROOT, "market-catalog.json"),
  });
  if (plan.mode !== "http") fail("WIRING_PLAN", `plan.mode=${plan.mode} reason=${plan.reason}`);
  const row = plan.rows?.[0];
  if (!row || row.type !== "http") fail("WIRING_PLAN", "no http row resolved for fd-daas-mcp");
  const resolved = plan.resolved?.[0];
  if (resolved?.source !== "market-catalog") fail("WIRING_PLAN", `resolved.source=${resolved?.source}`);

  const endpoint = row.url;
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  for (const h of row.headers ?? []) headers[h.name.toLowerCase()] = h.value;
  if (!/^Bearer\s+\S/.test(headers.authorization ?? "")) fail("WIRING_PLAN", "resolved row carries no Bearer Authorization header");

  let rpcId = 1;
  const post = async (payload, extraHeaders = {}) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { ...headers, ...extraHeaders },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    const session = res.headers.get("mcp-session-id");
    return { status: res.status, session, contentType: res.headers.get("content-type") || "", text };
  };
  const rpc = async (method, params) => {
    const id = rpcId++;
    const res = await post({ jsonrpc: "2.0", id, method, params });
    if (res.status >= 400) throw new Error(`${method} HTTP ${res.status}: ${res.text.slice(0, 300)}`);
    const doc = parseRpcPayload(res.contentType, res.text);
    if (doc.error) throw new Error(`${method} JSON-RPC error: ${JSON.stringify(doc.error)}`);
    return { result: doc.result, session: res.session };
  };

  const init = await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "facet-agent-wiring-capture", version: "1.0.0" },
  });
  const sessionHeaders = init.session ? { "mcp-session-id": init.session } : {};
  const notified = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionHeaders);

  const toolsRes = await post(
    { jsonrpc: "2.0", id: rpcId++, method: "tools/list", params: {} },
    sessionHeaders,
  );
  if (toolsRes.status >= 400) throw new Error(`tools/list HTTP ${toolsRes.status}: ${toolsRes.text.slice(0, 300)}`);
  const toolsDoc = parseRpcPayload(toolsRes.contentType, toolsRes.text);
  const toolDef = (toolsDoc.result?.tools ?? []).find((t) => t.name === "alerts_list_series");
  if (!toolDef) throw new Error("tools/list has no alerts_list_series");

  const callOnce = async (callId) => {
    const at = new Date().toISOString();
    const res = await rpc("tools/call", { name: "alerts_list_series", arguments: {} });
    const result = res.result ?? {};
    let series = result.structuredContent?.series ?? null;
    if (!series) {
      const textPart = (result.content ?? []).find((c) => c.type === "text");
      series = JSON.parse(String(textPart?.text ?? "{}")).series ?? null;
    }
    if (!Array.isArray(series)) throw new Error(`${callId}: alerts_list_series returned no series array`);
    return {
      id: callId,
      at,
      isError: result.isError === true,
      series_count: series.length,
      series,
    };
  };

  const call1 = await callOnce("call-1");
  const call2 = await callOnce("call-2");

  const capturedAt = new Date();
  const localDate = `${capturedAt.getFullYear()}-${String(capturedAt.getMonth() + 1).padStart(2, "0")}-${String(capturedAt.getDate()).padStart(2, "0")}`;

  const receipt = {
    schema: "agent-mcp-receipt/1",
    story: "us-inv-agent-wiring",
    receipt_date: localDate,
    captured_at: capturedAt.toISOString(),
    endpoint,
    wiring: {
      path: "facet/cli/work-mcp.mjs buildWorkMcpPlan (capability-set/1 → ACP mcpServers row)",
      source: resolved.source,
      catalog_entry: "fd-daas-mcp",
      config_template_url: endpoint,
      auth_template: "Bearer <your_token>",
      placeholder_replaced: true,
      credential: "operator MCP invocation key (value redacted)",
      harness: plan.harness,
      transport: resolved.transport,
    },
    server: {
      name: init.result?.serverInfo?.name ?? null,
      version: init.result?.serverInfo?.version ?? null,
      protocolVersion: init.result?.protocolVersion ?? null,
      initialized_notification_status: notified.status,
    },
    tool: {
      name: "alerts_list_series",
      readOnlyHint: toolDef.annotations?.readOnlyHint ?? null,
      inputSchema: toolDef.inputSchema ?? null,
    },
    calls: [call1, call2],
  };

  fs.writeFileSync(RECEIPT_PATH, JSON.stringify(receipt) + "\n", "utf8");
  const obs = (call) => call.series.filter((s) => s.table === "observations").length;
  console.log(
    `captured ${path.relative(ROOT, RECEIPT_PATH)} date=${receipt.receipt_date} calls=${call1.series_count}/${call2.series_count} observations=${obs(call1)}/${obs(call2)} isError=${call1.isError}/${call2.isError}`,
  );
}

main().catch((err) => fail("THROW", err?.stack || String(err)));