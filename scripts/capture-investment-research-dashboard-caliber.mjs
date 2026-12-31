#!/usr/bin/env node
// Capture a dated receipt for product-blueprints/investment-research.yaml story
// `us-inv-dashboard-caliber` (acc-inv-dash-1 / acc-inv-dash-2):
// 看板数据与取数同口径，可直接引用.
//
// Precondition (Given): fd-daas-mcp is wired through the same agent path a
// session uses (`buildWorkMcpPlan`, market-catalog configTemplate.url + operator
// Bearer key). Live `alerts_list_series` lists the series (indicator/source/
// latest_date) and live `alerts_get_series_latest` returns the latest rows
// (date/value) for the three demo series — everything is read live, never
// hand-written.
//
// Then the platform's real dashboard-caliber carrier is exercised end-to-end
// over loopback HTTP (`registerInvestmentDashboardCaliberRoutes` + real
// service):
//   POST /api/investment-research/dashboard/refresh   → readings with source/
//        latest_date/refresh_time + KPIRow metrics (刷新时间) + DashboardGrid
//        widgets + FilterBar defs
//   GET  /api/investment-research/dashboard?indicator=… → FilterBar filter
//   POST /api/investment-research/dashboard/calibrate → point-by-point compare
//        against a second fresh live alerts_list_series call (latest_date /
//        refresh_time / source must match at every point)
//   GET  /api/investment-research/dashboard/calibration → readback
// Negative controls are run on the same real route: a tampered latest_date must
// be reported as all_match=false with the mismatched point named, and an
// absent indicator filter must return count=0.
//
// The operator key is never written to the receipt.
//
// Usage: node scripts/capture-investment-research-dashboard-caliber.mjs
// Exit: 0=captured | 2=missing credential / wiring / MCP precondition / capture failed

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorkMcpPlan, resolveMcpInvocationKey } from "../facet/cli/work-mcp.mjs";
import { createDashboardCaliberService } from "../lib/investment-dashboard-caliber.js";
import { registerInvestmentDashboardCaliberRoutes } from "../server/routes/investment-dashboard-caliber.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_PATH = path.join(
  ROOT,
  "openspec/changes/investment-research-dashboard-caliber/receipts/dashboard-caliber-2026-12-29.json",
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
const TARGETS = [
  { indicator: "000001_close", source: "astock" },
  { indicator: "000001_ma10", source: "astock" },
  { indicator: "000300_close", source: "astock" },
];
const LATEST_ARGS = {
  source_table: "observations",
  date_column: "date",
  value_column: "value",
  limit: 5,
};
const LEGACY_EVIDENCE_FILE = "domain-demo-readings.snapshot.json";

function fail(code, msg) {
  console.error(`capture-investment-research-dashboard-caliber: ${code}: ${msg}`);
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

function makeMcpClient(key, endpoint) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${key}`,
  };
  let rpcId = 1;
  let sessionHeaders = {};
  const post = async (payload) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { ...headers, ...sessionHeaders },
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
  const call = async (name, args) => {
    const calledAt = new Date().toISOString();
    const res = await post({
      jsonrpc: "2.0",
      id: rpcId++,
      method: "tools/call",
      params: { name, arguments: args },
    });
    if (res.status >= 400) throw new Error(`${name} HTTP ${res.status}: ${res.text.slice(0, 300)}`);
    const doc = parseRpcPayload(res.contentType, res.text);
    if (doc.error) throw new Error(`${name} JSON-RPC error: ${JSON.stringify(doc.error)}`);
    const result = doc.result ?? {};
    if (result.isError === true) throw new Error(`${name} returned isError=true: ${res.text.slice(0, 300)}`);
    return { calledAt, result };
  };
  return {
    async init() {
      const res = await post({
        jsonrpc: "2.0",
        id: rpcId++,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "facet-dashboard-caliber-capture", version: "1.0.0" },
        },
      });
      if (res.status >= 400) throw new Error(`initialize HTTP ${res.status}: ${res.text.slice(0, 300)}`);
      const doc = parseRpcPayload(res.contentType, res.text);
      if (doc.error) throw new Error(`initialize JSON-RPC error: ${JSON.stringify(doc.error)}`);
      if (res.session) sessionHeaders = { "mcp-session-id": res.session };
      await post({ jsonrpc: "2.0", method: "notifications/initialized" });
      const toolsRes = await post({ jsonrpc: "2.0", id: rpcId++, method: "tools/list", params: {} });
      if (toolsRes.status >= 400) throw new Error(`tools/list HTTP ${toolsRes.status}: ${toolsRes.text.slice(0, 300)}`);
      const toolsDoc = parseRpcPayload(toolsRes.contentType, toolsRes.text);
      return {
        server: {
          name: doc.result?.serverInfo?.name ?? null,
          version: doc.result?.serverInfo?.version ?? null,
          protocolVersion: doc.result?.protocolVersion ?? null,
        },
        toolNames: (toolsDoc.result?.tools ?? []).map((t) => String(t?.name ?? "")),
      };
    },
    call,
  };
}

function seriesArrayOf(result) {
  let series = result?.structuredContent?.series ?? null;
  if (!series) {
    const textPart = (result?.content ?? []).find((c) => c.type === "text");
    series = JSON.parse(String(textPart?.text ?? "{}")).series ?? null;
  }
  if (!Array.isArray(series)) throw new Error("alerts_list_series returned no series array");
  return series;
}

function rowsOf(result) {
  const rows = result?.structuredContent?.rows ?? null;
  if (Array.isArray(rows)) return rows;
  const textPart = (result?.content ?? []).find((c) => c.type === "text");
  const parsed = JSON.parse(String(textPart?.text ?? "{}"));
  if (Array.isArray(parsed.rows)) return parsed.rows;
  throw new Error(`alerts_get_series_latest returned no rows: ${JSON.stringify(parsed).slice(0, 200)}`);
}

function startRouteServer(service) {
  const routes = new Map();
  const app = {
    get: (p, handler) => { routes.set(`GET ${p}`, handler); },
    post: (p, handler) => { routes.set(`POST ${p}`, handler); },
  };
  registerInvestmentDashboardCaliberRoutes({ app, dashboardCaliberService: service });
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

function sha256Of(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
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

  const client = makeMcpClient(key, endpoint);
  let initInfo;
  try {
    initInfo = await client.init();
  } catch (err) {
    fail("MCP_INIT", String(err?.message ?? err));
  }
  const alertsToolsExposed = initInfo.toolNames.filter((name) => name.startsWith("alerts_"));
  if (!initInfo.toolNames.includes("alerts_list_series")) {
    fail("TOOL_MISSING", `alerts_list_series not exposed (alerts tools: ${alertsToolsExposed.join(",")})`);
  }
  if (!initInfo.toolNames.includes("alerts_get_series_latest")) {
    fail("TOOL_MISSING", `alerts_get_series_latest not exposed (alerts tools: ${alertsToolsExposed.join(",")})`);
  }

  // Live call #1: alerts_list_series → series snapshot used to build the dashboard.
  let firstList;
  try {
    firstList = await client.call("alerts_list_series", {});
  } catch (err) {
    fail("LIST_SERIES", String(err?.message ?? err));
  }
  const allSeries = seriesArrayOf(firstList.result);
  const observations = allSeries.filter((s) => s?.table === "observations" && typeof s?.indicator === "string" && typeof s?.source === "string");
  if (observations.length === 0) fail("LIST_SERIES", "alerts_list_series returned no observations series");
  const targets = TARGETS.map(({ indicator, source }) => {
    const hit = observations.find((s) => s.indicator === indicator && s.source === source && typeof s.latest_date === "string");
    if (!hit) fail("TARGET_MISSING", `alerts_list_series does not list target series ${source}:${indicator}`);
    return {
      table: hit.table,
      source: hit.source,
      function_name: hit.function_name ?? null,
      indicator: hit.indicator,
      row_count: hit.row_count ?? null,
      latest_date: hit.latest_date,
    };
  });

  // Live calls: alerts_get_series_latest for the three demo series.
  const latestEntries = [];
  const latestReceipts = [];
  for (const target of targets) {
    const request = {
      ...LATEST_ARGS,
      series_filter_json: { indicator: target.indicator, source: target.source },
    };
    let call;
    try {
      call = await client.call("alerts_get_series_latest", request);
    } catch (err) {
      fail("SERIES_LATEST", `${target.source}:${target.indicator}: ${String(err?.message ?? err)}`);
    }
    const rows = rowsOf(call.result).map((r) => ({ date: r.date, value: r.value }));
    if (rows.length === 0) fail("SERIES_LATEST", `${target.source}:${target.indicator} returned no rows`);
    if (rows[0].date !== target.latest_date) {
      fail(
        "SERIES_LATEST",
        `${target.source}:${target.indicator} latest row date=${rows[0].date} != series latest_date=${target.latest_date}`,
      );
    }
    latestEntries.push({ indicator: target.indicator, source: target.source, rows });
    latestReceipts.push({ indicator: target.indicator, source: target.source, called_at: call.calledAt, request, rows });
  }

  const service = createDashboardCaliberService();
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

    // 1) Refresh the dashboard from the live series snapshot + live latest rows.
    const refreshBody = {
      series: observations,
      latest: latestEntries,
      refreshed_at: capturedAt.toISOString(),
    };
    const refresh = await httpCall("POST", "/api/investment-research/dashboard/refresh", refreshBody);
    if (refresh.status !== 200 || refresh.body?.ok !== true) {
      fail("REFRESH_FAILED", JSON.stringify(refresh.body).slice(0, 400));
    }
    const readings = Array.isArray(refresh.body.readings) ? refresh.body.readings : [];
    if (readings.length !== observations.length) {
      fail("REFRESH_SHAPE", `readings=${readings.length} != observations=${observations.length}`);
    }
    const targetReadings = targets.map((t) => {
      const keyOf = `${t.source}:${t.indicator}`;
      const reading = readings.find((r) => r.series_key === keyOf);
      if (!reading) fail("REFRESH_SHAPE", `missing reading for ${keyOf}`);
      if (reading.latest_date !== t.latest_date || reading.refresh_time !== t.latest_date) {
        fail("REFRESH_MISMATCH", `${keyOf} reading latest_date/refresh_time != series latest_date`);
      }
      return reading;
    });
    const refreshedAtIso = refresh.body.refreshed_at;

    // 2) FilterBar filter by indicator → cite the cell reading (source identifier present).
    const target0 = targets[0];
    const filterQuery = `indicator=${encodeURIComponent(target0.indicator)}`;
    const filtered = await httpCall("GET", `/api/investment-research/dashboard?${filterQuery}`);
    if (filtered.status !== 200 || filtered.body?.ok !== true) {
      fail("FILTER_FAILED", JSON.stringify(filtered.body).slice(0, 400));
    }
    if (filtered.body.count !== 1 || filtered.body.readings?.[0]?.series_key !== `${target0.source}:${target0.indicator}`) {
      fail("FILTER_SHAPE", `indicator filter returned count=${filtered.body.count}`);
    }

    // 3) Negative control on the real route: indicator filter with no match.
    const absentFilter = await httpCall(
      "GET",
      `/api/investment-research/dashboard?indicator=${encodeURIComponent("000000_nonexistent")}`,
    );
    if (absentFilter.status !== 200 || absentFilter.body?.ok !== true || absentFilter.body?.count !== 0) {
      fail("NEGATIVE_FILTER", `absent indicator filter returned count=${absentFilter.body?.count}`);
    }

    // 4) Negative control on the real route: tampered series latest_date must be flagged.
    const tamperedKey = `${target0.source}:${target0.indicator}`;
    const tamperedLatestDate = "2000-01-01";
    const tamperedSeries = observations.map((s) =>
      s.source === target0.source && s.indicator === target0.indicator ? { ...s, latest_date: tamperedLatestDate } : s,
    );
    const tampered = await httpCall("POST", "/api/investment-research/dashboard/calibrate", {
      series: tamperedSeries,
    });
    if (tampered.status !== 200 || tampered.body?.ok !== true) {
      fail("NEGATIVE_CALIBRATE", JSON.stringify(tampered.body).slice(0, 400));
    }
    if (tampered.body.all_match !== false || !(tampered.body.mismatches ?? []).some((m) => m.series_key === tamperedKey)) {
      fail("NEGATIVE_CALIBRATE", "tampered latest_date was not reported as a mismatch — refusing to write receipt");
    }

    // 5) Live call #2: fresh alerts_list_series, then point-by-point calibration.
    let freshList;
    try {
      freshList = await client.call("alerts_list_series", {});
    } catch (err) {
      fail("LIST_SERIES_FRESH", String(err?.message ?? err));
    }
    const freshAll = seriesArrayOf(freshList.result);
    const freshObservations = freshAll.filter(
      (s) => s?.table === "observations" && typeof s?.indicator === "string" && typeof s?.source === "string",
    );
    const calibrated = await httpCall("POST", "/api/investment-research/dashboard/calibrate", {
      series: freshObservations,
    });
    if (calibrated.status !== 200 || calibrated.body?.ok !== true) {
      fail("CALIBRATE_FAILED", JSON.stringify(calibrated.body).slice(0, 400));
    }
    if (calibrated.body.all_match !== true || calibrated.body.mismatched !== 0) {
      fail(
        "CALIBRATE_MISMATCH",
        `all_match=${calibrated.body.all_match} mismatched=${calibrated.body.mismatched}: ${JSON.stringify(calibrated.body.mismatches).slice(0, 400)}`,
      );
    }
    if (calibrated.body.checked !== readings.length || calibrated.body.matched !== readings.length) {
      fail("CALIBRATE_SHAPE", `checked=${calibrated.body.checked} matched=${calibrated.body.matched} readings=${readings.length}`);
    }

    // 6) Readback.
    const calibrationReadback = await httpCall("GET", "/api/investment-research/dashboard/calibration");
    if (calibrationReadback.status !== 200 || calibrationReadback.body?.calibrated !== true) {
      fail("CALIBRATION_READBACK", JSON.stringify(calibrationReadback.body).slice(0, 400));
    }

    const targetKeys = new Set(targets.map((t) => `${t.source}:${t.indicator}`));
    const targetKpiMetrics = (refresh.body.kpi?.metrics ?? []).filter((m) => targetKeys.has(m.key));
    const targetGridWidgets = (refresh.body.grid?.widgets ?? []).filter((w) => targetKeys.has(w.id?.replace(/^widget:/, "")));
    const calibrationBody = calibrated.body;
    const readbackCalibration = calibrationReadback.body.calibration ?? {};
    const legacyPath = path.join(ROOT, LEGACY_EVIDENCE_FILE);

    const receipt = {
      schema: "investment-dashboard-caliber-receipt/1",
      story: "us-inv-dashboard-caliber",
      receipt_date: localDate,
      captured_at: capturedAt.toISOString(),
      legacy_evidence_file: {
        name: LEGACY_EVIDENCE_FILE,
        present: fs.existsSync(legacyPath),
        note: "产品蓝图 solves 第三条原引的 domain-demo-readings.snapshot.json 在本仓不存在；本回执是新的同源校准带日期回执（涵盖看板读数 vs alerts_list_series 逐点 latest_date 对照）。",
      },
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
        server: initInfo.server,
        alerts_list_series: {
          called_at: firstList.calledAt,
          series_count: allSeries.length,
          observations_count: observations.length,
          targets,
          alerts_tools_exposed: alertsToolsExposed,
        },
        alerts_get_series_latest: {
          tool_exposed: true,
          args_template: LATEST_ARGS,
          targets: latestReceipts,
        },
      },
      dashboard_refresh: {
        at: refresh.at,
        method: refresh.method,
        endpoint: refresh.endpoint,
        status: refresh.status,
        request: {
          series_count: observations.length,
          latest_targets: latestEntries.map((e) => ({ indicator: e.indicator, source: e.source, rows: e.rows })),
          refreshed_at: capturedAt.toISOString(),
        },
        body: {
          ok: refresh.body.ok,
          schema: refresh.body.schema,
          refreshed_at: refreshedAtIso,
          refresh_date: refresh.body.refresh_date,
          total: refresh.body.total,
          count: refresh.body.count,
          filters: refresh.body.filters,
          readings_count: readings.length,
          readings_digest_sha256: sha256Of(readings),
          target_readings: targetReadings,
          target_kpi_metrics: targetKpiMetrics,
          target_grid_widgets: targetGridWidgets,
        },
      },
      filter_check: {
        at: filtered.at,
        method: filtered.method,
        endpoint: filtered.endpoint,
        request: { query: { indicator: target0.indicator } },
        status: filtered.status,
        body: filtered.body,
      },
      negative_controls: {
        tampered_calibration: {
          at: tampered.at,
          method: tampered.method,
          endpoint: tampered.endpoint,
          request: {
            series_count: tamperedSeries.length,
            tampered: { series_key: tamperedKey, dashboard_latest_date: target0.latest_date, series_latest_date: tamperedLatestDate },
          },
          status: tampered.status,
          body: {
            ok: tampered.body.ok,
            schema: tampered.body.schema,
            calibrated_at: tampered.body.calibrated_at,
            refreshed_at: tampered.body.refreshed_at,
            checked: tampered.body.checked,
            matched: tampered.body.matched,
            mismatched: tampered.body.mismatched,
            all_match: tampered.body.all_match,
            mismatches: tampered.body.mismatches,
          },
        },
        absent_indicator_filter: {
          at: absentFilter.at,
          method: absentFilter.method,
          endpoint: absentFilter.endpoint,
          request: { query: { indicator: "000000_nonexistent" } },
          status: absentFilter.status,
          body: {
            ok: absentFilter.body.ok,
            schema: absentFilter.body.schema,
            total: absentFilter.body.total,
            count: absentFilter.body.count,
            readings: absentFilter.body.readings,
          },
        },
      },
      calibration: {
        fresh_alerts_list_series: {
          called_at: freshList.calledAt,
          series_count: freshAll.length,
          observations_count: freshObservations.length,
        },
        at: calibrated.at,
        method: calibrated.method,
        endpoint: calibrated.endpoint,
        request: { series_count: freshObservations.length },
        status: calibrated.status,
        body: calibrationBody,
      },
      calibration_readback: {
        at: calibrationReadback.at,
        method: calibrationReadback.method,
        endpoint: calibrationReadback.endpoint,
        status: calibrationReadback.status,
        body: {
          ok: calibrationReadback.body.ok,
          schema: calibrationReadback.body.schema,
          calibrated: calibrationReadback.body.calibrated,
          refreshed_at: calibrationReadback.body.refreshed_at,
          calibration: {
            calibrated_at: readbackCalibration.calibrated_at,
            refreshed_at: readbackCalibration.refreshed_at,
            checked: readbackCalibration.checked,
            matched: readbackCalibration.matched,
            mismatched: readbackCalibration.mismatched,
            all_match: readbackCalibration.all_match,
            mismatches: readbackCalibration.mismatches,
          },
        },
      },
    };

    const text = JSON.stringify(receipt, null, 2) + "\n";
    if (text.includes(key)) fail("KEY_LEAK", "receipt contains the operator key — refusing to write");
    fs.mkdirSync(path.dirname(RECEIPT_PATH), { recursive: true });
    fs.writeFileSync(RECEIPT_PATH, text, "utf8");
    console.log(
      `captured ${path.relative(ROOT, RECEIPT_PATH)} date=${receipt.receipt_date} readings=${readings.length} calibrated=${calibrationBody.checked}/${calibrationBody.matched} all_match=${calibrationBody.all_match} filtered=${filtered.body.count} targets=${targets.map((t) => `${t.source}:${t.indicator}@${t.latest_date}`).join(",")}`,
    );
  } finally {
    if (serverHandle) await serverHandle.close();
  }
}

main().catch((err) => fail("THROW", err?.stack || String(err)));