#!/usr/bin/env node
// Capture a dated receipt for product-blueprints/investment-research.yaml story
// `us-inv-alert-subscribe` (acc-inv-alert-1 / acc-inv-alert-2).
//
// Precondition (Given): fd-daas-mcp is wired through the same agent path a
// session uses (`buildWorkMcpPlan`, market-catalog configTemplate.url + operator
// Bearer key) and `alerts_list_series` lists the target series — the target is
// read live from that tool, never hand-written.
//
// Then the platform's real subscription carrier is exercised end-to-end over
// loopback HTTP: real REST routes (`registerInvestmentAlertSubscribeRoutes`)
// + real notification channel runtime + real SQLite inbox store. Flow:
//   POST /api/investment-research/alert-subscriptions           → subscription_id
//   GET  .../alert-subscriptions/status                         → normal state
//   POST .../alert-subscriptions/evaluate (series latest_date)  → trigger + push
//   GET  .../alert-subscriptions/status                         → alerting state
// The push travels ledger-first (real recordNotifyInLedger with a recording
// store seam) then through the real inbox delivery path; the receipt records
// the trigger record, pushed message payload (series identifier), inbox rows,
// and both status reads.
//
// The operator key is never written to the receipt.
//
// Usage: node scripts/capture-investment-research-alert-subscribe.mjs
// Exit: 0=captured | 2=missing credential / wiring / MCP precondition / capture failed

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { buildWorkMcpPlan, resolveMcpInvocationKey } from "../facet/cli/work-mcp.mjs";
import { createAlertSubscriptionService } from "../lib/investment-alert-subscribe.js";
import { registerInvestmentAlertSubscribeRoutes } from "../server/routes/investment-alert-subscribe.js";
import { configureChannelRuntime } from "../lib/notification-channels/index.js";
import { BROADCAST_LEDGER_DDL, createNotificationStore } from "../lib/broadcast-store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_PATH = path.join(
  ROOT,
  "openspec/changes/investment-research-alert-subscribe/receipts/alert-subscribe-2026-12-29.json",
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
const STALE_DAYS = 7;
const RECIPIENT = "research-analyst@example.com";

function fail(code, msg) {
  console.error(`capture-investment-research-alert-subscribe: ${code}: ${msg}`);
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

async function readLiveSeries(key, endpoint) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  let rpcId = 1;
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
  let sessionHeaders = { authorization: `Bearer ${key}` };
  const initRes = await post(
    {
      jsonrpc: "2.0",
      id: rpcId++,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "facet-alert-subscribe-capture", version: "1.0.0" },
      },
    },
    sessionHeaders,
  );
  if (initRes.status >= 400) throw new Error(`initialize HTTP ${initRes.status}: ${initRes.text.slice(0, 300)}`);
  const initDoc = parseRpcPayload(initRes.contentType, initRes.text);
  if (initDoc.error) throw new Error(`initialize JSON-RPC error: ${JSON.stringify(initDoc.error)}`);
  if (initRes.session) sessionHeaders = { ...sessionHeaders, "mcp-session-id": initRes.session };
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionHeaders);

  const toolsRes = await post({ jsonrpc: "2.0", id: rpcId++, method: "tools/list", params: {} }, sessionHeaders);
  if (toolsRes.status >= 400) throw new Error(`tools/list HTTP ${toolsRes.status}: ${toolsRes.text.slice(0, 300)}`);
  const toolsDoc = parseRpcPayload(toolsRes.contentType, toolsRes.text);
  const toolNames = (toolsDoc.result?.tools ?? []).map((t) => String(t?.name ?? ""));

  const calledAt = new Date().toISOString();
  const callRes = await post(
    { jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name: "alerts_list_series", arguments: {} } },
    sessionHeaders,
  );
  if (callRes.status >= 400) throw new Error(`alerts_list_series HTTP ${callRes.status}: ${callRes.text.slice(0, 300)}`);
  const callDoc = parseRpcPayload(callRes.contentType, callRes.text);
  if (callDoc.error) throw new Error(`alerts_list_series JSON-RPC error: ${JSON.stringify(callDoc.error)}`);
  const result = callDoc.result ?? {};
  if (result.isError === true) throw new Error("alerts_list_series returned isError=true");
  let series = result.structuredContent?.series ?? null;
  if (!series) {
    const textPart = (result.content ?? []).find((c) => c.type === "text");
    series = JSON.parse(String(textPart?.text ?? "{}")).series ?? null;
  }
  if (!Array.isArray(series)) throw new Error("alerts_list_series returned no series array");
  const observations = series.filter((s) => s?.table === "observations");
  const target = series.find(
    (s) =>
      s?.table === TARGET.table &&
      s?.indicator === TARGET.indicator &&
      s?.source === TARGET.source &&
      typeof s?.latest_date === "string",
  );
  if (!target) throw new Error(`alerts_list_series does not list target series ${TARGET.source}:${TARGET.indicator}`);
  return {
    initInfo: {
      server: {
        name: initDoc.result?.serverInfo?.name ?? null,
        version: initDoc.result?.serverInfo?.version ?? null,
        protocolVersion: initDoc.result?.protocolVersion ?? null,
      },
    },
    calledAt,
    seriesCount: series.length,
    observationsCount: observations.length,
    target,
    toolNames,
  };
}

function startRouteServer(service) {
  const routes = new Map();
  const app = {
    get: (p, handler) => { routes.set(`GET ${p}`, handler); },
    post: (p, handler) => { routes.set(`POST ${p}`, handler); },
  };
  registerInvestmentAlertSubscribeRoutes({ app, alertSubscriptionService: service });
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
      await handler({ query, body }, resShim);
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

  const mcp = await readLiveSeries(key, endpoint);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alert-subscribe-capture-"));
  const db = new DatabaseSync(path.join(dir, "app.db"));
  db.exec(BROADCAST_LEDGER_DDL);
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY, broadcast_id TEXT, recipient_kind TEXT NOT NULL, recipient_id TEXT NOT NULL,
    source TEXT NOT NULL, ref_json TEXT, action_json TEXT, title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'unread', created_at TEXT NOT NULL,
    acted_at TEXT, acted_by TEXT)`);
  const inbox = createNotificationStore({ db });
  configureChannelRuntime({
    notifyStore: inbox,
    broadcastWs: null,
    sseClients: null,
    env: () => ({ NOTIFY_OWNER_EMAIL: RECIPIENT }),
  });

  const ledgerEnvelopes = [];
  const ledgerStore = {
    insert: async (envelope) => {
      ledgerEnvelopes.push(envelope);
      return { created: true, message: { ...envelope, occurrences: 1 } };
    },
  };
  const service = createAlertSubscriptionService({
    ledgerStore,
    ledgerEnv: {},
    defaultChannels: ["inbox"],
  });

  let serverHandle = null;
  try {
    serverHandle = await startRouteServer(service);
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

    const capturedAt = new Date();
    const localDate = localDateOf(capturedAt);

    const subscribeRequest = {
      series: { indicator: mcp.target.indicator, source: mcp.target.source },
      rule: { type: "stale", max_age_days: STALE_DAYS },
      channels: ["inbox"],
      recipient: RECIPIENT,
    };
    const subscribe = await httpCall("POST", "/api/investment-research/alert-subscriptions", subscribeRequest);
    if (subscribe.status !== 200 || subscribe.body?.ok !== true || !/^sub_\S+$/.test(String(subscribe.body?.subscription_id ?? ""))) {
      fail("SUBSCRIBE_FAILED", JSON.stringify(subscribe.body).slice(0, 400));
    }
    const subscriptionId = subscribe.body.subscription_id;

    const statusBefore = await httpCall("GET", "/api/investment-research/alert-subscriptions/status");
    if (statusBefore.status !== 200 || statusBefore.body?.ok !== true) {
      fail("STATUS_READ_FAILED", JSON.stringify(statusBefore.body).slice(0, 400));
    }

    const evaluateRequest = {
      series: { indicator: mcp.target.indicator, source: mcp.target.source },
      latest_date: mcp.target.latest_date,
      as_of: localDate,
    };
    const evaluate = await httpCall("POST", "/api/investment-research/alert-subscriptions/evaluate", evaluateRequest);
    if (evaluate.status !== 200 || evaluate.body?.ok !== true || Number(evaluate.body?.triggered) < 1) {
      fail("NO_TRIGGER", `series latest_date=${mcp.target.latest_date} as_of=${localDate} did not trigger a subscription — refusing to fabricate`);
    }
    const result = (evaluate.body.results ?? []).find((r) => r?.subscription_id === subscriptionId && r?.triggered === true);
    if (!result?.trigger?.id || !result?.notification?.message) {
      fail("TRIGGER_SHAPE", "evaluate response missing trigger/notification for the created subscription");
    }

    const statusAfter = await httpCall("GET", "/api/investment-research/alert-subscriptions/status");
    if (statusAfter.status !== 200 || statusAfter.body?.ok !== true) {
      fail("STATUS_READ_FAILED", JSON.stringify(statusAfter.body).slice(0, 400));
    }

    const inboxRows = inbox.listFor({ recipientKind: "user", recipientId: RECIPIENT }).map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      state: row.state,
      created_at: row.created_at,
    }));

    const receipt = {
      schema: "investment-alert-subscribe-receipt/1",
      story: "us-inv-alert-subscribe",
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
        server: mcp.initInfo.server,
        alerts_list_series: {
          called_at: mcp.calledAt,
          series_count: mcp.seriesCount,
          observations_count: mcp.observationsCount,
          target: mcp.target,
          alerts_tools_exposed: mcp.toolNames.filter((name) => name.startsWith("alerts_")),
          alerts_subscribe_tool_exposed: mcp.toolNames.includes("alerts_subscribe"),
        },
      },
      subscribe: { ...subscribe, request: subscribeRequest },
      status_read_before_trigger: statusBefore,
      evaluate: { ...evaluate, request: evaluateRequest },
      trigger: result.trigger,
      trigger_notification: {
        message: result.notification.message,
        ledger: result.notification.ledger,
        delivery: result.notification.delivery,
        ledger_envelopes: ledgerEnvelopes.map((env) => ({
          id: env.id,
          form: env.form,
          priority: env.priority,
          title: env.title,
          body: env.body,
          refs: env.refs,
          dedupeKey: env.dedupeKey,
          to: env.to,
        })),
        inbox_rows: inboxRows,
      },
      status_read: statusAfter,
    };

    const text = JSON.stringify(receipt, null, 2) + "\n";
    if (text.includes(key)) fail("KEY_LEAK", "receipt contains the operator key — refusing to write");
    fs.mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
    fs.writeFileSync(RECEIPT_PATH, text, "utf8");
    console.log(
      `captured ${path.relative(ROOT, RECEIPT_PATH)} date=${receipt.receipt_date} subscription=${subscriptionId} trigger=${result.trigger.id} series=${mcp.target.source}:${mcp.target.indicator} latest_date=${mcp.target.latest_date} inbox_rows=${inboxRows.length} ledger_envelopes=${ledgerEnvelopes.length}`,
    );
  } finally {
    configureChannelRuntime({ notifyStore: null, broadcastWs: null, sseClients: null, env: null });
    if (serverHandle) await serverHandle.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => fail("THROW", err?.stack || String(err)));
