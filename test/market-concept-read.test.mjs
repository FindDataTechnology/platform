// test/market-concept-read.test.mjs
//
// us-mkt-verified-value-read — verified-concept value reads:
//   1) concept gate (unknown / unverified / deprecated / ambiguous code) rejects
//      BEFORE any upstream call and never substitutes a concept;
//   2) read → bare {date, value, unit, source_used, from_cache} value rows (date
//      is the point as-of, no independent as_of); value=null dates stay in
//      missing/missing_dates and are never estimated;
//   3) read_series → date-ordered {date, value, unit, source_used} points,
//      explicit fill_gaps=false, derived gaps/source_switches marked derived,
//      missing dates left blank (never interpolated);
//   4) real loopback HTTP: market-public MCP client (JSON + SSE + auth errors)
//      and the express routes /api/solution/marketing/values/{read,series}.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import {
  MarketUpstreamError,
  SERIES_POINT_FIELDS,
  VALUE_ROW_FIELDS,
  buildReadView,
  buildSeriesView,
  createMarketPublicClient,
  fetchConceptCatalog,
  fetchEntityDirectory,
  flattenEntityRows,
  readMarketSeries,
  readMarketValue,
  resolveConceptRef,
  resolveEntityByCode,
} from "../lib/market-concept-read.js";
import {
  MARKET_CONCEPT_READ_PATH,
  MARKET_CONCEPT_SERIES_PATH,
  registerMarketConceptReadRoutes,
} from "../server/routes/market-concept-read.js";

const CONCEPTS = [
  { id: 12, code: "price.close", name_en: "Close price", verified: true, deprecated: false, frequency: "daily", unit: "CNY", entity_type: "stock" },
  { id: 2, code: "price.close", name_en: "Index close", verified: true, deprecated: false, frequency: "daily", unit: "index_points", entity_type: "index" },
  { id: 17, code: "price.close", name_en: "Fund close", verified: true, deprecated: false, frequency: "daily", unit: "CNY", entity_type: "fund" },
  { id: 26, code: "cons.permits.monthly", name_en: "Consumer permits", verified: false, deprecated: false, frequency: "monthly", unit: "index", entity_type: "country" },
  { id: 90, code: "legacy.demo", name_en: "Legacy demo (deprecated)", verified: true, deprecated: true, frequency: "daily", unit: "x", entity_type: "stock" },
];

const DIRECTORY = [
  { id: 7, entity_type: "stock", code: "600000", name_en: "Pudong Development Bank", name_zh: "浦发银行" },
  { id: 8, entity_type: "stock", code: "000300", name_en: "Sample stock", name_zh: "样本股" },
  { id: 3, entity_type: "index", code: "000300", name_en: "CSI 300", name_zh: "沪深300" },
];

const RAW_READ = [
  { date: "2025-01-02", value: 10.13, unit: "CNY", source_used: "astock_sina_daily", from_cache: true },
  { date: "2025-01-01", value: null, error: "no eligible source", detail: "no confirmed binding for this concept", series_state: "gap_in_series" },
];

function rawSeries(overrides = {}) {
  return {
    concept_id: 12,
    entity_type: "stock",
    entity_id: 7,
    start: "2025-01-01",
    end: "2025-01-10",
    count: 3,
    points: [
      { date: "2025-01-02", value: 10.13, unit: "CNY", source_used: "src_a" },
      { date: "2025-01-03", value: 10.2, unit: "CNY", source_used: "src_a" },
      { date: "2025-01-06", value: 10.3, unit: "CNY", source_used: "src_b" },
    ],
    coverage: { requested: 10, covered: 3, missing: [["2025-01-08", "2025-01-09"]], complete: false },
    degraded: { degraded: true, reason: "cache stale" },
    note: "cache only",
    ...overrides,
  };
}

const forbidClient = () => ({
  calls: 0,
  async callTool(tool) {
    this.calls += 1;
    throw new Error(`upstream must not be called (${tool})`);
  },
});

// ── Concept gate ────────────────────────────────────────────────────────────

test("resolveConceptRef accepts verified non-deprecated numeric id", () => {
  const res = resolveConceptRef({ conceptRef: 12, concepts: CONCEPTS });
  assert.equal(res.status, "resolved");
  assert.equal(res.concept.id, 12);
  assert.equal(res.concept.code, "price.close");
  assert.equal(res.concept.verified, true);
});

test("resolveConceptRef rejects unknown, unverified and deprecated without substitution", () => {
  const unk = resolveConceptRef({ conceptRef: 999999, concepts: CONCEPTS });
  assert.equal(unk.status, "rejected");
  assert.equal(unk.reason, "concept_unknown");
  assert.match(unk.answer, /不返回估算值/);
  assert.match(unk.answer, /不静默换一个概念/);

  const unv = resolveConceptRef({ conceptRef: 26, concepts: CONCEPTS });
  assert.equal(unv.status, "rejected");
  assert.equal(unv.reason, "concept_unverified");
  assert.equal(unv.concept.id, 26);
  assert.equal(unv.concept.verified, false);

  const dep = resolveConceptRef({ conceptRef: 90, concepts: CONCEPTS });
  assert.equal(dep.status, "rejected");
  assert.equal(dep.reason, "concept_deprecated");
  assert.equal(dep.concept.deprecated, true);

  const unvByCode = resolveConceptRef({ conceptRef: "cons.permits.monthly", entityType: "country", concepts: CONCEPTS });
  assert.equal(unvByCode.status, "rejected");
  assert.equal(unvByCode.reason, "concept_unverified");
  assert.equal(unvByCode.concept.id, 26);
});

test("resolveConceptRef handles code scoping, case and same-code ambiguity", () => {
  const stock = resolveConceptRef({ conceptRef: "PRICE.CLOSE", entityType: "stock", concepts: CONCEPTS });
  assert.equal(stock.status, "resolved");
  assert.equal(stock.concept.id, 12);

  const fund = resolveConceptRef({ conceptRef: "price.close", entityType: "fund", concepts: CONCEPTS });
  assert.equal(fund.status, "resolved");
  assert.equal(fund.concept.id, 17);

  const amb = resolveConceptRef({ conceptRef: "price.close", concepts: CONCEPTS });
  assert.equal(amb.status, "ambiguous");
  assert.equal(amb.reason, "concept_ambiguous");
  assert.deepEqual(amb.candidates.map((c) => c.id).sort((a, b) => a - b), [2, 12, 17]);

  const unknownCode = resolveConceptRef({ conceptRef: "no.such.concept", entityType: "stock", concepts: CONCEPTS });
  assert.equal(unknownCode.status, "rejected");
  assert.equal(unknownCode.reason, "concept_unknown");
});

test("resolveConceptRef rejects entity_type mismatch and missing concept", () => {
  const mismatch = resolveConceptRef({ conceptRef: 12, entityType: "index", concepts: CONCEPTS });
  assert.equal(mismatch.status, "rejected");
  assert.equal(mismatch.reason, "concept_entity_type_mismatch");
  const missing = resolveConceptRef({ conceptRef: "", concepts: CONCEPTS });
  assert.equal(missing.status, "invalid_request");
  assert.equal(missing.reason, "concept_required");
});

// ── Entity directory ────────────────────────────────────────────────────────

test("flattenEntityRows handles sections, single section and receipt sections", () => {
  assert.equal(flattenEntityRows({ rows: DIRECTORY }).length, 3);
  assert.equal(flattenEntityRows(DIRECTORY).length, 3);
  assert.equal(flattenEntityRows([{ entity_type: "stock", rows: DIRECTORY.slice(0, 2) }, { entity_type: "index", rows: [DIRECTORY[2]] }]).length, 3);
  assert.equal(flattenEntityRows({ entities: DIRECTORY }).length, 3);
  assert.equal(flattenEntityRows({ by_type: { stock: DIRECTORY.slice(0, 2) } }).length, 2);
  assert.deepEqual(flattenEntityRows(null), []);
});

test("resolveEntityByCode resolves uniquely, narrows by type, and reports ambiguity/missing", () => {
  const ok = resolveEntityByCode({ entityCode: "600000", directory: DIRECTORY });
  assert.equal(ok.status, "resolved");
  assert.equal(ok.entity.id, 7);
  assert.equal(ok.entity.entity_type, "stock");

  const amb = resolveEntityByCode({ entityCode: "000300", directory: DIRECTORY });
  assert.equal(amb.status, "ambiguous");
  assert.equal(amb.candidates.length, 2);

  const scoped = resolveEntityByCode({ entityCode: "000300", entityType: "index", directory: DIRECTORY });
  assert.equal(scoped.status, "resolved");
  assert.equal(scoped.entity.id, 3);

  const notFound = resolveEntityByCode({ entityCode: "999999", directory: DIRECTORY });
  assert.equal(notFound.status, "rejected");
  assert.equal(notFound.reason, "entity_not_found");
});

// ── View builders ───────────────────────────────────────────────────────────

test("buildReadView returns bare five-field rows, no as_of, gaps kept in missing", () => {
  const view = buildReadView({ concept: CONCEPTS[0], entity: DIRECTORY[0], dates: ["2025-01-02", "2025-01-01", "2025-01-05"], raw: RAW_READ });
  assert.equal(view.status, "ok");
  assert.equal(view.rows.length, 1);
  assert.deepEqual(Object.keys(view.rows[0]), [...VALUE_ROW_FIELDS]);
  assert.deepEqual(view.rows[0], { date: "2025-01-02", value: 10.13, unit: "CNY", source_used: "astock_sina_daily", from_cache: true });
  assert.equal("as_of" in view.rows[0], false);
  assert.deepEqual(view.missing_dates, ["2025-01-01", "2025-01-05"]);
  assert.equal(view.missing.find((m) => m.date === "2025-01-01").value, null);
  assert.equal(view.missing.find((m) => m.date === "2025-01-01").reason, "no eligible source");
  assert.equal(view.missing.find((m) => m.date === "2025-01-05").reason, "not_returned");
  assert.deepEqual(view.counts, { requested: 3, values: 1, missing: 2 });
  assert.match(view.answer, /不估算、不插值/);
});

test("buildReadView marks unexpected upstream shape as failed with no values", () => {
  const view = buildReadView({ concept: CONCEPTS[0], entity: DIRECTORY[0], dates: ["2025-01-02"], raw: { result: null }, upstreamShapeError: "got object" });
  assert.equal(view.status, "failed");
  assert.equal(view.reason, "upstream_shape_unexpected");
  assert.deepEqual(view.rows, []);
  assert.match(view.answer, /不返回任何估算值/);
});

test("buildSeriesView derives gaps and source switches and never interpolates", () => {
  const view = buildSeriesView({ concept: CONCEPTS[0], entity: DIRECTORY[0], start: "2025-01-01", end: "2025-01-10", raw: rawSeries() });
  assert.equal(view.status, "ok");
  assert.equal(view.count, 3);
  assert.equal(view.upstream_count, 3);
  assert.deepEqual(view.points.map((p) => p.date), ["2025-01-02", "2025-01-03", "2025-01-06"]);
  for (const p of view.points) assert.deepEqual(Object.keys(p), [...SERIES_POINT_FIELDS]);
  assert.equal("switch" in view.points[2], false);
  assert.equal(view.gaps.derived, true);
  assert.equal(view.gaps.window_days, 10);
  assert.equal(view.gaps.window_slots, 10);
  assert.equal(view.gaps.point_count, 3);
  assert.equal(view.gaps.count_window_difference, 7);
  assert.deepEqual(view.gaps.missing_dates, ["2025-01-01", "2025-01-04", "2025-01-05", "2025-01-07", "2025-01-08", "2025-01-09", "2025-01-10"]);
  assert.equal(view.gaps.interpolated, false);
  assert.equal(view.gaps.upstream_complete, false);
  assert.deepEqual(view.gaps.upstream_missing_ranges, [["2025-01-08", "2025-01-09"]]);
  assert.deepEqual(view.gaps.upstream_reported_missing_dates, ["2025-01-08", "2025-01-09"]);
  assert.equal(view.gaps.degraded.degraded, true);
  assert.equal(view.gaps.upstream_note, "cache only");
  assert.deepEqual(view.sources, ["src_a", "src_b"]);
  assert.deepEqual(view.source_switches, [{ date: "2025-01-06", previous_date: "2025-01-03", from: "src_a", to: "src_b" }]);
  assert.equal(view.source_switches_derived, true);
  assert.equal(view.source_switch_upstream_field, false);
  assert.equal(view.provenance.fill_gaps, false);
  assert.equal(view.provenance.unit_consistent, true);
  assert.equal(view.provenance.provenance_complete, true);
  assert.match(view.answer, /缺数留空、未插值/);
  const pointDates = new Set(view.points.map((p) => p.date));
  for (const d of view.gaps.missing_dates) assert.equal(pointDates.has(d), false);
});

test("buildSeriesView follows concept frequency for monthly/yearly slots and keeps null points out", () => {
  const monthly = buildSeriesView({
    concept: { ...CONCEPTS[3], verified: true },
    entity: DIRECTORY[0],
    start: "2025-01-01",
    end: "2025-06-30",
    raw: {
      count: 2,
      points: [
        { date: "2025-01-31", value: 1, unit: "idx", source_used: "s1" },
        { date: "2025-04-30", value: null, unit: "idx", source_used: "s1" },
        { date: "2025-05-31", value: 2, unit: "idx", source_used: "s1" },
      ],
    },
  });
  assert.equal(monthly.points.length, 2);
  assert.equal(monthly.gaps.slot_kind, "month");
  assert.equal(monthly.gaps.window_slots, 6);
  assert.deepEqual(monthly.gaps.missing_months, ["2025-02", "2025-03", "2025-04", "2025-06"]);
  assert.equal(monthly.gaps.missing_dates, null);
  assert.deepEqual(monthly.gaps.null_value_points.map((p) => p.date), ["2025-04-30"]);

  const yearly = buildSeriesView({
    concept: { ...CONCEPTS[0], frequency: "yearly" },
    entity: DIRECTORY[0],
    start: "2020-01-01",
    end: "2024-12-31",
    raw: { count: 2, points: [{ date: "2020-12-31", value: 1, unit: "x", source_used: "s1" }, { date: "2023-12-31", value: 2, unit: "x", source_used: "s1" }] },
  });
  assert.equal(yearly.gaps.slot_kind, "year");
  assert.equal(yearly.gaps.window_slots, 5);
  assert.deepEqual(yearly.gaps.missing_years, ["2021", "2022", "2024"]);
});

// ── Entry points: gate before upstream ──────────────────────────────────────

test("readMarketValue resolves entity_code + verified concept and calls read once", async () => {
  const calls = [];
  const client = {
    async callTool(tool, args) {
      calls.push({ tool, args });
      return RAW_READ;
    },
  };
  const view = await readMarketValue({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 12, entityCode: "600000", dates: ["2025-01-02", "2025-01-01"] });
  assert.equal(view.status, "ok");
  assert.equal(view.upstream_called, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, "read");
  assert.deepEqual(calls[0].args, { concept_id: 12, entity_type: "stock", entity_id: 7, dates: ["2025-01-02", "2025-01-01"] });
  assert.deepEqual(view.rows, [{ date: "2025-01-02", value: 10.13, unit: "CNY", source_used: "astock_sina_daily", from_cache: true }]);
  assert.deepEqual(view.missing_dates, ["2025-01-01"]);
});

test("readMarketValue infers entity type to disambiguate a concept code", async () => {
  const calls = [];
  const client = { async callTool(tool, args) { calls.push({ tool, args }); return RAW_READ; } };
  const view = await readMarketValue({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: "price.close", entityCode: "600000", dates: ["2025-01-02"] });
  assert.equal(view.status, "ok");
  assert.equal(view.concept.id, 12);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.concept_id, 12);
});

test("readMarketValue rejects unverified/deprecated/unknown/ambiguous/mismatch before calling upstream", async () => {
  const client = forbidClient();
  const unv = await readMarketValue({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 26, entityCode: "600000", dates: ["2025-01-02"] });
  assert.equal(unv.status, "rejected");
  assert.equal(unv.reason, "concept_unverified");
  assert.equal(unv.upstream_called, false);
  assert.deepEqual(unv.rows, []);

  const dep = await readMarketValue({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 90, entityCode: "600000", dates: ["2025-01-02"] });
  assert.equal(dep.status, "rejected");
  assert.equal(dep.reason, "concept_deprecated");

  const unk = await readMarketValue({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 999999, entityCode: "600000", dates: ["2025-01-02"] });
  assert.equal(unk.status, "rejected");
  assert.equal(unk.reason, "concept_unknown");

  const amb = await readMarketValue({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: "price.close", entityId: 7, dates: ["2025-01-02"] });
  assert.equal(amb.status, "ambiguous");
  assert.ok(amb.candidates.length >= 2);

  const mismatch = await readMarketValue({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 12, entityCode: "000300", entityType: "index", dates: ["2025-01-02"] });
  assert.equal(mismatch.status, "rejected");
  assert.equal(mismatch.reason, "concept_entity_type_mismatch");

  assert.equal(client.calls, 0);
});

test("readMarketValue validates dates and reports upstream failure honestly", async () => {
  const client = forbidClient();
  const badDates = await readMarketValue({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 12, entityCode: "600000", dates: ["2025/01/02"] });
  assert.equal(badDates.status, "invalid_request");
  assert.equal(badDates.reason, "dates_required");
  assert.equal(client.calls, 0);

  const failing = {
    async callTool() {
      throw new MarketUpstreamError("MCP_TOOL_ERROR", "tool read returned an error: concept 12 is not available on the public face");
    },
  };
  const failed = await readMarketValue({ client: failing, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 12, entityCode: "600000", dates: ["2025-01-02"] });
  assert.equal(failed.status, "failed");
  assert.equal(failed.reason, "upstream_error");
  assert.equal(failed.upstream_called, true);
  assert.deepEqual(failed.rows, []);
  assert.equal(failed.error.code, "MCP_TOOL_ERROR");
  assert.match(failed.answer, /不返回任何估算值/);

  const odd = { async callTool() { return { unexpected: true }; } };
  const shape = await readMarketValue({ client: odd, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 12, entityCode: "600000", dates: ["2025-01-02"] });
  assert.equal(shape.status, "failed");
  assert.equal(shape.reason, "upstream_shape_unexpected");
  assert.deepEqual(shape.rows, []);
});

test("readMarketSeries calls read_series with fill_gaps=false and derives gaps/switches", async () => {
  const calls = [];
  const client = { async callTool(tool, args) { calls.push({ tool, args }); return rawSeries(); } };
  const view = await readMarketSeries({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 12, entityCode: "600000", start: "2025-01-01", end: "2025-01-10" });
  assert.equal(view.status, "ok");
  assert.equal(view.upstream_called, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, "read_series");
  assert.deepEqual(calls[0].args, { concept_id: 12, entity_type: "stock", entity_id: 7, start: "2025-01-01", end: "2025-01-10", fill_gaps: false });
  assert.equal(view.gaps.missing_dates.length, 7);
  assert.equal(view.source_switches.length, 1);
  assert.equal(view.points.length, 3);
});

test("readMarketSeries rejects gated concepts before upstream and validates window/shape", async () => {
  const client = forbidClient();
  const unv = await readMarketSeries({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 26, entityCode: "600000", start: "2025-01-01", end: "2025-01-10" });
  assert.equal(unv.status, "rejected");
  assert.equal(unv.reason, "concept_unverified");
  assert.equal(unv.upstream_called, false);
  assert.deepEqual(unv.points, []);

  const badWindow = await readMarketSeries({ client, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 12, entityCode: "600000", start: "2025-01-10", end: "2025-01-01" });
  assert.equal(badWindow.status, "invalid_request");
  assert.equal(badWindow.reason, "window_invalid");
  assert.equal(client.calls, 0);

  const odd = { async callTool() { return { no_points: [] }; } };
  const shape = await readMarketSeries({ client: odd, concepts: CONCEPTS, directory: DIRECTORY, conceptRef: 12, entityCode: "600000", start: "2025-01-01", end: "2025-01-10" });
  assert.equal(shape.status, "failed");
  assert.equal(shape.reason, "upstream_shape_unexpected");
  assert.deepEqual(shape.points, []);
});

test("fetchConceptCatalog unwraps wrapped pages and fetchEntityDirectory pages entity rows", async () => {
  const tools = [];
  const client = {
    async callTool(tool, args) {
      tools.push({ tool, args });
      if (tool === "list_concepts") return { result: CONCEPTS };
      if (tool === "list_entities") return { entity_type: args.entity_type, total_count: 2, rows: DIRECTORY.filter((e) => e.entity_type === args.entity_type) };
      throw new Error(`unexpected tool ${tool}`);
    },
  };
  const concepts = await fetchConceptCatalog(client);
  assert.equal(concepts.length, CONCEPTS.length);
  const directory = await fetchEntityDirectory(client, { entityTypes: ["stock", "index"] });
  assert.equal(directory.length, 3);
  assert.equal(directory.find((e) => e.id === 7).code, "600000");
  for (const c of directory) assert.equal(typeof c.entity_type, "string");
});

// ── Loopback HTTP fixtures ──────────────────────────────────────────────────

function startHttpServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
      handler(req, res, body);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

const closeServer = (server) => new Promise((resolve) => server.close(resolve));

function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(payload));
}

function sendSse(res, id, result) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`);
}

function makeMcpHandler(state) {
  return (req, res, body) => {
    state.requests.push({ headers: req.headers, body });
    if (state.unauthorized) return sendJson(res, 401, { error: "unauthorized" });
    if (body?.method === "notifications/initialized") {
      res.writeHead(202);
      res.end();
      return;
    }
    if (body?.method === "initialize") {
      return sendJson(
        res,
        200,
        { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake-market-public", version: "1" } } },
        { "mcp-session-id": "fake-session-1" },
      );
    }
    if (body?.method === "tools/list") {
      return sendJson(res, 200, {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          tools: [
            { name: "read", description: "Read a concept for an entity over dates", inputSchema: { type: "object", properties: { concept_id: {}, entity_type: {}, entity_id: {}, dates: {} } } },
            { name: "read_series", description: "Read a series", inputSchema: { type: "object", properties: { concept_id: {}, start: {}, end: {}, fill_gaps: {} } } },
          ],
        },
      });
    }
    if (body?.method === "tools/call") {
      const name = body.params?.name;
      const args = body.params?.arguments ?? {};
      state.calls.push({ name, args });
      if (state.failTool === name) {
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: body.id,
          result: { isError: true, content: [{ type: "text", text: `Error calling tool '${name}': upstream boom` }] },
        });
      }
      if (name === "list_concepts") {
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: body.id,
          result: { structuredContent: { result: CONCEPTS }, content: [{ type: "text", text: JSON.stringify({ result: CONCEPTS }) }] },
        });
      }
      if (name === "list_entities") {
        const rows = DIRECTORY.filter((e) => e.entity_type === args.entity_type);
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: body.id,
          result: { structuredContent: { entity_type: args.entity_type, total_count: rows.length, rows }, content: [] },
        });
      }
      if (name === "read") {
        if (state.sse) {
          return sendSse(res, body.id, { structuredContent: { result: RAW_READ }, content: [{ type: "text", text: JSON.stringify(RAW_READ) }] });
        }
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: body.id,
          result: { structuredContent: { result: RAW_READ }, content: [{ type: "text", text: JSON.stringify(RAW_READ) }] },
        });
      }
      if (name === "read_series") {
        const payload = rawSeries({ start: args.start ?? "2025-01-01", end: args.end ?? "2025-01-10", concept_id: args.concept_id ?? 12, entity_type: args.entity_type ?? "stock", entity_id: args.entity_id ?? 7 });
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: body.id,
          result: { structuredContent: payload, content: [{ type: "text", text: JSON.stringify(payload) }] },
        });
      }
      return sendJson(res, 200, { jsonrpc: "2.0", id: body.id, result: { isError: true, content: [{ type: "text", text: `unknown tool ${name}` }] } });
    }
    return sendJson(res, 400, { error: "bad request" });
  };
}

test("createMarketPublicClient speaks loopback MCP over JSON and SSE with bearer token", async () => {
  const state = { requests: [], calls: [], sse: true };
  const { server, url } = await startHttpServer(makeMcpHandler(state));
  try {
    const client = createMarketPublicClient({ url, token: "test-token", timeoutMs: 5000 });
    const tools = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["read", "read_series"]);
    const raw = await client.callTool("read", { concept_id: 12, entity_type: "stock", entity_id: 7, dates: ["2025-01-02"] });
    assert.deepEqual(raw, RAW_READ);
    const series = await client.callTool("read_series", { concept_id: 12, entity_type: "stock", entity_id: 7, start: "2025-01-01", end: "2025-01-10", fill_gaps: false });
    assert.equal(series.points.length, 3);
    assert.equal(state.calls.at(-1).args.fill_gaps, false);
    for (const req of state.requests) {
      assert.equal(req.headers.authorization, "Bearer test-token");
      if (req.body?.method !== "initialize") assert.equal(req.headers["mcp-session-id"], "fake-session-1");
    }
  } finally {
    await closeServer(server);
  }
});

test("createMarketPublicClient surfaces unauthorized and tool errors as MarketUpstreamError", async () => {
  const state = { requests: [], calls: [], unauthorized: true };
  const { server, url } = await startHttpServer(makeMcpHandler(state));
  try {
    const client = createMarketPublicClient({ url, token: "bad", timeoutMs: 5000 });
    await assert.rejects(() => client.listTools(), (err) => err instanceof MarketUpstreamError && err.code === "MCP_UNAUTHORIZED" && err.status === 401);
  } finally {
    await closeServer(server);
  }

  const state2 = { requests: [], calls: [], failTool: "read" };
  const { server: server2, url: url2 } = await startHttpServer(makeMcpHandler(state2));
  try {
    const client = createMarketPublicClient({ url: url2, token: "ok", timeoutMs: 5000 });
    await assert.rejects(
      () => client.callTool("read", { concept_id: 12 }),
      (err) => err instanceof MarketUpstreamError && err.code === "MCP_TOOL_ERROR" && /upstream boom/.test(err.message),
    );
  } finally {
    await closeServer(server2);
  }
});

async function withRouteServer(fn) {
  const state = { requests: [], calls: [] };
  const mcp = await startHttpServer(makeMcpHandler(state));
  const client = createMarketPublicClient({ url: mcp.url, token: "route-token", timeoutMs: 5000 });
  const app = express();
  registerMarketConceptReadRoutes(app, { client, cacheTtlMs: 60_000 });
  const routeServer = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${routeServer.address().port}`;
  try {
    await fn({ base, state });
  } finally {
    await closeServer(routeServer);
    await closeServer(mcp.server);
  }
}

const getJson = async (url, headers = {}) => {
  const res = await fetch(url, { headers });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, headers: res.headers, body, text };
};

test("route /values/read returns 200 value row + missing gap and sets no-store headers", async () => {
  await withRouteServer(async ({ base }) => {
    const res = await getJson(`${base}${MARKET_CONCEPT_READ_PATH}?entity_code=600000&concept=12&dates=2025-01-02,2025-01-01`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store, max-age=0");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.body.available, true);
    assert.equal(res.body.status, "ok");
    assert.equal(res.body.upstream_called, true);
    assert.equal(res.body.concept.id, 12);
    assert.equal(res.body.entity.id, 7);
    assert.deepEqual(res.body.rows, [{ date: "2025-01-02", value: 10.13, unit: "CNY", source_used: "astock_sina_daily", from_cache: true }]);
    assert.deepEqual(res.body.missing_dates, ["2025-01-01"]);
    assert.match(res.body.answer, /不估算、不插值/);
  });
});

test("route /values/read rejects unverified concept with 422 and never calls upstream read", async () => {
  await withRouteServer(async ({ base, state }) => {
    const res = await getJson(`${base}${MARKET_CONCEPT_READ_PATH}?entity_code=600000&concept=26&dates=2025-01-02`);
    assert.equal(res.status, 422);
    assert.equal(res.body.available, true);
    assert.equal(res.body.status, "rejected");
    assert.equal(res.body.reason, "concept_unverified");
    assert.equal(res.body.upstream_called, false);
    assert.deepEqual(res.body.rows, []);
    assert.equal(state.calls.filter((c) => c.name === "read").length, 0);
  });
});

test("route /values/read maps 400 missing params, 409 ambiguous code and 503 upstream failure", async () => {
  await withRouteServer(async ({ base }) => {
    const noDates = await getJson(`${base}${MARKET_CONCEPT_READ_PATH}?entity_code=600000&concept=12`);
    assert.equal(noDates.status, 400);
    assert.equal(noDates.body.reason, "dates_required");

    const amb = await getJson(`${base}${MARKET_CONCEPT_READ_PATH}?entity_id=7&concept=price.close&dates=2025-01-02`);
    assert.equal(amb.status, 409);
    assert.equal(amb.body.status, "ambiguous");
    assert.ok(amb.body.candidates.length >= 2);
  });

  const state = { requests: [], calls: [], failTool: "read" };
  const mcp = await startHttpServer(makeMcpHandler(state));
  const app = express();
  registerMarketConceptReadRoutes(app, { client: createMarketPublicClient({ url: mcp.url, token: "t", timeoutMs: 5000 }) });
  const routeServer = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const res = await getJson(`http://127.0.0.1:${routeServer.address().port}${MARKET_CONCEPT_READ_PATH}?entity_code=600000&concept=12&dates=2025-01-02`);
    assert.equal(res.status, 503);
    assert.equal(res.body.available, false);
    assert.equal(res.body.status, "failed");
    assert.equal(res.body.reason, "upstream_error");
    assert.equal(res.body.upstream_called, true);
  } finally {
    await closeServer(routeServer);
    await closeServer(mcp.server);
  }
});

test("route /values/series returns points with derived gaps and supports format=text", async () => {
  await withRouteServer(async ({ base, state }) => {
    const res = await getJson(`${base}${MARKET_CONCEPT_SERIES_PATH}?entity_code=600000&concept=12&start=2025-01-01&end=2025-01-10`);
    assert.equal(res.status, 200);
    assert.equal(res.body.available, true);
    assert.equal(res.body.status, "ok");
    assert.equal(res.body.points.length, 3);
    assert.equal(res.body.source_switches.length, 1);
    assert.equal(res.body.source_switches_derived, true);
    assert.equal(res.body.source_switch_upstream_field, false);
    assert.equal(res.body.gaps.derived, true);
    assert.equal(res.body.gaps.window_days, 10);
    assert.equal(res.body.gaps.missing_dates.length, 7);
    assert.equal(res.body.gaps.interpolated, false);
    const seriesCalls = state.calls.filter((c) => c.name === "read_series");
    assert.equal(seriesCalls.length, 1);
    assert.equal(seriesCalls[0].args.fill_gaps, false);

    const textRes = await fetch(`${base}${MARKET_CONCEPT_SERIES_PATH}?entity_code=600000&concept=12&start=2025-01-01&end=2025-01-10&format=text`);
    assert.equal(textRes.status, 200);
    assert.match(textRes.headers.get("content-type"), /text\/plain/);
    const textBody = await textRes.text();
    assert.match(textBody, /缺数留空、未插值/);
  });
});

test("route /values/series rejects unverified concept with 422 before upstream read_series", async () => {
  await withRouteServer(async ({ base, state }) => {
    const res = await getJson(`${base}${MARKET_CONCEPT_SERIES_PATH}?entity_code=600000&concept=26&start=2025-01-01&end=2025-01-10`);
    assert.equal(res.status, 422);
    assert.equal(res.body.reason, "concept_unverified");
    assert.equal(res.body.upstream_called, false);
    assert.deepEqual(res.body.points, []);
    assert.equal(state.calls.filter((c) => c.name === "read_series").length, 0);
  });
});