// marketing-signals (overseas signals via egress layer)
// Covers the story `us-mkt-egress-failure-visible`:
//   - egress timeout -> explicit failure with failed_hop/retry timing, not empty
//   - success with zero rows -> separate `empty` state
//   - retry after recovery returns signals; failed queries produce no partial leads
// Includes pure classification tests, loopback HTTP MCP client/route tests,
// and a real loopback retry-recovery round.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import {
  HOP_EGRESS,
  HOP_MCP,
  HOP_OVERSEAS_SOURCE,
  SIGNALS_SCHEMA,
  buildSignalsFailure,
  buildSignalsPayload,
  classifySignalsError,
  classifySourceFailure,
  createMarketingSignalsClient,
  extractSignalRows,
  normalizeSignalsQuery,
  queryMarketingSignals,
  renderMarketingSignalsText,
} from "../lib/marketing-signals.js";
import {
  MARKETING_SIGNALS_PATH,
  registerMarketingSignalsRoutes,
} from "../server/routes/marketing-signals.js";

const FIXED_NOW = Date.UTC(2026, 11, 28, 1, 0, 0);

const SAMPLE_SIGNALS = [
  {
    source: "worldbank-procnotices",
    entity: "Kenya·Kenya Digital Economy Acceleration Project",
    event: "采购公告：Framework Agreement for Broadband Internet Capacity",
    date: "2026-12-16",
    line: "wire",
    capability: "世行采购：柏讯·开放数据 / 行业数据",
    signal: "采购公告：Framework Agreement for Provision of Broadband Internet Capa|2026-12-16|worldbank-procnotices",
  },
  {
    source: "ted",
    entity: "Germany·Federal Ministry of Transport",
    event: "Tender: Digital rail signalling upgrade",
    date: "2026-12-15",
    line: "wire",
    capability: "欧盟招标：柏讯·公开采购",
    signal: "Tender: Digital rail signalling upgrade|2026-12-15|ted",
  },
];

function timeoutError(message = "This operation was aborted") {
  const err = new Error(message);
  err.name = "AbortError";
  err.code = 20;
  return err;
}

function toolText(id, payload) {
  return {
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
  };
}

function writeSse(res, msg, headers = {}) {
  res.writeHead(200, { "content-type": "text/event-stream", ...headers });
  res.end(`event: message\ndata: ${JSON.stringify(msg)}\n\n`);
}

/** Real loopback streamable-HTTP MCP server for marketing-signals. */
async function startFakeSignalsMcp({
  mode = "ok",
  signals = SAMPLE_SIGNALS,
  forceStatus = null,
  sseTools = true,
} = {}) {
  const state = { mode, calls: [], sockets: new Set() };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (forceStatus) {
        res.writeHead(forceStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        res.writeHead(400).end();
        return;
      }
      state.calls.push({ method: body.method, params: body.params });
      if (body.method === "initialize") {
        writeSse(
          res,
          {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "fake-marketing-signals", version: "1" },
            },
          },
          { "mcp-session-id": "sess-signals-1" },
        );
        return;
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      if (body.method === "tools/list") {
        const msg = {
          jsonrpc: "2.0",
          id: body.id,
          result: { tools: [{ name: "signals_recent" }, { name: "signals_by_entity" }] },
        };
        if (sseTools) writeSse(res, msg);
        else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(msg));
        }
        return;
      }
      if (body.method === "tools/call") {
        if (state.mode === "timeout") {
          // Never answer; the client/route timeout aborts the request.
          return;
        }
        let payload;
        if (state.mode === "empty") {
          payload = { status: "ok", count: 0, signals: [], source_failures: [], note: "公开事实" };
        } else if (state.mode === "source_failure") {
          payload = {
            status: "ok",
            count: 0,
            signals: [],
            source_failures: [{ source: "ted", reason: "egress timeout after 15000ms" }],
            note: "公开事实",
          };
        } else if (state.mode === "partial") {
          payload = {
            status: "ok",
            count: 1,
            signals: signals.slice(0, 1),
            source_failures: [{ source: "ted", reason: "egress timeout after 15000ms" }],
            note: "公开事实",
          };
        } else {
          payload = { status: "ok", count: signals.length, signals, source_failures: [], note: "公开事实" };
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(toolText(body.id, payload)));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }));
    });
  });
  server.on("connection", (socket) => {
    state.sockets.add(socket);
    socket.on("close", () => state.sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    state,
    close: () =>
      new Promise((resolve) => {
        for (const s of state.sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function makeRoute({ url, timeoutMs = 150, retryAfterSec = 30, leadSink = null, now = () => FIXED_NOW, token = "route-token", fetchImpl = fetch } = {}) {
  const app = express();
  registerMarketingSignalsRoutes(app, {
    env: {
      MARKETING_SIGNALS_MCP_URL: url,
      ...(token ? { MARKETING_SIGNALS_MCP_TOKEN: token } : {}),
    },
    fetchImpl,
    now,
    timeoutMs,
    retryAfterSec,
    leadSink,
  });
  return app;
}

describe("normalizeSignalsQuery / classification (pure)", () => {
  test("normalizes defaults, comma sources and array sources; rejects invalid input", () => {
    assert.deepEqual(normalizeSignalsQuery({}), {
      tool: "signals_recent",
      args: { limit_per_source: 10 },
    });
    assert.deepEqual(normalizeSignalsQuery({ sources: "ted, worldbank-procnotices,ted", limit_per_source: "3" }), {
      tool: "signals_recent",
      args: { limit_per_source: 3, sources: ["ted", "worldbank-procnotices"] },
    });
    assert.deepEqual(normalizeSignalsQuery({ tool: "signals_by_entity", sources: ["ted"], limit_per_source: 2 }), {
      tool: "signals_by_entity",
      args: { limit_per_source: 2, sources: ["ted"] },
    });
    assert.throws(() => normalizeSignalsQuery({ tool: "nope" }), (e) => e.code === "INVALID_QUERY");
    assert.throws(() => normalizeSignalsQuery({ limit_per_source: 0 }), (e) => e.code === "INVALID_QUERY");
    assert.throws(() => normalizeSignalsQuery({ limit_per_source: 51 }), (e) => e.code === "INVALID_QUERY");
  });

  test("timeouts name the failed hop; connect timeout is MCP, tool-call timeout is egress", () => {
    const egress = classifySignalsError(timeoutError(), { phase: "call" });
    assert.equal(egress.hop, HOP_EGRESS);
    assert.equal(egress.code, "EGRESS_TIMEOUT");
    assert.equal(egress.retryable, true);

    const connect = classifySignalsError(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }), { phase: "connect" });
    assert.equal(connect.hop, HOP_MCP);
    assert.equal(connect.code, "MCP_TIMEOUT");

    const auth = classifySignalsError(Object.assign(new Error("HTTP 401"), { status: 401, code: "MCP_UNAUTHORIZED" }));
    assert.equal(auth.hop, HOP_MCP);
    assert.equal(auth.code, "MCP_UNAUTHORIZED");
    assert.equal(auth.retryable, false);
    assert.equal(auth.credentials_missing, true);
    assert.match(auth.message, /凭据/);

    const missingCreds = classifySignalsError(
      Object.assign(new Error("凭据缺失：未配置 MARKETING_SIGNALS_MCP_TOKEN"), { code: "MCP_CREDENTIALS_MISSING" }),
      { phase: "connect" },
    );
    assert.equal(missingCreds.hop, HOP_MCP);
    assert.equal(missingCreds.code, "MCP_CREDENTIALS_MISSING");
    assert.equal(missingCreds.retryable, false);
    assert.equal(missingCreds.credentials_missing, true);
  });

  test("source failure reasons map to egress vs overseas-source", () => {
    assert.equal(classifySourceFailure({ source: "ted", reason: "egress timeout after 15000ms" }).failed_hop, HOP_EGRESS);
    assert.equal(classifySourceFailure({ source: "ted", reason: "egress timeout after 15000ms" }).code, "EGRESS_TIMEOUT");
    assert.equal(classifySourceFailure({ source: "ted", reason: "source not in verified set" }).failed_hop, HOP_OVERSEAS_SOURCE);
    const refused = classifySourceFailure({
      source: "worldbank-procnotices",
      reason: "RuntimeError: worldbank-procnotices: 全部取数失败 — os=0: URLError: <urlopen error [Errno 111] Connection refused>",
    });
    assert.equal(refused.failed_hop, HOP_EGRESS);
    assert.equal(refused.code, "EGRESS_ERROR");
  });
});

describe("buildSignalsPayload (pure state semantics)", () => {
  test("ok returns signals + complete leads; empty is a successful zero-row state", () => {
    const ok = buildSignalsPayload({
      response: { status: "ok", count: 2, signals: SAMPLE_SIGNALS, source_failures: [] },
      query: { tool: "signals_recent", args: { limit_per_source: 10 } },
      now: () => FIXED_NOW,
    });
    assert.equal(ok.status, "ok");
    assert.equal(ok.ok, true);
    assert.equal(ok.query_succeeded, true);
    assert.equal(ok.available, true);
    assert.equal(ok.failed_hop, null);
    assert.equal(ok.count, 2);
    assert.equal(ok.leads.length, 2);
    assert.equal(ok.leads_complete, true);
    assert.equal(ok.retry, null);
    assert.equal(ok.signals[0].source, "worldbank-procnotices");

    const empty = buildSignalsPayload({
      response: { status: "ok", count: 0, signals: [], source_failures: [] },
      query: { tool: "signals_recent", args: { limit_per_source: 10 } },
      now: () => FIXED_NOW,
    });
    assert.equal(empty.status, "empty");
    assert.equal(empty.ok, true);
    assert.equal(empty.query_succeeded, true);
    assert.equal(empty.available, true);
    assert.equal(empty.failed_hop, null);
    assert.equal(empty.count, 0);
    assert.deepEqual(empty.leads, []);
    assert.equal(empty.retry, null);
    assert.match(empty.answer, /查询成功，但没有信号/);
    assert.match(empty.answer, /不是取回失败/);
  });

  test("source failure with zero signals is failed (not empty) with failed hop + retry timing", () => {
    const failed = buildSignalsPayload({
      response: {
        status: "ok",
        count: 0,
        signals: [],
        source_failures: [{ source: "ted", reason: "egress timeout after 15000ms" }],
      },
      query: { tool: "signals_recent", args: { limit_per_source: 10, sources: ["ted", "worldbank-procnotices"] } },
      now: () => FIXED_NOW,
      retryAfterSec: 30,
    });
    assert.equal(failed.status, "failed");
    assert.equal(failed.ok, false);
    assert.equal(failed.query_succeeded, false);
    assert.equal(failed.available, false);
    assert.equal(failed.failed_hop, HOP_EGRESS);
    assert.equal(failed.failure.code, "EGRESS_TIMEOUT");
    assert.match(failed.failure.hop_label, /出口层/);
    assert.equal(failed.retry.retryable, true);
    assert.equal(failed.retry.retry_after_sec, 30);
    assert.equal(failed.retry.retry_after_at, new Date(FIXED_NOW + 30_000).toISOString());
    assert.deepEqual(failed.signals, []);
    assert.deepEqual(failed.leads, []);
    assert.equal(failed.leads_complete, false);
    assert.equal(failed.partial_results, false);
    assert.match(failed.answer, /境外信号查询失败/);
    assert.match(failed.answer, /不是「没有信号」/);
    assert.match(failed.answer, /重试时机/);

    const empty = buildSignalsPayload({
      response: { status: "ok", count: 0, signals: [], source_failures: [] },
      now: () => FIXED_NOW,
    });
    assert.notEqual(failed.status, empty.status);
    assert.notEqual(failed.answer, empty.answer);
  });

  test("partial result keeps signals visible, names failed hop, withholds leads", () => {
    const partial = buildSignalsPayload({
      response: {
        status: "ok",
        count: 1,
        signals: SAMPLE_SIGNALS.slice(0, 1),
        source_failures: [{ source: "ted", reason: "egress timeout after 15000ms" }],
      },
      now: () => FIXED_NOW,
    });
    assert.equal(partial.status, "partial");
    assert.equal(partial.ok, true);
    assert.equal(partial.query_succeeded, true);
    assert.equal(partial.degraded, true);
    assert.equal(partial.failed_hop, HOP_EGRESS);
    assert.equal(partial.failure.code, "EGRESS_TIMEOUT");
    assert.equal(partial.signals.length, 1);
    assert.deepEqual(partial.leads, []);
    assert.equal(partial.leads_complete, false);
    assert.match(partial.answer, /部分来源失败/);
  });

  test("buildSignalsFailure creates an explicit failed payload with zero leads", () => {
    const failed = buildSignalsFailure({
      error: timeoutError("signals_recent (egress) timed out after 15000ms"),
      phase: "call",
      query: { tool: "signals_recent", args: { limit_per_source: 10 } },
      now: () => FIXED_NOW,
      retryAfterSec: 45,
      mcpOk: true,
    });
    assert.equal(failed.schema, SIGNALS_SCHEMA);
    assert.equal(failed.status, "failed");
    assert.equal(failed.failed_hop, HOP_EGRESS);
    assert.equal(failed.failure.code, "EGRESS_TIMEOUT");
    assert.equal(failed.retry.retry_after_sec, 45);
    assert.equal(failed.retry.retry_after_at, new Date(FIXED_NOW + 45_000).toISOString());
    assert.deepEqual(failed.signals, []);
    assert.deepEqual(failed.leads, []);
    assert.equal(failed.partial_results, false);
    assert.equal(renderMarketingSignalsText(failed), failed.answer);
  });

  test("signals_by_entity grouping shape is normalized to rows with source and date", () => {
    const response = {
      status: "ok",
      entity_count: 2,
      entities: [
        { entity: "Kenya·Project A", signals: [SAMPLE_SIGNALS[0]] },
        { entity: "Germany·Project B", signals: [{ ...SAMPLE_SIGNALS[1], entity: undefined }] },
      ],
      source_failures: [],
    };
    const rows = extractSignalRows(response);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].entity, "Germany·Project B");
    const payload = buildSignalsPayload({
      response,
      query: { tool: "signals_by_entity", args: { sources: ["worldbank-procnotices"], limit_per_source: 10 } },
      now: () => FIXED_NOW,
    });
    assert.equal(payload.status, "ok");
    assert.equal(payload.count, 2);
    assert.equal(payload.signals.length, 2);
    assert.equal(payload.leads.length, 2);
    assert.equal(payload.leads_complete, true);
    for (const row of payload.signals) {
      assert.ok(row.source);
      assert.ok(row.date);
    }
    assert.match(payload.answer, /2 条/);
    assert.match(payload.answer, /worldbank-procnotices/);
    assert.match(payload.answer, /2026-12-16/);
  });

  test("credential-missing failure is explicit, non-retryable, and has zero rows", () => {
    const err = Object.assign(new Error("凭据缺失：未配置 MARKETING_SIGNALS_MCP_TOKEN"), {
      code: "MCP_CREDENTIALS_MISSING",
    });
    const failed = buildSignalsFailure({
      error: err,
      phase: "connect",
      query: { tool: "signals_recent", args: { limit_per_source: 10 } },
      now: () => FIXED_NOW,
    });
    assert.equal(failed.status, "failed");
    assert.equal(failed.ok, false);
    assert.equal(failed.available, false);
    assert.equal(failed.failed_hop, HOP_MCP);
    assert.equal(failed.failure.code, "MCP_CREDENTIALS_MISSING");
    assert.equal(failed.failure.credentials_missing, true);
    assert.equal(failed.failure.retryable, false);
    assert.equal(failed.retry.retry_after_sec, null);
    assert.deepEqual(failed.signals, []);
    assert.deepEqual(failed.leads, []);
    assert.match(failed.answer, /凭据缺失/);
    assert.match(failed.answer, /不是「没有信号」/);
  });
});

describe("queryMarketingSignals (client timeout / retry semantics)", () => {
  test("hanging tool call times out as egress failure within timeoutMs, no leads emitted", async () => {
    let sinkCalls = 0;
    const client = {
      async initialize() {},
      async listTools() {
        return [{ name: "signals_recent" }];
      },
      callTool() {
        return new Promise(() => {});
      },
    };
    const started = Date.now();
    const payload = await queryMarketingSignals({
      client,
      query: {},
      now: () => FIXED_NOW,
      timeoutMs: 40,
      retryAfterSec: 25,
      leadSink: () => {
        sinkCalls += 1;
      },
    });
    assert.ok(Date.now() - started < 1000, "timeout should fire promptly");
    assert.equal(payload.status, "failed");
    assert.equal(payload.failed_hop, HOP_EGRESS);
    assert.equal(payload.failure.code, "EGRESS_TIMEOUT");
    assert.equal(payload.retry.retry_after_sec, 25);
    assert.match(payload.answer, /不是「没有信号」/);
    assert.equal(sinkCalls, 0);
    assert.deepEqual(payload.leads, []);
  });

  test("connect timeout names the MCP hop and marks non-retryable auth explicitly", async () => {
    const hangingConnect = {
      initialize() {
        return new Promise(() => {});
      },
      async callTool() {
        throw new Error("should not be called");
      },
    };
    const connectFail = await queryMarketingSignals({ client: hangingConnect, timeoutMs: 30, now: () => FIXED_NOW });
    assert.equal(connectFail.status, "failed");
    assert.equal(connectFail.failed_hop, HOP_MCP);
    assert.equal(connectFail.failure.code, "MCP_TIMEOUT");

    const authFailClient = {
      async initialize() {},
      async listTools() {
        return [{ name: "signals_recent" }];
      },
      async callTool() {
        const err = new Error("HTTP 401");
        err.status = 401;
        err.code = "MCP_UNAUTHORIZED";
        throw err;
      },
    };
    const authFail = await queryMarketingSignals({ client: authFailClient, now: () => FIXED_NOW });
    assert.equal(authFail.status, "failed");
    assert.equal(authFail.failed_hop, HOP_MCP);
    assert.equal(authFail.failure.code, "MCP_UNAUTHORIZED");
    assert.equal(authFail.failure.retryable, false);
    assert.equal(authFail.retry.retry_after_sec, null);
  });

  test("failure produces no partial leads; retry after recovery returns full signals + leads (no cache)", async () => {
    let mode = "fail";
    let calls = 0;
    const leadStore = [];
    const client = {
      async initialize() {},
      async listTools() {
        return [{ name: "signals_recent" }];
      },
      async callTool() {
        calls += 1;
        if (mode === "fail") throw timeoutError("egress timed out");
        return { status: "ok", count: 2, signals: SAMPLE_SIGNALS, source_failures: [] };
      },
    };
    const sink = (leads) => {
      leadStore.push(...leads);
    };
    const query = { sources: "ted,worldbank-procnotices", limit_per_source: 10 };
    const first = await queryMarketingSignals({ client, query, now: () => FIXED_NOW, leadSink: sink });
    assert.equal(first.status, "failed");
    assert.equal(first.failed_hop, HOP_EGRESS);
    assert.deepEqual(first.signals, []);
    assert.deepEqual(first.leads, []);
    assert.equal(first.leads_complete, false);
    assert.equal(leadStore.length, 0, "failed query must not produce partial leads");

    mode = "ok";
    const second = await queryMarketingSignals({ client, query, now: () => FIXED_NOW + 60_000, leadSink: sink });
    assert.equal(calls, 2, "retry must re-query the upstream, not reuse the failure");
    assert.equal(second.status, "ok");
    assert.equal(second.count, 2);
    assert.equal(second.signals.length, 2);
    assert.equal(second.leads.length, 2);
    assert.equal(second.leads_complete, true);
    assert.equal(leadStore.length, 2);
    for (const lead of leadStore) {
      assert.ok(lead.source, "each lead carries source");
      assert.ok(lead.date, "each lead carries date");
      assert.ok(lead.signal, "each lead carries the full signal ref");
    }
  });
});

describe("marketing-signals MCP loopback + route integration", () => {
  test("egress timeout returns 503 failed with failed_hop/retry; recovery retry returns 200 signals; no partial leads", async () => {
    const mcp = await startFakeSignalsMcp({ mode: "timeout" });
    const leadStore = [];
    const app = makeRoute({
      url: mcp.url,
      timeoutMs: 80,
      retryAfterSec: 15,
      leadSink: (leads) => leadStore.push(...leads),
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}${MARKETING_SIGNALS_PATH}`;
      const first = await fetch(base);
      assert.equal(first.status, 503);
      assert.equal(first.headers.get("access-control-allow-origin"), "*");
      assert.equal(first.headers.get("cache-control"), "no-store, max-age=0");
      assert.equal(first.headers.get("retry-after"), "15");
      const firstBody = await first.json();
      assert.equal(firstBody.schema, SIGNALS_SCHEMA);
      assert.equal(firstBody.status, "failed");
      assert.equal(firstBody.ok, false);
      assert.equal(firstBody.query_succeeded, false);
      assert.equal(firstBody.available, false);
      assert.equal(firstBody.failed_hop, HOP_EGRESS);
      assert.equal(firstBody.failure.code, "EGRESS_TIMEOUT");
      assert.match(firstBody.failure.hop_label, /出口层/);
      assert.equal(firstBody.retry.retryable, true);
      assert.equal(firstBody.retry.retry_after_sec, 15);
      assert.equal(firstBody.retry.retry_after_at, new Date(FIXED_NOW + 15_000).toISOString());
      assert.deepEqual(firstBody.signals, []);
      assert.deepEqual(firstBody.leads, []);
      assert.equal(firstBody.partial_results, false);
      assert.match(firstBody.answer, /不是「没有信号」/);
      assert.equal(leadStore.length, 0);

      // Egress recovers; rerun the exact same query.
      mcp.state.mode = "ok";
      const second = await fetch(base);
      assert.equal(second.status, 200);
      const secondBody = await second.json();
      assert.equal(secondBody.status, "ok");
      assert.equal(secondBody.ok, true);
      assert.equal(secondBody.query_succeeded, true);
      assert.equal(secondBody.failed_hop, null);
      assert.equal(secondBody.count, 2);
      assert.equal(secondBody.signals.length, 2);
      assert.equal(secondBody.leads.length, 2);
      assert.equal(secondBody.leads_complete, true);
      assert.equal(leadStore.length, 2);
      assert.equal(secondBody.signals[0].source, "worldbank-procnotices");
      assert.equal(secondBody.signals[1].source, "ted");
      const signalsCalls = mcp.state.calls.filter((c) => c.method === "tools/call" && c.params?.name === "signals_recent");
      assert.ok(signalsCalls.length >= 2, "failed query must not cache a failed result");
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("success with zero rows is 200 empty, distinct from failure", async () => {
    const mcp = await startFakeSignalsMcp({ mode: "empty" });
    const app = makeRoute({ url: mcp.url });
    const server = await listen(app);
    try {
      const r = await fetch(`http://127.0.0.1:${server.address().port}${MARKETING_SIGNALS_PATH}`);
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.status, "empty");
      assert.equal(body.ok, true);
      assert.equal(body.query_succeeded, true);
      assert.equal(body.available, true);
      assert.equal(body.failed_hop, null);
      assert.equal(body.failure, null);
      assert.equal(body.retry, null);
      assert.equal(body.count, 0);
      assert.deepEqual(body.signals, []);
      assert.deepEqual(body.leads, []);
      assert.match(body.answer, /查询成功，但没有信号/);
      assert.doesNotMatch(body.answer, /境外信号查询失败/);
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("upstream source_failures timeout becomes 503 failed at egress; partial stays degraded", async () => {
    const mcp = await startFakeSignalsMcp({ mode: "source_failure" });
    const app = makeRoute({ url: mcp.url });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}${MARKETING_SIGNALS_PATH}`;
      const r = await fetch(base);
      assert.equal(r.status, 503);
      const body = await r.json();
      assert.equal(body.status, "failed");
      assert.equal(body.failed_hop, HOP_EGRESS);
      assert.equal(body.failure.code, "EGRESS_TIMEOUT");
      assert.equal(body.source_failures[0].source, "ted");
      assert.equal(body.retry.retry_after_sec, 30);

      mcp.state.mode = "partial";
      const p = await fetch(base);
      assert.equal(p.status, 200);
      const pBody = await p.json();
      assert.equal(pBody.status, "partial");
      assert.equal(pBody.degraded, true);
      assert.equal(pBody.failed_hop, HOP_EGRESS);
      assert.equal(pBody.count, 1);
      assert.deepEqual(pBody.leads, [], "partial result withholds leads");
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("unauthorized upstream returns 503 failed at MCP hop (not empty)", async () => {
    const mcp = await startFakeSignalsMcp({ forceStatus: 401 });
    const app = makeRoute({ url: mcp.url, timeoutMs: 500 });
    const server = await listen(app);
    try {
      const r = await fetch(`http://127.0.0.1:${server.address().port}${MARKETING_SIGNALS_PATH}`);
      assert.equal(r.status, 503);
      const body = await r.json();
      assert.equal(body.status, "failed");
      assert.equal(body.available, false);
      assert.equal(body.failed_hop, HOP_MCP);
      assert.equal(body.failure.code, "MCP_UNAUTHORIZED");
      assert.equal(body.failure.credentials_missing, true);
      assert.equal(body.failure.retryable, false);
      assert.match(body.failure.message, /marketing-signals/);
      assert.match(body.failure.message, /凭据/);
      assert.match(body.answer, /凭据缺失/);
      assert.deepEqual(body.signals, []);
      assert.deepEqual(body.leads, []);
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("missing token returns explicit credential-missing 503 without calling upstream", async () => {
    let fetchCalls = 0;
    const app = makeRoute({
      url: "http://127.0.0.1:1/unused",
      token: null,
      fetchImpl: () => {
        fetchCalls += 1;
        throw new Error("should not call upstream");
      },
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}${MARKETING_SIGNALS_PATH}`;
      const r = await fetch(base);
      assert.equal(r.status, 503);
      assert.equal(r.headers.get("retry-after"), null);
      assert.equal(r.headers.get("access-control-allow-origin"), "*");
      const body = await r.json();
      assert.equal(body.status, "failed");
      assert.equal(body.ok, false);
      assert.equal(body.query_succeeded, false);
      assert.equal(body.available, false);
      assert.equal(body.failed_hop, HOP_MCP);
      assert.equal(body.failure.code, "MCP_CREDENTIALS_MISSING");
      assert.equal(body.failure.credentials_missing, true);
      assert.equal(body.failure.retryable, false);
      assert.deepEqual(body.signals, []);
      assert.deepEqual(body.leads, []);
      assert.equal(body.partial_results, false);
      assert.match(body.answer, /凭据缺失/);
      assert.match(body.answer, /不是「没有信号」/);
      assert.equal(fetchCalls, 0);

      const txt = await fetch(`${base}?format=text`);
      assert.equal(txt.status, 503);
      assert.match(txt.headers.get("content-type") || "", /text\/plain/);
      assert.match(await txt.text(), /凭据缺失/);
    } finally {
      server.close();
    }
  });

  test("query params pass through; format=text distinguishes failed vs empty; invalid query is 400", async () => {
    const mcp = await startFakeSignalsMcp({ mode: "ok" });
    const app = makeRoute({ url: mcp.url });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}${MARKETING_SIGNALS_PATH}`;
      const r = await fetch(`${base}?sources=ted,worldbank-procnotices&limit_per_source=3&format=text`);
      assert.equal(r.status, 200);
      assert.match(r.headers.get("content-type") || "", /text\/plain/);
      const text = await r.text();
      assert.match(text, /境外信号（2 条）/);
      assert.match(text, /worldbank-procnotices/);
      const call = [...mcp.state.calls].reverse().find((c) => c.method === "tools/call");
      assert.deepEqual(call.params.arguments, { limit_per_source: 3, sources: ["ted", "worldbank-procnotices"] });

      mcp.state.mode = "empty";
      const emptyText = await fetch(`${base}?format=text`);
      assert.equal(emptyText.status, 200);
      assert.match(await emptyText.text(), /查询成功，但没有信号/);

      mcp.state.mode = "timeout";
      const failedText = await fetch(`${base}?format=text`);
      assert.equal(failedText.status, 503);
      const failedBody = await failedText.text();
      assert.match(failedBody, /境外信号查询失败/);
      assert.match(failedBody, /出口层/);
      assert.match(failedBody, /重试时机/);

      const bad = await fetch(`${base}?limit_per_source=0`);
      assert.equal(bad.status, 400);
      const badBody = await bad.json();
      assert.equal(badBody.error.code, "INVALID_QUERY");
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("createMarketingSignalsClient speaks real loopback streamable HTTP (SSE initialize + tools/call)", async () => {
    const mcp = await startFakeSignalsMcp({ mode: "ok" });
    try {
      const client = createMarketingSignalsClient({ url: mcp.url, token: "t", timeoutMs: 1000 });
      const tools = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name), ["signals_recent", "signals_by_entity"]);
      const res = await client.callTool("signals_recent", { limit_per_source: 2 });
      assert.equal(res.status, "ok");
      assert.equal(res.signals.length, 2);
    } finally {
      await mcp.close();
    }
  });
});