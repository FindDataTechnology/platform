// market-public vertical directories & series (restaurant / flower / hotel)
// Covers: directory normalization to list_entities entity caliber, catalog
// drift (four vs three), membership-gated series (reject outsiders with
// read/read_series hint), dated receipt capture/analysis over real loopback
// HTTP, and the read-only /api/solution/marketing/verticals routes.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import {
  ACTUAL_VERTICAL_COUNT,
  CATALOG_VERTICAL_CLAIM,
  VERTICALS,
  analyzeVerticalReceipt,
  buildDirectoryFromReceipt,
  buildVerticalCatalog,
  captureVerticalReceipt,
  crossCheckDirectoryWithListEntities,
  normalizeVerticalDirectory,
  requestVerticalSeries,
  resolveDirectoryCompany,
} from "../lib/market-vertical-directories.js";
import {
  MARKET_VERTICALS_PATH,
  registerMarketVerticalDirectoryRoutes,
} from "../server/routes/market-vertical-directories.js";

const ALL_TOOLS = [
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

const TOOL_SCHEMAS = {
  restaurant_universe: { properties: { region: { type: ["string", "null"] }, segment: { type: ["string", "null"] } } },
  flower_universe: { properties: { tier: { type: ["string", "null"] }, region: { type: ["string", "null"] } } },
  hotel_universe: { properties: { region: { type: ["string", "null"] }, segment: { type: ["string", "null"] } } },
  restaurant_series: { properties: { code: { type: "string" }, source_used: { type: ["string", "null"] }, entity_id: { type: ["integer", "null"] } }, required: ["code"] },
  hotel_series: { properties: { code: { type: "string" }, source_used: { type: ["string", "null"] }, entity_id: { type: ["integer", "null"] }, start: { type: ["string", "null"] }, end: { type: ["string", "null"] }, limit: { type: "integer" } }, required: ["code"] },
  flower_price_series: { properties: { entity_id: { type: ["integer", "null"] }, item: { type: ["string", "null"] }, calibers: { type: ["array", "null"] }, limit: { type: "integer" } } },
  list_entities: { properties: { entity_type: { type: "string" }, limit: { type: "integer" }, offset: { type: "integer" } } },
  read: { properties: { entity_type: { type: "string" }, entity_id: { type: "integer" }, concept_id: { type: "integer" }, date: { type: "string" } } },
  read_series: { properties: { entity_type: { type: "string" }, entity_id: { type: "integer" }, concept_id: { type: "integer" }, start: { type: "string" }, end: { type: "string" } } },
};

const RESTAURANT_UNIVERSE = {
  count: 2,
  filters: { region: null, segment: null },
  regions: { HK: 1, US: 1 },
  segments: { "full-service": 1, "limited-service": 1 },
  entities: [
    {
      entity_id: 101,
      entity_type: "stock",
      code: "06862.HK",
      ticker: "06862.HK",
      name_zh: "海底捞",
      name_en: "Haidilao International Holding Ltd.",
      region: "HK",
      segment: "full-service",
      lanes: [{ lane: "hkex-disclosure", status: "data", events: 3 }],
      data_status: "has_data",
    },
    {
      entity_id: 102,
      entity_type: "stock",
      code: "MCD",
      ticker: "MCD",
      name_zh: "麦当劳",
      name_en: "McDonald's Corporation",
      region: "US",
      segment: "limited-service",
      lanes: [{ lane: "sec-edgar-facts", status: "partial", events: 4 }],
      data_status: "has_data",
    },
  ],
  as_of: "2026-12-28",
  notes: ["餐饮宇宙 35 家"],
};

const FLOWER_UNIVERSE = {
  counts: { companies: 1, commodities: 1, countries: 0 },
  companies: [
    {
      entity_id: 201,
      entity_type: "stock",
      code: "FLWS",
      ticker: "FLWS",
      name_zh: "1-800-FLOWERS",
      name_en: "1-800-FLOWERS.COM, Inc.",
      region: "US",
      segment: "horticultural-supplies",
      tier: "adjacency",
      flower_revenue_share: 0.12,
      lanes: [{ lane: "sec-edgar-facts", financials: { status: "data", points: 10 } }],
    },
  ],
  commodities: [
    {
      entity_id: 301,
      entity_type: "commodity",
      code: "dounan-red-rose-single",
      name_zh: "红玫瑰（单头）",
      name_en: null,
      item_raw: "红玫瑰（单头）",
      unit: "元/枝",
      lanes: [],
    },
  ],
  countries: [],
  regions: { US: 1 },
  unavailable: [],
  as_of: "2026-12-28",
  notes: ["花卉宇宙 7 家上市 + 23 品名 + 8 国别"],
};

const HOTEL_UNIVERSE = {
  source_used: "hotel-universe",
  count: 1,
  companies: [
    {
      code: "MAR",
      name_zh: "万豪国际",
      name_en: "Marriott International, Inc.",
      entity_type: "stock",
      region: "US",
      segment: "luxury-upscale",
      lanes: ["sec-edgar-facts"],
      verified: { ticker: true },
    },
  ],
  as_of: "2026-12-28",
  notes: ["酒店宇宙 33 家"],
};

const EMPTY_RESTAURANT_UNIVERSE = {
  count: 0,
  filters: { region: null, segment: null },
  regions: {},
  segments: {},
  entities: [],
  as_of: "2026-12-28",
  notes: ["宇宙口径真源 35 家"],
};
const EMPTY_FLOWER_UNIVERSE = {
  counts: { companies: 0, commodities: 0, countries: 0 },
  companies: [],
  commodities: [],
  countries: [],
  regions: {},
  unavailable: [{ status: "unavailable", reason: "该数据当前不可得：KIFA 全站 HTTP 468" }],
  as_of: "2026-12-28",
  notes: ["花卉宇宙 7 家上市"],
};
const EMPTY_HOTEL_UNIVERSE = {
  source_used: "hotel-universe",
  count: 0,
  companies: [],
  as_of: "2026-12-28",
  notes: ["酒店宇宙 33 家"],
  unavailable: [{ status: "unavailable", reason: "宇宙为空", detail: "region=None segment=None 命中 0 家" }],
};

const LIST_ENTITIES_STOCK = {
  entity_type: "stock",
  count: 3,
  total_count: 3,
  offset: 0,
  rows: [
    { id: 101, entity_type: "stock", code: "06862.HK", name_zh: "海底捞", name_en: "Haidilao International Holding Ltd.", anchors: [] },
    { id: 201, entity_type: "stock", code: "FLWS", name_zh: "1-800-FLOWERS", name_en: "1-800-FLOWERS.COM, Inc.", anchors: [] },
    { id: 401, entity_type: "stock", code: "MAR", name_zh: "万豪国际", name_en: "Marriott International, Inc.", anchors: [] },
  ],
};

const RESTAURANT_SERIES_OK = {
  code: "retail.cn.catering.monthly",
  concept: { name_zh: "餐饮收入", name_en: "Catering revenue", unit: "亿元", frequency: "monthly" },
  sources: ["nbs"],
  count: 2,
  start: "2026-10-01",
  end: "2026-11-01",
  points: [
    { date: "2026-10-01", value: 100, unit: "亿元", source_used: "nbs", as_of: "2026-10-01" },
    { date: "2026-11-01", value: 101, unit: "亿元", source_used: "nbs", as_of: "2026-11-01" },
  ],
  as_of: "2026-11-01",
};

const HOTEL_SERIES_OK = {
  code: "hotel.cn.star_rated.occupancy.all.quarterly",
  concept: { name_zh: "星级饭店出租率", unit: "%", frequency: "quarterly" },
  sources: ["mct-star-hotel"],
  count: 2,
  total_count: 2,
  start: "2026Q1",
  end: "2026Q2",
  points: [
    { date: "2026Q1", value: 55.1, unit: "%", granularity: "quarter", source_used: "mct-star-hotel" },
    { date: "2026Q2", value: 56.2, unit: "%", granularity: "quarter", source_used: "mct-star-hotel" },
  ],
  caveats: ["星级旅游饭店口径"],
  as_of: "2026Q2",
};

const FLOWER_SERIES_OK = {
  item: { entity_id: 301, code: "dounan-red-rose-single", name_zh: "红玫瑰（单头）", item_raw: "红玫瑰（单头）", unit: "元/枝" },
  unit: "元/枝",
  calibers: {
    avg: [{ date: "2026-12-20", value: 1.2, unit: "元/枝", source_used: "dounan", as_of: "2026-12-20" }],
    high: [{ date: "2026-12-20", value: 1.5, unit: "元/枝", source_used: "dounan", as_of: "2026-12-20" }],
    low: [{ date: "2026-12-20", value: 0.9, unit: "元/枝", source_used: "dounan", as_of: "2026-12-20" }],
  },
  span: { start: "2026-12-20", end: "2026-12-20", distinct_dates: 1 },
  missing_dates: [],
  as_of: "2026-12-20",
  notes: ["三价为上游发布值"],
};

const SERIES_UNAVAILABLE = (code) => ({
  code,
  count: 0,
  points: [],
  unavailable: [{ status: "unavailable", reason: "该序列未注册或不可得", detail: `概念 ${code} 不存在` }],
  as_of: "2026-12-28",
});

const UNKNOWN_FLOWER_ITEM = {
  error: "unknown_item",
  detail: "未在花卉宇宙的斗南品名中找到 'nope'",
  hint: "先调 flower_universe 取商品清单（23 个品名）",
};

function toolText(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
  };
}

async function startFakeMcp({ emptyUniverses = false, forceStatus = null } = {}) {
  const state = { calls: [], authorized: [] };
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    state.authorized.push(req.headers.authorization ?? null);
    if (forceStatus) {
      res.writeHead(forceStatus, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }
    const msg = JSON.parse(body || "{}");
    state.calls.push({ method: msg.method, name: msg.params?.name ?? null, args: msg.params?.arguments ?? null });
    if (msg.method === "notifications/initialized" || msg.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    let result;
    if (msg.method === "initialize") {
      result = { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake-market-public", version: "1" } };
    } else if (msg.method === "tools/list") {
      result = {
        tools: ALL_TOOLS.map((name) => ({
          name,
          description: `${name} fake tool`,
          inputSchema: { type: "object", properties: TOOL_SCHEMAS[name]?.properties ?? {} },
        })),
      };
    } else if (msg.method === "tools/call") {
      const { name, arguments: args = {} } = msg.params ?? {};
      let payload;
      if (name === "restaurant_universe") {
        payload = emptyUniverses
          ? EMPTY_RESTAURANT_UNIVERSE
          : {
              ...RESTAURANT_UNIVERSE,
              entities: RESTAURANT_UNIVERSE.entities.filter((e) => {
                if (args.region && e.region !== args.region) return false;
                if (args.segment && e.segment !== args.segment) return false;
                return true;
              }),
            };
        payload = { ...payload, count: payload.entities.length };
      } else if (name === "flower_universe") {
        payload = emptyUniverses ? EMPTY_FLOWER_UNIVERSE : FLOWER_UNIVERSE;
      } else if (name === "hotel_universe") {
        payload = emptyUniverses ? EMPTY_HOTEL_UNIVERSE : HOTEL_UNIVERSE;
      } else if (name === "restaurant_series") {
        payload = ["retail.cn.catering.monthly", "price.cpi.us.food_away_from_home"].includes(args.code)
          ? { ...RESTAURANT_SERIES_OK, code: args.code }
          : SERIES_UNAVAILABLE(args.code ?? "");
      } else if (name === "hotel_series") {
        payload = args.code === "hotel.cn.star_rated.occupancy.all.quarterly" ? HOTEL_SERIES_OK : SERIES_UNAVAILABLE(args.code ?? "");
      } else if (name === "flower_price_series") {
        payload = args.item === "dounan-red-rose-single" ? FLOWER_SERIES_OK : UNKNOWN_FLOWER_ITEM;
      } else if (name === "list_entities") {
        payload = LIST_ENTITIES_STOCK;
      } else {
        payload = {};
      }
      result = toolText(payload);
    } else {
      result = {};
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function makeStubClient({ empty = false } = {}) {
  const calls = [];
  return {
    calls,
    async callTool(name, args = {}) {
      calls.push({ name, args });
      if (name === "restaurant_universe") return empty ? EMPTY_RESTAURANT_UNIVERSE : RESTAURANT_UNIVERSE;
      if (name === "flower_universe") return empty ? EMPTY_FLOWER_UNIVERSE : FLOWER_UNIVERSE;
      if (name === "hotel_universe") return empty ? EMPTY_HOTEL_UNIVERSE : HOTEL_UNIVERSE;
      if (name === "restaurant_series") {
        if (["retail.cn.catering.monthly", "price.cpi.us.food_away_from_home"].includes(args.code)) {
          return { ...RESTAURANT_SERIES_OK, code: args.code };
        }
        return SERIES_UNAVAILABLE(args.code ?? "");
      }
      if (name === "hotel_series") {
        if (args.code === "hotel.cn.star_rated.occupancy.all.quarterly") return HOTEL_SERIES_OK;
        return SERIES_UNAVAILABLE(args.code ?? "");
      }
      if (name === "flower_price_series") {
        if (args.item === "dounan-red-rose-single") return FLOWER_SERIES_OK;
        return UNKNOWN_FLOWER_ITEM;
      }
      throw new Error(`unexpected tool ${name}`);
    },
  };
}

describe("vertical catalog: three verticals, catalog drift explicit", () => {
  test("counts three verticals (restaurant/flower/hotel) and records the four-vertical catalog drift", () => {
    const catalog = buildVerticalCatalog();
    assert.equal(catalog.count, ACTUAL_VERTICAL_COUNT);
    assert.equal(catalog.count, 3);
    assert.deepEqual(
      catalog.verticals.map((v) => v.id),
      ["restaurant", "flower", "hotel"],
    );
    assert.deepEqual(
      catalog.verticals.map((v) => [v.universe_tool, v.series_tool]),
      [
        ["restaurant_universe", "restaurant_series"],
        ["flower_universe", "flower_price_series"],
        ["hotel_universe", "hotel_series"],
      ],
    );
    assert.equal(catalog.catalog_drift.claimed_verticals, CATALOG_VERTICAL_CLAIM);
    assert.equal(catalog.catalog_drift.actual_verticals, 3);
    assert.match(catalog.catalog_drift.note, /四个垂类/);
    assert.match(catalog.catalog_drift.note, /三个垂类/);
  });
});

describe("normalizeVerticalDirectory: list_entities entity caliber", () => {
  test("restaurant directory rows carry code + zh/en names + entity_type=stock (same as list_entities)", () => {
    const dir = normalizeVerticalDirectory("restaurant", RESTAURANT_UNIVERSE);
    assert.equal(dir.status, "ok");
    assert.equal(dir.queried_entity_type, "stock");
    assert.equal(dir.count, 2);
    assert.deepEqual(
      dir.companies.map((c) => [c.entity_type, c.code, c.name_zh, c.name_en, c.id]),
      [
        ["stock", "06862.HK", "海底捞", "Haidilao International Holding Ltd.", 101],
        ["stock", "MCD", "麦当劳", "McDonald's Corporation", 102],
      ],
    );
    assert.deepEqual(dir.missing_required_fields, []);
    assert.equal(dir.companies[0].region, "HK");
    assert.equal(dir.companies[0].anchors.length, 0);
    assert.match(dir.answer, /餐饮公司名录（2 家上市公司/);
    assert.match(dir.answer, /06862\.HK/);
    const cross = crossCheckDirectoryWithListEntities(dir, LIST_ENTITIES_STOCK.rows);
    // MCD is not in the synthetic list_entities stock rows -> flagged, not hidden
    assert.equal(cross.ok, false);
    assert.deepEqual(cross.missing_codes, ["MCD"]);
    assert.deepEqual(cross.matched_codes, ["06862.HK"]);
  });

  test("flower universe: only companies become listed-company rows; commodities/countries stay separate", () => {
    const dir = normalizeVerticalDirectory("flower", FLOWER_UNIVERSE);
    assert.equal(dir.status, "ok");
    assert.deepEqual(
      dir.companies.map((c) => [c.entity_type, c.code, c.name_zh, c.name_en]),
      [["stock", "FLWS", "1-800-FLOWERS", "1-800-FLOWERS.COM, Inc."]],
    );
    assert.ok(!dir.companies.some((c) => c.code === "dounan-red-rose-single"), "commodity must not enter company rows");
    assert.deepEqual(dir.non_company, {
      commodities: 1,
      countries: 0,
      counts: { companies: 1, commodities: 1, countries: 0 },
    });
    const cross = crossCheckDirectoryWithListEntities(dir, LIST_ENTITIES_STOCK.rows);
    assert.equal(cross.ok, true);
    assert.deepEqual(cross.matched_codes, ["FLWS"]);
  });

  test("hotel directory: row without entity_id still carries code/names/entity_type=stock", () => {
    const dir = normalizeVerticalDirectory("hotel", HOTEL_UNIVERSE);
    assert.equal(dir.status, "ok");
    assert.deepEqual(
      dir.companies.map((c) => [c.entity_type, c.code, c.name_zh, c.name_en, c.id]),
      [["stock", "MAR", "万豪国际", "Marriott International, Inc.", null]],
    );
    assert.equal(crossCheckDirectoryWithListEntities(dir, LIST_ENTITIES_STOCK.rows).ok, true);
  });

  test("empty live universe stays explicit empty: no fabricated rows, no substitute stocks", () => {
    for (const [vertical, raw] of [
      ["restaurant", EMPTY_RESTAURANT_UNIVERSE],
      ["flower", EMPTY_FLOWER_UNIVERSE],
      ["hotel", EMPTY_HOTEL_UNIVERSE],
    ]) {
      const dir = normalizeVerticalDirectory(vertical, raw);
      assert.equal(dir.status, "empty");
      assert.equal(dir.available, true);
      assert.deepEqual(dir.companies, []);
      assert.equal(dir.count, 0);
      assert.match(dir.answer, /为空（0 家）/);
      assert.match(dir.answer, /不编造公司行/);
    }
    const hotel = normalizeVerticalDirectory("hotel", EMPTY_HOTEL_UNIVERSE);
    assert.equal(hotel.unavailable[0].reason, "宇宙为空");
    assert.equal(crossCheckDirectoryWithListEntities(hotel, LIST_ENTITIES_STOCK.rows).ok, true);
  });

  test("unknown vertical is rejected by name, not silently treated as empty", () => {
    const dir = normalizeVerticalDirectory("agriculture", {});
    assert.equal(dir.status, "invalid_vertical");
    assert.equal(dir.available, false);
    assert.match(dir.answer, /restaurant \/ flower \/ hotel/);
  });

  test("missing names/code are preserved as null and surfaced in missing_required_fields (never invented)", () => {
    const dir = normalizeVerticalDirectory("hotel", {
      count: 1,
      companies: [{ entity_type: "stock", code: "XYZ", name_zh: null, name_en: "XYZ Hotels" }],
    });
    assert.equal(dir.companies[0].name_zh, null);
    assert.deepEqual(dir.missing_required_fields, [{ code: "XYZ", missing: ["name_zh"] }]);
  });
});

describe("resolveDirectoryCompany: membership lookup", () => {
  const dir = normalizeVerticalDirectory("restaurant", RESTAURANT_UNIVERSE);

  test("matches by code, ticker, bare ticker, entity id and name", () => {
    assert.equal(resolveDirectoryCompany(dir, "06862.HK").company.code, "06862.HK");
    assert.equal(resolveDirectoryCompany(dir, "06862").company.code, "06862.HK");
    assert.equal(resolveDirectoryCompany(dir, "mcd").company.code, "MCD");
    assert.equal(resolveDirectoryCompany(dir, 101).company.code, "06862.HK");
    assert.equal(resolveDirectoryCompany(dir, "海底捞").company.code, "06862.HK");
    assert.equal(resolveDirectoryCompany(dir, "mcdonald's").company.code, "MCD");
  });

  test("reports not_found for entities outside the directory", () => {
    const res = resolveDirectoryCompany(dir, "600519");
    assert.equal(res.status, "not_found");
    assert.equal(res.company, null);
    assert.deepEqual(res.candidates, []);
  });
});

describe("requestVerticalSeries: membership gate + explicit rejection", () => {
  test("company inside the directory returns its vertical series; series tool called with measured schema", async () => {
    const client = makeStubClient();
    const res = await requestVerticalSeries({
      client,
      vertical: "restaurant",
      entity: "06862.HK",
      series: "retail.cn.catering.monthly",
    });
    assert.equal(res.status, "ok");
    assert.equal(res.in_directory, true);
    assert.equal(res.company.code, "06862.HK");
    assert.equal(res.company.name_zh, "海底捞");
    assert.equal(res.points.length, 2);
    assert.equal(res.points[0].date, "2026-10-01");
    assert.equal(res.points[0].value, 100);
    assert.deepEqual(
      client.calls.map((c) => [c.name, c.args]),
      [
        ["restaurant_universe", {}],
        ["restaurant_series", { code: "retail.cn.catering.monthly" }],
      ],
    );
    assert.match(res.answer, /餐饮垂类序列/);
    assert.match(res.answer, /06862\.HK/);
  });

  test("entity OUTSIDE the directory is explicitly rejected with read/read_series hint, never empty series", async () => {
    const client = makeStubClient();
    const res = await requestVerticalSeries({
      client,
      vertical: "restaurant",
      entity: "600519",
      series: "retail.cn.catering.monthly",
    });
    assert.equal(res.status, "rejected");
    assert.equal(res.error, "entity_not_in_vertical_directory");
    assert.equal(res.in_directory, false);
    assert.equal(res.entity, null);
    assert.equal(res.series, null);
    assert.deepEqual(res.points, []);
    assert.deepEqual(res.use_instead, ["read", "read_series"]);
    assert.match(res.hint, /read \/ read_series/);
    assert.match(res.answer, /已拒绝/);
    assert.match(res.answer, /read \/ read_series/);
    assert.ok(!client.calls.some((c) => c.name === "restaurant_series"), "series tool must not be called for outsiders");
  });

  test("empty directory (live public face) is explicit unavailable — not a false membership rejection", async () => {
    const client = makeStubClient({ empty: true });
    const res = await requestVerticalSeries({
      client,
      vertical: "hotel",
      entity: "MAR",
      series: "hotel.cn.star_rated.occupancy.all.quarterly",
    });
    assert.equal(res.status, "unavailable");
    assert.equal(res.error, "vertical_directory_empty");
    assert.equal(res.in_directory, null);
    assert.deepEqual(res.points, []);
    assert.match(res.reason, /垂类名录为空/);
    assert.match(res.hint, /不要把它当成/);
    assert.ok(!client.calls.some((c) => c.name === "hotel_series"));
  });

  test("in-directory company with an unregistered series returns explicit unavailable with upstream reason", async () => {
    const client = makeStubClient();
    const res = await requestVerticalSeries({
      client,
      vertical: "restaurant",
      entity: "MCD",
      series: "vertical.does.not.exist",
    });
    assert.equal(res.status, "unavailable");
    assert.equal(res.in_directory, true);
    assert.equal(res.points.length, 0);
    assert.equal(res.reason, "该序列未注册或不可得");
    assert.match(res.answer, /不可用/);
    assert.match(res.answer, /不返回空序列/);
  });

  test("hotel series passes allowed window/limit and returns points", async () => {
    const client = makeStubClient();
    const res = await requestVerticalSeries({
      client,
      vertical: "hotel",
      entity: "MAR",
      series: "hotel.cn.star_rated.occupancy.all.quarterly",
      start: "2026-01-01",
      end: "2026-12-31",
      limit: 5,
    });
    assert.equal(res.status, "ok");
    assert.equal(res.points.length, 2);
    const call = client.calls.find((c) => c.name === "hotel_series");
    assert.deepEqual(call.args, {
      code: "hotel.cn.star_rated.occupancy.all.quarterly",
      start: "2026-01-01",
      end: "2026-12-31",
      limit: 5,
    });
  });

  test("flower: company inside directory + Dounan item returns flattened caliber points", async () => {
    const client = makeStubClient();
    const res = await requestVerticalSeries({
      client,
      vertical: "flower",
      entity: "FLWS",
      item: "dounan-red-rose-single",
    });
    assert.equal(res.status, "ok");
    assert.equal(res.company.code, "FLWS");
    assert.equal(res.points.length, 3);
    assert.deepEqual(res.points.map((p) => p.caliber).sort(), ["avg", "high", "low"]);
    assert.equal(res.series.calibers.avg.length, 1);
    const call = client.calls.find((c) => c.name === "flower_price_series");
    assert.deepEqual(call.args, { item: "dounan-red-rose-single" });
    // flower outsider rejected too
    const rejected = await requestVerticalSeries({
      client,
      vertical: "flower",
      entity: "600519",
      item: "dounan-red-rose-single",
    });
    assert.equal(rejected.status, "rejected");
  });

  test("missing series code/item for an in-directory company is invalid_request, not empty data", async () => {
    const client = makeStubClient();
    const res = await requestVerticalSeries({ client, vertical: "restaurant", entity: "06862.HK" });
    assert.equal(res.status, "invalid_request");
    assert.equal(res.error, "missing_series_code");
    const flower = await requestVerticalSeries({ client, vertical: "flower", entity: "FLWS" });
    assert.equal(flower.status, "invalid_request");
    assert.equal(flower.error, "missing_series_item");
  });

  test("flower unknown item preserves upstream rejection + hint", async () => {
    const client = makeStubClient();
    const res = await requestVerticalSeries({
      client,
      vertical: "flower",
      entity: "FLWS",
      item: "nope",
    });
    assert.equal(res.status, "upstream_rejected");
    assert.equal(res.error, "unknown_item");
    assert.equal(res.hint, "先调 flower_universe 取商品清单（23 个品名）");
  });
});

describe("receipt capture + analysis over loopback HTTP", () => {
  test("captures universal schemas/results and normalizes directories + series probes", async () => {
    const mcp = await startFakeMcp();
    try {
      const { createMarketPublicClient } = await import("../lib/market-concept-read.js");
      const client = createMarketPublicClient({ url: mcp.url, token: "test-token" });
      const receipt = await captureVerticalReceipt({ client, now: Date.UTC(2026, 11, 27, 20, 0, 0) });
      assert.equal(receipt.schema, "market.vertical-directories-receipt/v1");
      assert.equal(receipt.captured_at, "2026-12-27T20:00:00.000Z");
      for (const tool of [
        "restaurant_universe",
        "flower_universe",
        "hotel_universe",
        "restaurant_series",
        "hotel_series",
        "flower_price_series",
      ]) {
        assert.ok(receipt.tool_names.includes(tool), `missing tool ${tool}`);
        assert.ok(receipt.tools[tool].input_schema, `missing schema ${tool}`);
      }
      const analysis = analyzeVerticalReceipt(receipt);
      assert.equal(analysis.tools.registered, true);
      assert.deepEqual(Object.keys(analysis.verticals), ["restaurant", "flower", "hotel"]);
      assert.equal(analysis.verticals.restaurant.status, "ok");
      assert.equal(analysis.verticals.restaurant.count, 2);
      assert.equal(analysis.verticals.flower.count, 1);
      assert.equal(analysis.verticals.hotel.count, 1);
      assert.equal(analysis.verticals.restaurant.cross_check.ok, false, "MCD missing from fixture list_entities is surfaced");
      assert.equal(analysis.verticals.flower.cross_check.ok, true);
      assert.equal(analysis.verticals.hotel.cross_check.ok, true);
      assert.equal(analysis.list_entities.rows_count, 3);
      const ids = analysis.discrepancies.map((d) => d.id);
      assert.ok(ids.includes("catalog_vertical_count_drift"));
      assert.ok(ids.includes("vertical_series_not_company_scoped"));
      assert.ok(ids.includes("flower_universe_three_groups"));
      assert.ok(!ids.includes("public_face_vertical_universe_empty"));
      assert.ok(!ids.includes("vertical_series_live_unavailable"));
      const probeStatuses = Object.fromEntries(analysis.series_probes.map((p) => [p.label, p.status]));
      assert.equal(probeStatuses.restaurant_nbs_catering, "ok");
      assert.equal(probeStatuses.hotel_star_rated_occupancy, "ok");
      assert.equal(probeStatuses.flower_dounan_red_rose, "ok");
      assert.equal(probeStatuses.restaurant_unknown, "unavailable");
      assert.equal(probeStatuses.flower_unknown, "upstream_rejected");
    } finally {
      await mcp.close();
    }
  });

  test("empty universes are recorded as an explicit public-face gap, not hidden or backfilled", async () => {
    const mcp = await startFakeMcp({ emptyUniverses: true });
    try {
      const { createMarketPublicClient } = await import("../lib/market-concept-read.js");
      const client = createMarketPublicClient({ url: mcp.url, token: "test-token" });
      const receipt = await captureVerticalReceipt({ client });
      const analysis = analyzeVerticalReceipt(receipt);
      for (const v of VERTICALS) {
        assert.equal(analysis.verticals[v].status, "empty");
        assert.equal(analysis.verticals[v].count, 0);
      }
      const gap = analysis.discrepancies.find((d) => d.id === "public_face_vertical_universe_empty");
      assert.ok(gap, "empty universes must be recorded as a gap");
      assert.match(gap.actual, /restaurant 0\/35/);
      assert.match(gap.actual, /hotel 0\/33/);
      assert.equal(buildDirectoryFromReceipt(receipt, "hotel").unavailable[0].reason, "宇宙为空");
    } finally {
      await mcp.close();
    }
  });
});

describe("anonymous routes /api/solution/marketing/verticals", () => {
  test("catalog, directory (JSON/text/cache/refresh/filters), series ok & rejected, honest 503", async () => {
    const mcp = await startFakeMcp();
    const app = express();
    registerMarketVerticalDirectoryRoutes(app, {
      env: { MARKET_PUBLIC_MCP_URL: mcp.url, MARKET_PUBLIC_MCP_TOKEN: "route-token" },
      fetchImpl: fetch,
      now: () => Date.UTC(2026, 11, 27, 20, 0, 0),
      cacheTtlMs: 60000,
    });
    const server = await listen(app);
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const cat = await fetch(`${base}${MARKET_VERTICALS_PATH}`);
      assert.equal(cat.status, 200);
      assert.equal(cat.headers.get("access-control-allow-origin"), "*");
      const catBody = await cat.json();
      assert.equal(catBody.count, 3);
      assert.equal(catBody.catalog_drift.actual_verticals, 3);

      const dir = await fetch(`${base}/api/solution/marketing/verticals/restaurant/directory`);
      assert.equal(dir.status, 200);
      assert.equal(dir.headers.get("cache-control"), "no-store, max-age=0");
      const dirBody = await dir.json();
      assert.equal(dirBody.status, "ok");
      assert.equal(dirBody.count, 2);
      assert.deepEqual(dirBody.companies.map((c) => c.code), ["06862.HK", "MCD"]);
      assert.ok(dirBody.companies.every((c) => c.entity_type === "stock" && c.name_zh && c.name_en));
      const callsAfterFirst = mcp.state.calls.length;

      const cached = await fetch(`${base}/api/solution/marketing/verticals/restaurant/directory`);
      assert.equal(cached.status, 200);
      assert.equal(mcp.state.calls.length, callsAfterFirst);

      const filtered = await fetch(`${base}/api/solution/marketing/verticals/restaurant/directory?region=US`);
      assert.equal(filtered.status, 200);
      const filteredBody = await filtered.json();
      assert.deepEqual(filteredBody.companies.map((c) => c.code), ["MCD"]);
      const lastCall = mcp.state.calls.filter((c) => c.name === "restaurant_universe").pop();
      assert.deepEqual(lastCall.args, { region: "US" });

      const txt = await fetch(`${base}/api/solution/marketing/verticals/restaurant/directory?format=text`);
      assert.equal(txt.status, 200);
      assert.match(txt.headers.get("content-type") || "", /text\/plain/);
      assert.match(await txt.text(), /餐饮公司名录/);

      const refreshed = await fetch(`${base}/api/solution/marketing/verticals/restaurant/directory?refresh=1`);
      assert.equal(refreshed.status, 200);

      const badVert = await fetch(`${base}/api/solution/marketing/verticals/agriculture/directory`);
      assert.equal(badVert.status, 400);
      assert.equal((await badVert.json()).status, "invalid_vertical");

      const okSeries = await fetch(
        `${base}/api/solution/marketing/verticals/restaurant/series?entity=06862.HK&code=retail.cn.catering.monthly`,
      );
      assert.equal(okSeries.status, 200);
      const okBody = await okSeries.json();
      assert.equal(okBody.status, "ok");
      assert.equal(okBody.points.length, 2);
      assert.equal(okBody.company.code, "06862.HK");

      const rejected = await fetch(
        `${base}/api/solution/marketing/verticals/restaurant/series?entity=600519&code=retail.cn.catering.monthly`,
      );
      assert.equal(rejected.status, 422);
      const rejBody = await rejected.json();
      assert.equal(rejBody.status, "rejected");
      assert.match(rejBody.hint, /read \/ read_series/);
      assert.equal(rejBody.series, null);
      assert.ok(!mcp.state.calls.some((c) => c.name === "restaurant_series" && c.args?.code === "rejected"));

      const missingEntity = await fetch(`${base}/api/solution/marketing/verticals/hotel/series?code=x`);
      assert.equal(missingEntity.status, 400);
      assert.equal((await missingEntity.json()).error, "missing_entity");

      const missingSeries = await fetch(`${base}/api/solution/marketing/verticals/hotel/series?entity=MAR`);
      assert.equal(missingSeries.status, 400);
      assert.equal((await missingSeries.json()).error, "missing_series_code");

      const hotelOk = await fetch(
        `${base}/api/solution/marketing/verticals/hotel/series?entity=MAR&code=hotel.cn.star_rated.occupancy.all.quarterly&limit=3`,
      );
      assert.equal(hotelOk.status, 200);
      assert.equal((await hotelOk.json()).points.length, 2);

      const flowerOk = await fetch(
        `${base}/api/solution/marketing/verticals/flower/series?entity=FLWS&item=dounan-red-rose-single`,
      );
      assert.equal(flowerOk.status, 200);
      const flowerBody = await flowerOk.json();
      assert.equal(flowerBody.status, "ok");
      assert.equal(flowerBody.points.length, 3);
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("upstream unauthorized returns honest 503, not empty directory or fake rejection", async () => {
    const mcp = await startFakeMcp({ forceStatus: 401 });
    const app = express();
    registerMarketVerticalDirectoryRoutes(app, {
      env: { MARKET_PUBLIC_MCP_URL: mcp.url, MARKET_PUBLIC_MCP_TOKEN: "bad" },
      fetchImpl: fetch,
      now: () => Date.UTC(2026, 11, 27, 20, 0, 0),
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const r = await fetch(`${base}/api/solution/marketing/verticals/restaurant/directory`);
      assert.equal(r.status, 503);
      const body = await r.json();
      assert.equal(body.available, false);
      assert.equal(body.error, "market-vertical-directory unavailable");
      assert.equal(body.code, "MCP_UNAUTHORIZED");

      const s = await fetch(
        `${base}/api/solution/marketing/verticals/restaurant/series?entity=06862.HK&code=retail.cn.catering.monthly`,
      );
      assert.equal(s.status, 503);
      const sBody = await s.json();
      assert.equal(sBody.available, false);
      assert.equal(sBody.code, "MCP_UNAUTHORIZED");
    } finally {
      server.close();
      await mcp.close();
    }
  });
});

describe("dated live receipt (2026-12-29 probe)", () => {
  test("records three universe tools + three series tools, empty universes and drift honestly", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const rel = "receipts/2026-12-29-market-vertical-directories.json";
    let receiptPath = path.join(root, "openspec/changes/marketing-vertical-directories", rel);
    if (!fs.existsSync(receiptPath)) {
      const archiveDir = path.join(root, "openspec", "changes", "archive");
      const dir = fs.existsSync(archiveDir)
        ? fs.readdirSync(archiveDir).find((n) => n.endsWith("-marketing-vertical-directories"))
        : null;
      if (dir) receiptPath = path.join(archiveDir, dir, rel);
    }
    if (!fs.existsSync(receiptPath)) {
      // Public snapshot prunes openspec/changes/ receipts; the pure analysis
      // above still covers the behavior.
      return;
    }
    const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
    assert.equal(receipt.schema, "market.vertical-directories-receipt/v1");
    const localDate = new Date(Date.parse(receipt.captured_at) + 8 * 3600 * 1000).toISOString().slice(0, 10);
    assert.equal(localDate, "2026-12-29", `receipt captured_at is not local 2026-12-29: ${receipt.captured_at}`);
    for (const tool of [
      "restaurant_universe",
      "flower_universe",
      "hotel_universe",
      "restaurant_series",
      "hotel_series",
      "flower_price_series",
    ]) {
      assert.ok(receipt.tool_names.includes(tool), `receipt missing ${tool}`);
      assert.ok(receipt.tools[tool].input_schema, `receipt missing schema for ${tool}`);
    }
    const analysis = analyzeVerticalReceipt(receipt);
    assert.equal(analysis.tools.registered, true);
    assert.deepEqual(Object.keys(analysis.verticals), ["restaurant", "flower", "hotel"]);
    for (const v of VERTICALS) {
      assert.equal(analysis.verticals[v].count, 0);
      assert.equal(analysis.verticals[v].status, "empty");
      assert.deepEqual(analysis.verticals[v].companies, []);
    }
    const ids = analysis.discrepancies.map((d) => d.id);
    assert.ok(ids.includes("catalog_vertical_count_drift"));
    assert.ok(ids.includes("public_face_vertical_universe_empty"));
    assert.ok(ids.includes("vertical_series_live_unavailable"));
    assert.ok(ids.includes("vertical_series_not_company_scoped"));
    // schemas prove series are concept/item-scoped, not company-ticker-scoped
    assert.ok(analysis.tools.schema_keys.restaurant_series.includes("code"));
    assert.ok(analysis.tools.schema_keys.hotel_series.includes("code"));
    assert.ok(analysis.tools.schema_keys.flower_price_series.includes("item"));
    assert.ok(!analysis.tools.schema_keys.restaurant_series.includes("ticker"));
  });
});