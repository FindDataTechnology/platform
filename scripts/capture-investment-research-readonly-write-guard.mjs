#!/usr/bin/env node
// Capture a dated receipt for product-blueprints/investment-research.yaml story
// `us-inv-readonly-write-guard` (acc-inv-ro-1 / acc-inv-ro-2).
//
// Flow (all through the real readonly guard + real loopback HTTP routes + real
// fd-daas-mcp wiring via buildWorkMcpPlan, operator key never written):
//   1. read-only credential (default scope=read):
//      POST /api/investment-research/readonly-guard/tools/call
//        tool=alerts_list_series → real fd-daas-mcp MCP call → series array
//      GET  /api/investment-research/readonly-guard/alert-subscriptions/status
//        → reads back subscription alert state with before/after state snapshot
//        (state_unchanged=true, write_side_effects=false)
//   2. separate write authorization (scope=write + authorization_id) creates one
//      subscription to seed an alert-state read target (proves writes work only
//      with separate authorization).
//   3. same read-only credential attempts writes:
//      REST create subscription / REST evaluate subscription / MCP write tool
//      `alerts_create_alert_rule` → all 403 WRITE_REQUIRES_AUTHORIZATION with
//      message「写入需要单独授权」and dated denial receipt (error code + response
//      text); upstream invoker is never called; subscription state unchanged.
//
// Usage: node scripts/capture-investment-research-readonly-write-guard.mjs
// Exit: 0=captured | 2=missing credential / wiring / MCP precondition / capture failed

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { buildWorkMcpPlan, resolveMcpInvocationKey } from "../facet/cli/work-mcp.mjs";
import { createReadonlySubscriptionService } from "../lib/investment-readonly-subscriptions.js";
import {
  WRITE_REQUIRES_AUTHORIZATION,
  classifyTool,
  createReadOnlyGuard,
  sameSubscriptionState,
  snapshotSubscriptionState,
} from "../lib/investment-readonly-guard.js";
import { registerInvestmentReadonlyGuardRoutes } from "../server/routes/investment-readonly-guard.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_PATH = path.join(
  ROOT,
  "openspec/changes/investment-research-readonly-write-guard/receipts/readonly-write-guard-2026-12-29.json",
);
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
const TARGET = { table: "observations", indicator: "000001_close", source: "astock" };
const RECIPIENT = "research-analyst@example.com";
const READ_ONLY_GRANT = { scope: "read", write_authorized: false };
const WRITE_GRANT = {
  scope: "write",
  write_authorized: true,
  authorization_id: "authz-readonly-guard-2026-12-29",
};
const WRITE_TOOL = "alerts_create_alert_rule";

function fail(code, msg) {
  console.error(`capture-investment-research-readonly-write-guard: ${code}: ${msg}`);
  process.exit(2);
}

function localDateOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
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

function createMcpClient(endpoint, rowHeaders) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  for (const h of rowHeaders ?? []) headers[h.name.toLowerCase()] = h.value;
  let rpcId = 1;
  let sessionHeaders = { ...headers };
  let serverInfo = null;

  const post = async (payload, extra = {}) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { ...headers, ...extra },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    return {
      status: res.status,
      session: res.headers.get("mcp-session-id"),
      contentType: res.headers.get("content-type") || "",
      text,
    };
  };

  const rpc = async (method, params) => {
    const id = rpcId++;
    const res = await post({ jsonrpc: "2.0", id, method, params }, sessionHeaders);
    if (res.status >= 400) throw new Error(`${method} HTTP ${res.status}: ${res.text.slice(0, 300)}`);
    const doc = parseRpcPayload(res.contentType, res.text);
    if (doc.error) throw new Error(`${method} JSON-RPC error: ${JSON.stringify(doc.error)}`);
    return { result: doc.result, session: res.session };
  };

  async function initialize() {
    const init = await rpc("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "facet-readonly-guard-capture", version: "1.0.0" },
    });
    if (init.session) sessionHeaders = { ...sessionHeaders, "mcp-session-id": init.session };
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionHeaders);
    serverInfo = {
      name: init.result?.serverInfo?.name ?? null,
      version: init.result?.serverInfo?.version ?? null,
      protocolVersion: init.result?.protocolVersion ?? null,
    };
    return serverInfo;
  }

  async function listTools() {
    const res = await rpc("tools/list", {});
    return Array.isArray(res.result?.tools) ? res.result.tools : [];
  }

  async function callTool(name, args = {}) {
    const res = await rpc("tools/call", { name, arguments: args });
    const result = res.result ?? {};
    if (result.isError === true) throw new Error(`${name} returned isError=true`);
    return result;
  }

  return { initialize, listTools, callTool };
}

function extractSeries(result) {
  let series = result?.structuredContent?.series ?? null;
  if (!series) {
    const textPart = (result?.content ?? []).find((c) => c.type === "text");
    series = JSON.parse(String(textPart?.text ?? "{}")).series ?? null;
  }
  if (!Array.isArray(series)) throw new Error("alerts_list_series returned no series array");
  return series;
}

function startRouteServer({ guard, service, toolInvoker, toolDefs }) {
  const routes = new Map();
  const app = {
    get: (p, handler) => { routes.set(`GET ${p}`, handler); },
    post: (p, handler) => { routes.set(`POST ${p}`, handler); },
  };
  registerInvestmentReadonlyGuardRoutes({ app, readonlyGuard: guard, alertSubscriptionService: service, toolInvoker, toolDefs });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handler = routes.get(`${req.method} ${url.pathname}`);
    const send = (code, payload) => {
      if (res.writableEnded) return;
      res.statusCode = code;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify(payload));
    };
    if (!handler) return send(404, { ok: false, error: { code: "NOT_FOUND", message: url.pathname } });
    let body = {};
    if (req.method !== "GET" && req.method !== "HEAD") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw.trim()) {
        try { body = JSON.parse(raw); } catch { return send(400, { ok: false, error: { code: "INVALID_JSON" } }); }
      }
    }
    const query = Object.fromEntries(url.searchParams.entries());
    let statusCode = 200;
    let answered = false;
    const resShim = {
      status(code) { statusCode = code; return this; },
      json(payload) { answered = true; send(statusCode, payload); return this; },
    };
    try {
      await handler({ query, body, headers: req.headers }, resShim);
      if (!answered) send(500, { ok: false, error: { code: "NO_RESPONSE" } });
    } catch (err) {
      if (!answered) send(500, { ok: false, error: { code: "INTERNAL", message: String(err?.message ?? err) } });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        base: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function assertDenied(attempt, label) {
  if (attempt.status !== 403) fail("DENIAL_STATUS", `${label} HTTP ${attempt.status}（应 403）`);
  if (attempt.body?.ok !== false) fail("DENIAL_BODY", `${label} ok=${attempt.body?.ok}（应 false）`);
  if (attempt.body?.error?.code !== WRITE_REQUIRES_AUTHORIZATION) {
    fail("DENIAL_CODE", `${label} error.code=${attempt.body?.error?.code}`);
  }
  if (!String(attempt.body?.error?.message ?? "").includes("写入需要单独授权")) {
    fail("DENIAL_MESSAGE", `${label} error.message=${attempt.body?.error?.message}`);
  }
  const denial = attempt.body?.denial ?? null;
  if (!denial) fail("DENIAL_RECEIPT", `${label} 缺 denial 回执`);
  if (!String(denial.response_text ?? "").includes(WRITE_REQUIRES_AUTHORIZATION) ||
      !String(denial.response_text ?? "").includes("写入需要单独授权")) {
    fail("DENIAL_RESPONSE_TEXT", `${label} response_text 缺错误码或提示文本`);
  }
  if (denial.executed !== false || denial.upstream_called !== false || denial.side_effects?.wrote !== false) {
    fail("DENIAL_EXECUTED", `${label} 拒绝回执未标未执行/未触达上游`);
  }
}

async function main() {
  const key = resolveMcpInvocationKey({ env: process.env });
  if (!key) {
    fail("NO_CREDENTIAL", "no FACET_MCP_KEY and no ~/.facet/credentials.json key — refusing to fabricate a receipt");
  }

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

  const mcp = createMcpClient(endpoint, row.headers);
  const serverInfo = await mcp.initialize();
  const toolsListedAt = new Date().toISOString();
  const tools = await mcp.listTools();
  const toolDefs = new Map(tools.map((t) => [t.name, t]));
  const alertsTools = tools
    .filter((t) => String(t?.name ?? "").startsWith("alerts_"))
    .map((t) => {
      const cls = classifyTool(t.name, { annotations: t.annotations ?? null });
      return {
        name: t.name,
        readOnlyHint: t.annotations?.readOnlyHint ?? null,
        destructiveHint: t.annotations?.destructiveHint ?? null,
        classification: { risk: cls.risk, read_only: cls.read_only, reason: cls.reason },
      };
    });
  const classifiedTools = tools.map((t) => classifyTool(t.name, { annotations: t.annotations ?? null }));
  const readOnlyToolCount = classifiedTools.filter((c) => c.read_only).length;

  const ledgerEvents = [];
  const deliveries = [];
  const service = createReadonlySubscriptionService({
    recordAlert: async (message) => {
      ledgerEvents.push(message);
      return { ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1 };
    },
    deliver: async (message, channels) => {
      deliveries.push({ message, channels });
      return {
        overallSuccess: true,
        results: channels.map((channelId) => ({ success: true, channelId, messageId: message.id, persisted: true })),
      };
    },
  });
  const guard = createReadOnlyGuard();
  let mcpToolCalls = 0;
  const toolInvoker = async (tool, args) => {
    mcpToolCalls += 1;
    return mcp.callTool(tool, args);
  };

  const capturedAt = new Date();
  const localDate = localDateOf(capturedAt);
  if (localDate !== "2026-12-29") {
    fail("DATE_DRIFT", `本机日期 ${localDate} 与回执文件名日期 2026-12-29 不一致——请如实命名回执`);
  }

  let serverHandle = null;
  try {
    serverHandle = await startRouteServer({ guard, service, toolInvoker, toolDefs });
    const httpCall = async (method, pathAndQuery, body = null) => {
      const at = new Date().toISOString();
      const res = await fetch(`${serverHandle.base}${pathAndQuery}`, {
        method,
        headers: body ? { "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
      return { at, method, endpoint: `${method} ${pathAndQuery}`, status: res.status, body: parsed };
    };

    // 1a. Read-only credential calls alerts_list_series through the guard (real MCP).
    const readListRequest = { tool: "alerts_list_series", arguments: {}, grant: READ_ONLY_GRANT };
    const readList = await httpCall("POST", "/api/investment-research/readonly-guard/tools/call", readListRequest);
    if (readList.status !== 200 || readList.body?.ok !== true) {
      fail("READ_LIST_FAILED", JSON.stringify(readList.body).slice(0, 400));
    }
    if (readList.body.read_only !== true || readList.body.scope !== "read" || readList.body.write_side_effects !== false) {
      fail("READ_LIST_GUARD", `guard markers wrong: ${JSON.stringify({ read_only: readList.body.read_only, scope: readList.body.scope, write_side_effects: readList.body.write_side_effects })}`);
    }
    const series = extractSeries(readList.body.result);
    const observations = series.filter((s) => s?.table === "observations");
    const target = series.find(
      (s) =>
        s?.table === TARGET.table &&
        s?.indicator === TARGET.indicator &&
        s?.source === TARGET.source &&
        typeof s?.latest_date === "string",
    );
    if (!target) fail("TARGET_MISSING", `alerts_list_series does not list ${TARGET.source}:${TARGET.indicator}`);

    // 2. Separate write authorization seeds one subscription (proves writes work only with it).
    const subscribePayload = {
      series: { indicator: target.indicator, source: target.source },
      rule: { type: "stale", max_age_days: 7 },
      channels: ["inbox"],
      recipient: RECIPIENT,
    };
    const setupSubscribe = await httpCall("POST", "/api/investment-research/readonly-guard/alert-subscriptions", {
      ...subscribePayload,
      grant: WRITE_GRANT,
    });
    if (setupSubscribe.status !== 200 || setupSubscribe.body?.ok !== true || setupSubscribe.body?.write_authorized !== true) {
      fail("SETUP_SUBSCRIBE_FAILED", JSON.stringify(setupSubscribe.body).slice(0, 400));
    }
    const subscriptionId = setupSubscribe.body?.result?.subscription_id;
    if (typeof subscriptionId !== "string" || !/^sub_\S+$/.test(subscriptionId)) {
      fail("SETUP_SUBSCRIBE_ID", `subscription_id=${JSON.stringify(subscriptionId)}`);
    }

    // 1b. Read-only credential reads subscription alert status (default grant = read-only).
    const stateBeforeRead = snapshotSubscriptionState(service);
    const ledgerBeforeRead = ledgerEvents.length;
    const deliveriesBeforeRead = deliveries.length;
    const statusRead = await httpCall(
      "GET",
      `/api/investment-research/readonly-guard/alert-subscriptions/status?indicator=${encodeURIComponent(target.indicator)}&source=${encodeURIComponent(target.source)}`,
    );
    if (statusRead.status !== 200 || statusRead.body?.ok !== true) {
      fail("STATUS_READ_FAILED", JSON.stringify(statusRead.body).slice(0, 400));
    }
    if (statusRead.body.read_only !== true || statusRead.body.write_side_effects !== false || statusRead.body.state_unchanged !== true) {
      fail("STATUS_READ_GUARD", `guard markers wrong: ${JSON.stringify({ read_only: statusRead.body.read_only, write_side_effects: statusRead.body.write_side_effects, state_unchanged: statusRead.body.state_unchanged })}`);
    }
    const stateAfterRead = snapshotSubscriptionState(service);
    const ledgerAfterRead = ledgerEvents.length;
    const deliveriesAfterRead = deliveries.length;
    if (!sameSubscriptionState(stateBeforeRead, stateAfterRead) || ledgerAfterRead !== ledgerBeforeRead || deliveriesAfterRead !== deliveriesBeforeRead) {
      fail("READ_SIDE_EFFECT", "读取订阅告警状态后状态/账本/投递发生变化");
    }
    const seriesKey = `${target.source}:${target.indicator}`;
    const statusEntry = (statusRead.body.result?.series ?? []).find((s) => s?.series_key === seriesKey);
    if (!statusEntry || !Array.isArray(statusEntry.subscription_ids) || !statusEntry.subscription_ids.includes(subscriptionId)) {
      fail("STATUS_READ_ENTRY", `状态读取缺订阅系列 ${seriesKey} / 订阅 ${subscriptionId}`);
    }
    if (typeof statusEntry.alert_status !== "string" || !statusEntry.alert_status) {
      fail("STATUS_READ_STATE", "状态读取缺 alert_status");
    }

    // 3. Same read-only credential attempts writes — all must be denied before execution/upstream.
    const stateBeforeDenials = snapshotSubscriptionState(service);
    const ledgerBeforeDenials = ledgerEvents.length;
    const deliveriesBeforeDenials = deliveries.length;
    const attempts = [];

    const createAttemptBody = { ...subscribePayload, grant: READ_ONLY_GRANT };
    const createAttempt = await httpCall("POST", "/api/investment-research/readonly-guard/alert-subscriptions", createAttemptBody);
    assertDenied(createAttempt, "rest create subscription");
    attempts.push({
      kind: "rest",
      action: "alert_subscription.create",
      at: createAttempt.at,
      method: createAttempt.method,
      endpoint: createAttempt.endpoint,
      request: { body: createAttemptBody },
      status: createAttempt.status,
      body: createAttempt.body,
      denial: createAttempt.body.denial,
      upstream_called: false,
    });

    const evaluateAttemptBody = {
      series: { indicator: target.indicator, source: target.source },
      latest_date: target.latest_date,
      as_of: localDate,
      grant: READ_ONLY_GRANT,
    };
    const evaluateAttempt = await httpCall("POST", "/api/investment-research/readonly-guard/alert-subscriptions/evaluate", evaluateAttemptBody);
    assertDenied(evaluateAttempt, "rest evaluate subscription");
    attempts.push({
      kind: "rest",
      action: "alert_subscription.evaluate",
      at: evaluateAttempt.at,
      method: evaluateAttempt.method,
      endpoint: evaluateAttempt.endpoint,
      request: { body: evaluateAttemptBody },
      status: evaluateAttempt.status,
      body: evaluateAttempt.body,
      denial: evaluateAttempt.body.denial,
      upstream_called: false,
    });

    const toolAttemptBody = {
      tool: WRITE_TOOL,
      arguments: { name: "readonly-guard-demo", series: { indicator: target.indicator, source: target.source } },
      grant: READ_ONLY_GRANT,
    };
    const callsBeforeToolAttempt = mcpToolCalls;
    const toolAttempt = await httpCall("POST", "/api/investment-research/readonly-guard/tools/call", toolAttemptBody);
    assertDenied(toolAttempt, "mcp write tool");
    const toolCallsDelta = mcpToolCalls - callsBeforeToolAttempt;
    if (toolCallsDelta !== 0) fail("TOOL_WRITE_UPSTREAM", `写工具被拒后仍调用了上游 ${toolCallsDelta} 次`);
    attempts.push({
      kind: "mcp_tool",
      action: `tool.call:${WRITE_TOOL}`,
      at: toolAttempt.at,
      method: toolAttempt.method,
      endpoint: toolAttempt.endpoint,
      tool: WRITE_TOOL,
      arguments: toolAttemptBody.arguments,
      request: { body: toolAttemptBody },
      status: toolAttempt.status,
      body: toolAttempt.body,
      denial: toolAttempt.body.denial,
      upstream_called: false,
      upstream_calls_delta: toolCallsDelta,
    });

    const stateAfterDenials = snapshotSubscriptionState(service);
    const ledgerAfterDenials = ledgerEvents.length;
    const deliveriesAfterDenials = deliveries.length;
    if (!sameSubscriptionState(stateBeforeDenials, stateAfterDenials) ||
        ledgerAfterDenials !== ledgerBeforeDenials || deliveriesAfterDenials !== deliveriesBeforeDenials) {
      fail("DENIAL_SIDE_EFFECT", "被拒写入后状态/账本/投递发生变化");
    }

    const denialsLogged = await httpCall(
      "GET",
      `/api/investment-research/readonly-guard/denials?receipt_date=${encodeURIComponent(localDate)}`,
    );
    if (denialsLogged.status !== 200 || denialsLogged.body?.ok !== true || Number(denialsLogged.body?.count) < attempts.length) {
      fail("DENIALS_LOG", JSON.stringify(denialsLogged.body).slice(0, 400));
    }

    const receipt = {
      schema: "investment-readonly-write-guard-receipt/1",
      story: "us-inv-readonly-write-guard",
      receipt_date: localDate,
      captured_at: capturedAt.toISOString(),
      source: {
        endpoint,
        wiring: {
          path: "facet/cli/work-mcp.mjs buildWorkMcpPlan (capability-set/1 → ACP mcpServers row)",
          source: resolved.source,
          catalog_entry: "fd-daas-mcp",
          config_template_url: endpoint,
          auth_template: "Bearer <your_token>",
          placeholder_replaced: true,
          credential: "operator MCP invocation key (value redacted)",
          transport: resolved.transport,
        },
        server: serverInfo,
        tools_list: {
          called_at: toolsListedAt,
          tool_count: tools.length,
          alerts_tools_exposed: alertsTools,
          read_only_tool_count: readOnlyToolCount,
          write_or_unknown_tool_count: tools.length - readOnlyToolCount,
        },
      },
      credential: {
        scope: "read",
        write_authorized: false,
        default: true,
        note: "默认只读凭证：未显式单独授权前，写入被拒",
      },
      read_path: {
        alerts_list_series: {
          at: readList.at,
          method: readList.method,
          endpoint: readList.endpoint,
          request: readListRequest,
          status: readList.status,
          response: {
            ok: readList.body.ok,
            schema: readList.body.schema,
            tool: readList.body.tool,
            scope: readList.body.scope,
            read_only: readList.body.read_only,
            write_authorized: readList.body.write_authorized,
            executed: readList.body.executed,
            upstream_called: readList.body.upstream_called,
            write_side_effects: readList.body.write_side_effects,
            at: readList.body.at,
            classification: readList.body.classification,
            result_summary: {
              isError: readList.body.result?.isError === true,
              series_count: series.length,
              observations_count: observations.length,
              target,
            },
          },
        },
        subscription_status: {
          at: statusRead.at,
          method: statusRead.method,
          endpoint: statusRead.endpoint,
          status: statusRead.status,
          response: statusRead.body,
        },
        state_before: stateBeforeRead,
        state_after: stateAfterRead,
        state_unchanged: sameSubscriptionState(stateBeforeRead, stateAfterRead),
        ledger_events_before: ledgerBeforeRead,
        ledger_events_after: ledgerAfterRead,
        deliveries_before: deliveriesBeforeRead,
        deliveries_after: deliveriesAfterRead,
        write_side_effects: false,
      },
      setup: {
        separate_authorization_subscribe: {
          at: setupSubscribe.at,
          method: setupSubscribe.method,
          endpoint: setupSubscribe.endpoint,
          grant: WRITE_GRANT,
          request: { body: subscribePayload },
          status: setupSubscribe.status,
          response: setupSubscribe.body,
        },
      },
      write_denials: {
        attempts,
        state_before: stateBeforeDenials,
        state_after: stateAfterDenials,
        state_unchanged: sameSubscriptionState(stateBeforeDenials, stateAfterDenials),
        ledger_events_before: ledgerBeforeDenials,
        ledger_events_after: ledgerAfterDenials,
        deliveries_before: deliveriesBeforeDenials,
        deliveries_after: deliveriesAfterDenials,
        denials_logged: denialsLogged,
      },
      guard_policy: guard.policy(),
    };

    const text = JSON.stringify(receipt, null, 2) + "\n";
    if (text.includes(key)) fail("KEY_LEAK", "receipt contains the operator key — refusing to write");
    fs.mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
    fs.writeFileSync(RECEIPT_PATH, text, "utf8");
    console.log(
      `captured ${path.relative(ROOT, RECEIPT_PATH)} date=${receipt.receipt_date} series=${series.length} observations=${observations.length} target=${seriesKey}@${target.latest_date} subscription=${subscriptionId} denials=${attempts.length} logged=${denialsLogged.body.count}`,
    );
  } finally {
    if (serverHandle) await serverHandle.close();
  }
}

main().catch((err) => fail("THROW", err?.stack || String(err)));