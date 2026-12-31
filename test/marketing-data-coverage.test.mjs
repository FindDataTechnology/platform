// test/marketing-data-coverage.test.mjs
//
// us-mkt-data-coverage-browse — "你们有哪些数据" data coverage browse:
//   1) concept list FIRST: verified, non-deprecated concepts only (concept id,
//      name, verified flag, frequency/unit; unverified/deprecated excluded and
//      counted, never hidden);
//   2) coverage counts per concept from data_stats({concept_id}) → rows /
//      latest_date / last_fetch (measured envelope {concepts:[...], stores:[]});
//      a no-row concept is rows=0 with null latest_date/last_fetch, never
//      estimated; the annotation wording ("concept and entity coverage
//      counts") vs actual shape is recorded as a discrepancy;
//   3) cross-corroboration: concept catalog total vs data_stats summary,
//      verified concept definitions vs per-concept coverage entries, and the
//      entity directory count = ACTUAL list_entities rows returned — a
//      total_count vs rows mismatch is flagged and the actual rows count is
//      authoritative;
//   4) real loopback HTTP: the anonymous public route
//      GET /api/marketing/public/data-coverage via an injected client and via
//      the real streamable-HTTP market-public client against a fake MCP server.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express from "express";
import {
  COVERAGE_SCHEMA,
  PER_CONCEPT_COVERAGE_FIELDS,
  buildConceptList,
  buildCoverageView,
  buildDirectorySection,
  corroborateCoverage,
  extractPerConceptCoverage,
  extractStatsDetail,
  extractStatsSummary,
  fetchDirectorySections,
  probeMarketDataCoverage,
} from "../lib/marketing-data-coverage.js";
import {
  MARKET_DATA_COVERAGE_PATH,
  registerMarketingDataCoverageRoutes,
} from "../server/routes/marketing-data-coverage.js";

const RAW_CONCEPTS = [
  { id: 26, code: "cons.permits.monthly", name_en: "Dwelling units approved", name_zh: "住宅建筑许可套数", category: "工业", unit: "个", frequency: "monthly", entity_type: "country", verified: false, deprecated: false },
  { id: 17, code: "price.close", name_en: "price.close", name_zh: "price.close", unit: "CNY", frequency: "daily", entity_type: "fund", verified: true, deprecated: false },
  { id: 1, code: "price.amount", name_en: "price.amount", name_zh: "price.amount", unit: "currency", frequency: "daily", entity_type: "index", verified: true, deprecated: false },
  { id: 2, code: "price.close", name_en: "price.close", name_zh: "price.close", unit: "point", frequency: "daily", entity_type: "index", verified: true, deprecated: false },
  { id: 32, code: "wage.average.urban_unit", name_en: "Average wage", name_zh: "城镇非私营单位就业人员平均工资", unit: "元", frequency: "yearly", entity_type: "province", verified: true, deprecated: false },
  { id: 12, code: "price.close", name_en: "price.close", name_zh: "price.close", unit: "CNY", frequency: "daily", entity_type: "stock", verified: true, deprecated: false },
  { id: 90, code: "legacy.demo", name_en: "Legacy demo", name_zh: "旧概念", unit: "x", frequency: "daily", entity_type: "stock", verified: true, deprecated: true },
];

const STATS_SUMMARY = {
  total_concepts: 7,
  covered_concepts: 1,
  concepts_with_observations: 5,
  total_stored_rows: 900,
  gap_concepts: 0,
  stale_concepts: 1,
  per_entity_type: {
    crypto: { stored_rows: 100, concepts: 1 },
    fund: { stored_rows: 300, concepts: 1 },
    index: { stored_rows: 400, concepts: 1 },
    province: { stored_rows: 31, concepts: 1 },
    stock: { stored_rows: 69, concepts: 1 },
  },
  stores: [],
};

const STATS_DETAIL = {
  sampled_at: "2026-12-25T21:58:01.267528",
  concepts: [{ concept_id: 10, code: "CRYPTO_PRICE", rows: 100, latest_date: "2026-12-24", last_fetch: "2026-12-25T13:57:59", sources: 1 }],
  stores: [],
};

const STATS_BY_CONCEPT = {
  17: { concepts: [{ concept_id: 17, code: "price.close", rows: 300, latest_date: "2026-12-28", last_fetch: "2026-12-28T10:40:18.609968", sources: 1 }], stores: [] },
  1: { concepts: [], stores: [] },
  2: { concepts: [{ concept_id: 2, code: "price.close", rows: 400, latest_date: "2026-12-28", last_fetch: "2026-12-28T10:40:22.396379", sources: 1 }], stores: [] },
  32: { concepts: [{ concept_id: 32, code: "wage.average.urban_unit", rows: 31, latest_date: "2024", last_fetch: "2026-12-26T16:48:51.505372", sources: 1 }], stores: [] },
  12: { concepts: [{ concept_id: 12, code: "price.close", rows: 69, latest_date: "2026-12-28", last_fetch: "2026-12-28T10:40:14.065235", sources: 2 }], stores: [] },
};

const DIRECTORY_ROWS = [
  { id: 17, entity_type: "fund", code: "510300", name_en: null, name_zh: "510300" },
  { id: 2, entity_type: "index", code: "000300", name_en: null, name_zh: "000300" },
  { id: 32, entity_type: "province", code: "440000", name_en: null, name_zh: "广东省" },
  { id: 12, entity_type: "stock", code: "600000", name_en: "SPDB", name_zh: "浦发银行" },
];

const DIRECTORY_SECTIONS = DIRECTORY_ROWS.map((row) =>
  buildDirectorySection({
    entityType: row.entity_type,
    totalCount: 1,
    reportedCount: 1,
    rows: [row],
  }),
);

test("buildConceptList keeps only verified non-deprecated concepts and reports excluded counts", () => {
  const list = buildConceptList(RAW_CONCEPTS);
  assert.equal(list.total_returned, 7);
  assert.equal(list.verified_count, 5);
  assert.deepEqual(list.excluded, { unverified: 1, deprecated: 1 });
  assert.deepEqual(list.concepts.map((c) => c.concept_id), [17, 1, 2, 32, 12]);
  for (const c of list.concepts) {
    assert.equal(c.verified, true);
    assert.equal(c.deprecated, false);
    assert.ok("concept_id" in c && "name" in c && "frequency" in c && "unit" in c);
  }
  assert.ok(!list.concepts.some((c) => c.concept_id === 26), "unverified concept must not enter the concept list");
  assert.ok(!list.concepts.some((c) => c.concept_id === 90), "deprecated concept must not enter the concept list");
  assert.equal(list.concepts.find((c) => c.concept_id === 32).name, "城镇非私营单位就业人员平均工资");
  assert.equal(list.concepts.find((c) => c.concept_id === 32).frequency, "yearly");
  assert.equal(list.concepts.find((c) => c.concept_id === 32).unit, "元");
});

test("extractPerConceptCoverage reads rows/latest_date/last_fetch from the measured envelope and never estimates", () => {
  const ok = extractPerConceptCoverage(STATS_BY_CONCEPT[12], 12);
  assert.equal(ok.rows, 69);
  assert.equal(ok.latest_date, "2026-12-28");
  assert.equal(ok.last_fetch, "2026-12-28T10:40:14.065235");
  assert.equal(ok.has_data, true);
  assert.deepEqual(ok.envelope_keys, ["concepts", "stores"]);

  const empty = extractPerConceptCoverage(STATS_BY_CONCEPT[1], 1);
  assert.equal(empty.rows, 0);
  assert.equal(empty.latest_date, null);
  assert.equal(empty.last_fetch, null);
  assert.equal(empty.has_data, false);
  assert.equal(empty.status, "no_rows");

  const err = extractPerConceptCoverage({ error: "upstream boom" }, 12);
  assert.equal(err.rows, null);
  assert.equal(err.status, "error");
  assert.equal(err.has_data, false);
});

test("buildCoverageView returns the concept list BEFORE coverage counts and renders the answer in that order", () => {
  const view = buildCoverageView({
    rawConcepts: RAW_CONCEPTS,
    statsSummaryRaw: STATS_SUMMARY,
    statsDetailRaw: STATS_DETAIL,
    statsByConcept: STATS_BY_CONCEPT,
    directorySections: DIRECTORY_SECTIONS,
    capturedAt: "2026-12-29T01:30:00.000Z",
  });
  assert.equal(view.schema, COVERAGE_SCHEMA);
  assert.equal(view.status, "ok");
  assert.equal(view.concepts.length, 5);
  const keys = Object.keys(view);
  assert.ok(keys.indexOf("concepts") >= 0 && keys.indexOf("coverage") >= 0);
  assert.ok(keys.indexOf("concepts") < keys.indexOf("coverage"), `concept list must come before coverage: ${keys.join(",")}`);
  const answer = view.answer;
  assert.ok(answer.indexOf("已核验概念清单") >= 0 && answer.indexOf("覆盖计数") >= 0);
  assert.ok(answer.indexOf("已核验概念清单") < answer.indexOf("覆盖计数"), "answer must list concepts before coverage counts");
  assert.match(answer, /已核验概念清单（5 个/);
  assert.match(answer, /已排除未核验 1 条、已废弃 1 条/);
  assert.deepEqual(view.coverage.per_concept_shape.fields, [...PER_CONCEPT_COVERAGE_FIELDS]);
  const c12 = view.coverage.by_concept.find((c) => c.concept_id === 12);
  assert.equal(c12.rows, 69);
  assert.equal(c12.latest_date, "2026-12-28");
  assert.equal(c12.last_fetch, "2026-12-28T10:40:14.065235");
  const c1 = view.coverage.by_concept.find((c) => c.concept_id === 1);
  assert.equal(c1.rows, 0);
  assert.equal(c1.latest_date, null);
  assert.equal(c1.last_fetch, null);
  assert.equal(c1.has_data, false);
  // mismatch between summary (includes unverified) and verified-only per-concept totals is marked
  const ids = view.discrepancies.map((d) => d.id);
  assert.ok(ids.includes("list_concepts_includes_unverified"));
  assert.ok(ids.includes("data_stats_annotation_vs_actual"));
  assert.ok(ids.includes("data_stats_detail_only_unverified"));
  assert.ok(ids.includes("concepts_with_observations_includes_unverified"));
  assert.ok(ids.includes("total_stored_rows_includes_unverified"));
  assert.ok(ids.includes("per_entity_type_includes_unverified"));
  assert.equal(view.corroboration.computed.verified_with_rows, 4);
  assert.equal(view.corroboration.computed.verified_rows_sum, 800);
  const d = view.discrepancies.find((x) => x.id === "data_stats_detail_only_unverified");
  assert.deepEqual(d.detail_concept_ids, [10]);
  assert.equal(d.authoritative, "data_stats({concept_id}) 逐条实测（按概念分项的 rows / latest_date / last_fetch）");
});

test("corroborateCoverage flags catalog total mismatch and concept-coverage mismatch instead of smoothing over", () => {
  const conceptList = buildConceptList(RAW_CONCEPTS);
  const summary = extractStatsSummary({ ...STATS_SUMMARY, total_concepts: 99 });
  const byConcept = conceptList.concepts.slice(0, 3).map((c) => ({
    ...c,
    rows: 0,
    latest_date: null,
    last_fetch: null,
    has_data: false,
  }));
  const res = corroborateCoverage({
    conceptList,
    statsSummary: summary,
    statsDetail: extractStatsDetail(STATS_DETAIL),
    byConcept,
    directorySections: DIRECTORY_SECTIONS,
  });
  const ids = res.discrepancies.map((d) => d.id);
  assert.ok(ids.includes("concept_catalog_total_mismatch"));
  assert.ok(ids.includes("concept_coverage_mismatch"));
  const total = res.checks.find((c) => c.id === "concept_catalog_total");
  assert.equal(total.ok, false);
  assert.equal(total.list_concepts_returned, 7);
  assert.equal(total.data_stats_total_concepts, 99);
  const defs = res.checks.find((c) => c.id === "concept_definition_consistent");
  assert.equal(defs.ok, false);
  assert.deepEqual(defs.missing_in_coverage, [32, 12]);
});

test("entity directory uses ACTUAL list_entities rows as authoritative; total_count mismatch is flagged", () => {
  const section = buildDirectorySection({
    entityType: "stock",
    totalCount: 10,
    reportedCount: 5,
    rows: DIRECTORY_ROWS.slice(0, 1).concat([{ id: 13, entity_type: "stock", code: "600036", name_en: null, name_zh: "600036" }]),
  });
  assert.equal(section.total_count, 10);
  assert.equal(section.rows_count, 2);
  assert.equal(section.authoritative_count, 2);
  assert.equal(section.total_matches_rows, false);
  const view = buildCoverageView({
    rawConcepts: RAW_CONCEPTS,
    statsSummaryRaw: STATS_SUMMARY,
    statsDetailRaw: STATS_DETAIL,
    statsByConcept: STATS_BY_CONCEPT,
    directorySections: [section],
    capturedAt: "2026-12-29T01:30:00.000Z",
  });
  const d = view.discrepancies.find((x) => x.id === "entity_directory_count_mismatch");
  assert.ok(d, "total_count vs rows mismatch must be recorded as a discrepancy");
  assert.equal(d.total_count, 10);
  assert.equal(d.rows_count, 2);
  assert.equal(d.authoritative_count, 2);
  assert.equal(d.authoritative, "list_entities 实际返回的 rows 行数");
  assert.equal(view.entity_directory[0].rows_count, 2);
  assert.equal(view.entity_directory[0].total_count, 10);
  assert.equal(view.entity_directory[0].total_matches_rows, false);
  assert.match(view.answer, /stock：实际返回 2 行（total_count=10，与 total_count 对不上，以实际返回为准）/);
});

test("fetchDirectorySections pages list_entities and records actual rows plus total_count", async () => {
  const pages = {
    stock: [
      { entity_type: "stock", count: 2, total_count: 3, offset: 0, rows: DIRECTORY_ROWS.slice(0, 1).concat([{ id: 13, entity_type: "stock", code: "600036", name_zh: "600036" }]) },
      { entity_type: "stock", count: 1, total_count: 3, offset: 2, rows: [{ id: 14, entity_type: "stock", code: "601318", name_zh: "601318" }] },
    ],
  };
  const calls = [];
  const client = {
    async callTool(tool, args) {
      calls.push({ tool, args });
      assert.equal(tool, "list_entities");
      const page = pages[args.entity_type]?.[Math.floor(args.offset / args.limit)];
      return page ?? { entity_type: args.entity_type, count: 0, total_count: 0, offset: args.offset, rows: [] };
    },
  };
  const sections = await fetchDirectorySections(client, ["stock", "fund"], { pageSize: 2 });
  assert.equal(sections.length, 2);
  const stock = sections.find((s) => s.entity_type === "stock");
  assert.equal(stock.rows_count, 3);
  assert.equal(stock.total_count, 3);
  assert.equal(stock.total_matches_rows, true);
  assert.equal(stock.rows.length, 3);
  const fund = sections.find((s) => s.entity_type === "fund");
  assert.equal(fund.rows_count, 0);
  assert.equal(fund.total_count, 0);
  assert.ok(calls.every((c) => c.tool === "list_entities"));
});

function fakeCoverageClient({ failTool = null, concepts = RAW_CONCEPTS } = {}) {
  const calls = [];
  const client = {
    calls,
    async callTool(tool, args = {}) {
      calls.push({ tool, args });
      if (failTool === tool) throw new Error(`${tool} boom`);
      if (tool === "list_concepts") return concepts;
      if (tool === "data_stats") {
        if (args.detail === true) return STATS_DETAIL;
        if (args.concept_id != null) return STATS_BY_CONCEPT[args.concept_id] ?? { concepts: [], stores: [] };
        return STATS_SUMMARY;
      }
      if (tool === "list_entities") {
        const rows = DIRECTORY_ROWS.filter((r) => r.entity_type === args.entity_type);
        const page = (args.offset ?? 0) === 0 ? rows : [];
        return { entity_type: args.entity_type, count: page.length, total_count: rows.length, offset: args.offset ?? 0, rows: page };
      }
      throw new Error(`unexpected tool ${tool}`);
    },
  };
  return client;
}

test("probeMarketDataCoverage calls only read tools and includes data_stats({concept_id}) for every verified concept", async () => {
  const client = fakeCoverageClient();
  const probed = await probeMarketDataCoverage(client, { now: () => new Date("2026-12-29T01:30:00.000Z") });
  const toolsUsed = new Set(client.calls.map((c) => c.tool));
  assert.deepEqual([...toolsUsed].sort(), ["data_stats", "list_concepts", "list_entities"]);
  const statsCalls = client.calls.filter((c) => c.tool === "data_stats");
  assert.ok(statsCalls.some((c) => Object.keys(c.args).length === 0), "summary data_stats({}) must be called");
  assert.ok(statsCalls.some((c) => c.args.detail === true), "detail data_stats({detail:true}) must be called");
  for (const id of [17, 1, 2, 32, 12]) {
    assert.ok(statsCalls.some((c) => c.args.concept_id === id), `data_stats({concept_id:${id}}) must be called`);
  }
  assert.ok(!statsCalls.some((c) => c.args.concept_id === 26 || c.args.concept_id === 90), "unverified/deprecated concepts are not probed as verified coverage");
  const entityCalls = client.calls.filter((c) => c.tool === "list_entities").map((c) => c.args.entity_type);
  assert.deepEqual([...new Set(entityCalls)].sort(), ["fund", "index", "province", "stock"]);
  assert.equal(probed.view.captured_at, "2026-12-29T01:30:00.000Z");
  assert.equal(probed.view.concepts.length, 5);
  assert.equal(probed.view.coverage.by_concept.length, 5);
  assert.equal(probed.raw.list_concepts.length, 7);
  assert.equal(probed.view.concepts[0].verified, true);
});

test("probeMarketDataCoverage fails honestly when list_concepts or data_stats summary throws", async () => {
  await assert.rejects(
    () => probeMarketDataCoverage(fakeCoverageClient({ failTool: "list_concepts" })),
    (err) => /list_concepts failed/.test(err.message),
  );
  await assert.rejects(
    () => probeMarketDataCoverage(fakeCoverageClient({ failTool: "data_stats" })),
    (err) => /data_stats summary failed/.test(err.message),
  );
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

const TOOL_NAMES = [
  "data_stats",
  "flower_price_series",
  "flower_universe",
  "get_entity",
  "hotel_series",
  "hotel_universe",
  "list_concepts",
  "list_entities",
  "read",
  "read_series",
  "resolve_entity",
  "restaurant_series",
  "restaurant_universe",
  "semantic_search_entities",
];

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
        { "mcp-session-id": "fake-session-coverage" },
      );
    }
    if (body?.method === "tools/list") {
      return sendJson(res, 200, {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          tools: TOOL_NAMES.map((name) => ({
            name,
            description: `${name} tool`,
            inputSchema: { type: "object", properties: {} },
          })),
        },
      });
    }
    if (body?.method === "tools/call") {
      const name = body.params?.name;
      const args = body.params?.arguments ?? {};
      state.calls.push({ name, args });
      let payload;
      if (state.failTool === name) {
        return sendJson(res, 200, {
          jsonrpc: "2.0",
          id: body.id,
          result: { isError: true, content: [{ type: "text", text: `Error calling tool '${name}': upstream boom` }] },
        });
      }
      if (name === "list_concepts") payload = RAW_CONCEPTS;
      else if (name === "data_stats") {
        if (args.detail === true) payload = STATS_DETAIL;
        else if (args.concept_id != null) payload = STATS_BY_CONCEPT[args.concept_id] ?? { concepts: [], stores: [] };
        else payload = STATS_SUMMARY;
      } else if (name === "list_entities") {
        const rows = DIRECTORY_ROWS.filter((r) => r.entity_type === args.entity_type);
        payload = { entity_type: args.entity_type, count: rows.length, total_count: rows.length, offset: args.offset ?? 0, rows };
      } else {
        return sendJson(res, 200, { jsonrpc: "2.0", id: body.id, result: { isError: true, content: [{ type: "text", text: `unknown tool ${name}` }] } });
      }
      return sendJson(res, 200, {
        jsonrpc: "2.0",
        id: body.id,
        result: { structuredContent: { result: payload }, content: [{ type: "text", text: JSON.stringify({ result: payload }) }] },
      });
    }
    return sendJson(res, 400, { error: "bad request" });
  };
}

const getJson = async (url, headers = {}) => {
  const res = await fetch(url, { headers });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body, text };
};

test("public route /api/marketing/public/data-coverage returns concept list then coverage via injected client", async () => {
  assert.ok(MARKET_DATA_COVERAGE_PATH.startsWith("/api/marketing/public/"), "route must sit under the anonymous public marketing prefix");
  const client = fakeCoverageClient();
  const app = express();
  let tick = Date.parse("2026-12-29T01:30:00.000Z");
  registerMarketingDataCoverageRoutes(app, { client, now: () => (tick += 1000), cacheTtlMs: 60_000 });
  const routeServer = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${routeServer.address().port}`;
  try {
    const res = await getJson(`${base}${MARKET_DATA_COVERAGE_PATH}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store, max-age=0");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.body.available, true);
    assert.equal(res.body.schema, COVERAGE_SCHEMA);
    assert.equal(res.body.status, "ok");
    assert.equal(res.body.concepts.length, 5);
    assert.ok(!res.body.concepts.some((c) => c.concept_id === 26 || c.concept_id === 90));
    assert.equal(res.body.coverage.by_concept.length, 5);
    const keys = Object.keys(res.body);
    assert.ok(keys.indexOf("concepts") < keys.indexOf("coverage"));
    assert.deepEqual(res.body.entity_directory.map((s) => [s.entity_type, s.rows_count]), [
      ["fund", 1],
      ["index", 1],
      ["province", 1],
      ["stock", 1],
    ]);
    const callsAfterFirst = client.calls.length;
    // cached: a second call does not touch upstream again
    const again = await getJson(`${base}${MARKET_DATA_COVERAGE_PATH}`);
    assert.equal(again.status, 200);
    assert.equal(client.calls.length, callsAfterFirst);
    // refresh=1 bypasses the cache
    const refreshed = await getJson(`${base}${MARKET_DATA_COVERAGE_PATH}?refresh=1`);
    assert.equal(refreshed.status, 200);
    assert.ok(client.calls.length > callsAfterFirst);

    const textRes = await fetch(`${base}${MARKET_DATA_COVERAGE_PATH}?format=text`);
    assert.equal(textRes.status, 200);
    assert.match(textRes.headers.get("content-type"), /text\/plain/);
    const textBody = await textRes.text();
    assert.match(textBody, /已核验概念清单/);
    assert.ok(textBody.indexOf("已核验概念清单") < textBody.indexOf("覆盖计数"));
  } finally {
    await closeServer(routeServer);
  }
});

test("public route supports CORS preflight allowlist and rejects disallowed origin", async () => {
  const client = fakeCoverageClient();
  const app = express();
  registerMarketingDataCoverageRoutes(app, { client, cacheTtlMs: 60_000 });
  const routeServer = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${routeServer.address().port}`;
  try {
    const opt = await fetch(`${base}${MARKET_DATA_COVERAGE_PATH}`, {
      method: "OPTIONS",
      headers: { origin: "https://marketing.finddatatech.cloud" },
    });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers.get("access-control-allow-origin"), "https://marketing.finddatatech.cloud");
    const bad = await getJson(`${base}${MARKET_DATA_COVERAGE_PATH}`, { origin: "https://evil.example" });
    assert.equal(bad.status, 403);
    assert.equal(bad.body.error.code, "ORIGIN_NOT_ALLOWED");
  } finally {
    await closeServer(routeServer);
  }
});

test("public route returns honest 503 when upstream fails or is unauthorized", async () => {
  const failing = fakeCoverageClient({ failTool: "list_concepts" });
  const app = express();
  registerMarketingDataCoverageRoutes(app, { client: failing, cacheTtlMs: 60_000 });
  const s1 = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const res = await getJson(`http://127.0.0.1:${s1.address().port}${MARKET_DATA_COVERAGE_PATH}`);
    assert.equal(res.status, 503);
    assert.equal(res.body.available, false);
    assert.equal(res.body.status, "failed");
    assert.equal(res.body.error, "market-data-coverage unavailable");
  } finally {
    await closeServer(s1);
  }

  const state = { requests: [], calls: [], unauthorized: true };
  const mcp = await startHttpServer(makeMcpHandler(state));
  const app2 = express();
  registerMarketingDataCoverageRoutes(app2, {
    env: { MARKET_PUBLIC_MCP_URL: mcp.url, MARKET_PUBLIC_MCP_TOKEN: "bad" },
    timeoutMs: 5000,
  });
  const s2 = await new Promise((resolve) => {
    const s = app2.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const res = await getJson(`http://127.0.0.1:${s2.address().port}${MARKET_DATA_COVERAGE_PATH}`);
    assert.equal(res.status, 503);
    assert.equal(res.body.available, false);
    assert.equal(res.body.status, "failed");
  } finally {
    await closeServer(s2);
    await closeServer(mcp.server);
  }
});

test("public route works end-to-end over loopback HTTP with the real market-public MCP client", async () => {
  const state = { requests: [], calls: [] };
  const mcp = await startHttpServer(makeMcpHandler(state));
  const app = express();
  registerMarketingDataCoverageRoutes(app, {
    env: { MARKET_PUBLIC_MCP_URL: mcp.url, MARKET_PUBLIC_MCP_TOKEN: "route-token" },
    timeoutMs: 5000,
    now: () => Date.parse("2026-12-29T01:30:00.000Z"),
  });
  const routeServer = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const res = await getJson(`http://127.0.0.1:${routeServer.address().port}${MARKET_DATA_COVERAGE_PATH}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.available, true);
    assert.equal(res.body.status, "ok");
    assert.equal(res.body.captured_at, "2026-12-29T01:30:00.000Z");
    assert.equal(res.body.concepts.length, 5);
    assert.equal(res.body.coverage.by_concept.length, 5);
    const c32 = res.body.coverage.by_concept.find((c) => c.concept_id === 32);
    assert.equal(c32.rows, 31);
    assert.equal(c32.latest_date, "2024");
    assert.equal(c32.unit, "元");
    for (const req of state.requests) {
      assert.equal(req.headers.authorization, "Bearer route-token");
    }
    const usedTools = new Set(state.calls.map((c) => c.name));
    assert.deepEqual([...usedTools].sort(), ["data_stats", "list_concepts", "list_entities"]);
    assert.ok(state.calls.every((c) => c.name !== "fetch" && c.name !== "read" && c.name !== "read_series"));
  } finally {
    await closeServer(routeServer);
    await closeServer(mcp.server);
  }
});

test("anonymous exemption prefix covers the public data-coverage route", () => {
  const authSource = fs.readFileSync(path.join(import.meta.dirname, "..", "server", "auth.js"), "utf8");
  assert.match(authSource, /AUTH_EXEMPT_PREFIXES\s*=\s*\[/);
  assert.match(authSource, /"\/api\/marketing\/public\/"/);
  assert.ok(MARKET_DATA_COVERAGE_PATH.startsWith("/api/marketing/public/"));
});