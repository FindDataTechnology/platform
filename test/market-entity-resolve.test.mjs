// market-public name → entity resolution ("把访客说的名字解析成实体")
// Covers: pure directory name matching (resolved / ambiguous / not_found),
// semantic_search_entities candidate reasons + honest empty results, the
// 2026-12-29 dated receipt analysis, MCP streamable-HTTP client over real
// loopback HTTP, and the anonymous resolve/search routes.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { AUTH_EXEMPT_PREFIXES } from "../server/auth.js";
import { createMarketPublicClient } from "../lib/market-concept-read.js";
import {
  ENTITY_RESOLVE_TOOLS,
  RECEIPT_SCHEMA,
  SEARCH_SCHEMA,
  RESOLVE_SCHEMA,
  analyzeEntityResolveReceipt,
  buildEntityDirectoryFromReceipt,
  fetchEntityDirectory,
  resolveEntityName,
  resolveMarketEntity,
  semanticSearchEntities,
} from "../lib/market-entity-resolve.js";
import {
  MARKET_ENTITY_RESOLVE_PATH,
  MARKET_ENTITY_SEARCH_PATH,
  registerMarketEntityResolveRoutes,
} from "../server/routes/market-entity-resolve.js";
import { registerMarketingDataCoverageRoutes } from "../server/routes/marketing-data-coverage.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/2026-12-29-market-entity-resolve.json";
const RECEIPT_PATH = (() => {
  const active = path.join(ROOT, "openspec/changes/marketing-name-to-entity", RECEIPT_REL);
  if (fs.existsSync(active)) return active;
  const archiveDir = path.join(ROOT, "openspec", "changes", "archive");
  const dir = fs.existsSync(archiveDir)
    ? fs.readdirSync(archiveDir).find((n) => n.endsWith("-marketing-name-to-entity"))
    : null;
  return dir ? path.join(archiveDir, dir, RECEIPT_REL) : active;
})();
const RECEIPT = fs.existsSync(RECEIPT_PATH) ? JSON.parse(fs.readFileSync(RECEIPT_PATH, "utf8")) : null;

const DIRECTORY = [
  { id: 1, entity_type: "stock", code: "600519", name_en: "Kweichow Moutai", name_zh: "贵州茅台", anchors: [] },
  { id: 2, entity_type: "stock", code: "000032", name_en: "Shenzhen Energy", name_zh: "深圳能源", anchors: [] },
  { id: 3, entity_type: "city", code: "440300", name_en: "Shenzhen", name_zh: "深圳市", anchors: [] },
  { id: 4, entity_type: "province", code: "110000", name_en: "Beijing", name_zh: "北京市", anchors: [] },
  { id: 5, entity_type: "crypto", code: "BTC", name_en: "Bitcoin", name_zh: "比特币", anchors: [{ source: "yfinance", identifier: "BTC-USD" }] },
];

describe("resolveEntityName: directory name → entity (pure)", () => {
  test("resolves a unique name with code, zh/en names, entity type and basis", () => {
    const r = resolveEntityName("茅台", { entities: DIRECTORY });
    assert.equal(r.schema, RESOLVE_SCHEMA);
    assert.equal(r.status, "resolved");
    assert.deepEqual(
      { entity_type: r.entity.entity_type, code: r.entity.code, name_zh: r.entity.name_zh, name_en: r.entity.name_en },
      { entity_type: "stock", code: "600519", name_zh: "贵州茅台", name_en: "Kweichow Moutai" },
    );
    assert.equal(r.basis.kind, "name_zh_contains");
    assert.match(r.basis.reason, /贵州茅台/);
    assert.equal(r.needs_user_choice, false);
    assert.match(r.answer, /600519/);
    assert.match(r.answer, /解析依据/);
  });

  test("exact matches beat substring matches (code / name_zh / name_en / anchor)", () => {
    const byCode = resolveEntityName("600519", { entities: DIRECTORY });
    assert.equal(byCode.status, "resolved");
    assert.equal(byCode.basis.kind, "code_exact");

    const byZh = resolveEntityName("贵州茅台", { entities: DIRECTORY });
    assert.equal(byZh.status, "resolved");
    assert.equal(byZh.basis.kind, "name_zh_exact");

    const byEn = resolveEntityName("kweichow moutai", { entities: DIRECTORY });
    assert.equal(byEn.status, "resolved");
    assert.equal(byEn.basis.kind, "name_en_exact");
    assert.equal(byEn.entity.code, "600519");

    const byAnchor = resolveEntityName("BTC-USD", { entities: DIRECTORY });
    assert.equal(byAnchor.status, "resolved");
    assert.equal(byAnchor.basis.kind, "anchor_exact");
    assert.equal(byAnchor.entity.entity_type, "crypto");
    assert.equal(byAnchor.entity.code, "BTC");
    assert.equal(byAnchor.entity.name_zh, "比特币");
  });

  test("ambiguous name returns candidates for the visitor to choose, never one guess", () => {
    const r = resolveEntityName("深圳", { entities: DIRECTORY });
    assert.equal(r.status, "ambiguous");
    assert.equal(r.needs_user_choice, true);
    assert.equal(r.entity, null);
    assert.equal(r.basis, null);
    assert.deepEqual(r.candidates.map((c) => `${c.entity_type}:${c.code}`), ["city:440300", "stock:000032"]);
    assert.ok(r.candidates.every((c) => c.match_reason && c.basis?.kind));
    assert.match(r.answer, /请选择/);
    assert.match(r.answer, /不猜一个当唯一答案/);
  });

  test("no match answers 没有匹配实体 with no invented rows and no near substitution", () => {
    const r = resolveEntityName("火星", { entities: DIRECTORY });
    assert.equal(r.status, "not_found");
    assert.equal(r.entity, null);
    assert.deepEqual(r.candidates, []);
    assert.equal(r.needs_user_choice, false);
    assert.match(r.answer, /没有匹配实体/);
    assert.match(r.answer, /不编造实体行/);
    assert.doesNotMatch(r.answer, /600519|贵州茅台/);
  });

  test("entity_type filter narrows the directory; unknown type → not_found", () => {
    const r = resolveEntityName("茅台", { entities: DIRECTORY, entityType: "province" });
    assert.equal(r.status, "not_found");
  });

  test("empty query is invalid_query, not a fabricated match", () => {
    const r = resolveEntityName("   ", { entities: DIRECTORY });
    assert.equal(r.status, "invalid_query");
    assert.equal(r.entity, null);
  });
});

describe("dated receipt (2026-12-29 live market-public probe)", { skip: !RECEIPT && "openspec/changes receipts excluded from public snapshot" }, () => {
  test("records both tools, their live schemas, probes and the entity directory", () => {
    assert.equal(RECEIPT.schema, RECEIPT_SCHEMA);
    assert.match(String(RECEIPT.captured_at), /^2026-12-29T\d{2}:\d{2}:\d{2}/);
    for (const name of ENTITY_RESOLVE_TOOLS) assert.ok(RECEIPT.tool_names.includes(name), `missing tool ${name}`);
    assert.ok(RECEIPT.tools.resolve_entity.input_schema.properties.identifier);
    assert.ok(RECEIPT.tools.semantic_search_entities.input_schema.properties.query);
    assert.ok(Array.isArray(RECEIPT.resolve_entity_probes) && RECEIPT.resolve_entity_probes.length >= 3);
    assert.ok(Array.isArray(RECEIPT.semantic_search_probes) && RECEIPT.semantic_search_probes.length >= 3);
    assert.ok(Array.isArray(RECEIPT.list_entities) && RECEIPT.list_entities.length > 0);
  });

  test("analysis surfaces the annotation drift instead of hiding it", () => {
    const a = analyzeEntityResolveReceipt(RECEIPT);
    assert.equal(a.tools.registered, true);
    assert.equal(a.tools.resolve_entity.accepts_name, false);
    assert.equal(a.probes.resolve_name_rejected, true);
    assert.ok(a.probes.semantic_total >= 3);
    assert.equal(a.directory.entity_count, 50);
    assert.deepEqual(a.directory.types_with_entities, ["crypto:2", "fund:3", "index:4", "province:31", "stock:10"]);
    const ids = a.discrepancies.map((d) => d.id);
    assert.ok(ids.includes("resolve_entity_annotation_name_drift"));
    assert.ok(ids.includes("semantic_search_live_zero_hits"));
    assert.ok(ids.includes("sample_name_absent_moutai"));
    assert.ok(ids.includes("sample_name_absent_shenzhen"));
    // live receipt does not contain 茅台 / 深圳 entities — do not fabricate them
    assert.equal(a.sample_resolutions["茅台"].status, "not_found");
    assert.equal(a.sample_resolutions["深圳"].status, "not_found");
  });

  test("live directory resolves names that really exist (比特币 / BTC-USD / 北京市)", () => {
    const directory = buildEntityDirectoryFromReceipt(RECEIPT);
    const btc = resolveEntityName("比特币", { entities: directory.entities });
    assert.equal(btc.status, "resolved");
    assert.deepEqual(
      { entity_type: btc.entity.entity_type, code: btc.entity.code, name_zh: btc.entity.name_zh, name_en: btc.entity.name_en },
      { entity_type: "crypto", code: "BTC", name_zh: "比特币", name_en: "Bitcoin" },
    );
    assert.equal(btc.basis.kind, "name_zh_exact");

    const byAnchor = resolveEntityName("BTC-USD", { entities: directory.entities });
    assert.equal(byAnchor.status, "resolved");
    assert.equal(byAnchor.entity.code, "BTC");
    assert.equal(byAnchor.basis.kind, "anchor_exact");

    const bj = resolveEntityName("北京市", { entities: directory.entities });
    assert.equal(bj.status, "resolved");
    assert.equal(bj.entity.entity_type, "province");
    assert.equal(bj.entity.code, "110000");
  });
});

// ── fake market-public MCP over loopback HTTP ───────────────────────────────

const FAKE_TOOLS = [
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

const FAKE_ENTITIES = {
  stock: [
    { id: 1, entity_type: "stock", code: "600519", name_en: "Kweichow Moutai", name_zh: "贵州茅台", anchors: [] },
    { id: 2, entity_type: "stock", code: "000032", name_en: "Shenzhen Energy", name_zh: "深圳能源", anchors: [] },
  ],
  city: [{ id: 3, entity_type: "city", code: "440300", name_en: "Shenzhen", name_zh: "深圳市", anchors: [] }],
  crypto: [
    { id: 5, entity_type: "crypto", code: "BTC", name_en: "Bitcoin", name_zh: "比特币", anchors: [{ source: "yfinance", identifier: "BTC-USD" }] },
  ],
};

const FAKE_SEMANTIC = {
  卖白酒的上市公司: [
    { entity_type: "stock", code: "600519", name_en: "Kweichow Moutai", name_zh: "贵州茅台", score: 0.92 },
    { entity_type: "stock", code: "000858", name_en: "Wuliangye", name_zh: "五粮液", score: 0.88 },
  ],
};

async function startFakeMcp({ forceStatus = null } = {}) {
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
    state.calls.push(msg);
    if (msg.method === "notifications/initialized" || msg.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    let result;
    if (msg.method === "initialize") {
      result = { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake", version: "1" } };
    } else if (msg.method === "tools/list") {
      result = { tools: FAKE_TOOLS.map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })) };
    } else if (msg.method === "tools/call") {
      const { name, arguments: args = {} } = msg.params ?? {};
      if (name === "list_entities") {
        const rows = FAKE_ENTITIES[args.entity_type] ?? [];
        result = { content: [{ type: "text", text: JSON.stringify({ entity_type: args.entity_type, count: rows.length, total_count: rows.length, offset: 0, rows }) }] };
      } else if (name === "semantic_search_entities") {
        const results = FAKE_SEMANTIC[args.query] ?? [];
        result = { content: [{ type: "text", text: JSON.stringify({ count: results.length, results, cached: false }) }] };
      } else if (name === "resolve_entity") {
        result = { content: [{ type: "text", text: JSON.stringify({ identifier: null, error: "unsupported in fake" }) }] };
      } else {
        result = { content: [{ type: "text", text: "[]" }] };
      }
    } else {
      result = {};
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

describe("live MCP client paths (loopback HTTP)", () => {
  test("fetchEntityDirectory flattens list_entities; resolveMarketEntity resolves by name without semantic call", async () => {
    const mcp = await startFakeMcp();
    try {
      const client = createMarketPublicClient({ url: mcp.url, token: "test-token" });
      const directory = await fetchEntityDirectory(client);
      assert.equal(directory.entities.length, 4);
      assert.equal(directory.by_type.stock.length, 2);
      assert.deepEqual(directory.errors, []);

      const before = mcp.state.calls.length;
      const resolved = await resolveMarketEntity({ name: "茅台", client, directory });
      assert.equal(resolved.status, "resolved");
      assert.equal(resolved.method, "directory_name_match");
      assert.equal(resolved.entity.code, "600519");
      assert.equal(resolved.basis.kind, "name_zh_contains");
      assert.equal(mcp.state.calls.length, before, "directory hit must not call semantic search");

      const ambiguous = await resolveMarketEntity({ name: "深圳", client, directory });
      assert.equal(ambiguous.status, "ambiguous");
      assert.equal(ambiguous.entity, null);
      assert.equal(ambiguous.needs_user_choice, true);
      assert.deepEqual(ambiguous.candidates.map((c) => c.code).sort(), ["000032", "440300"]);
    } finally {
      await mcp.close();
    }
  });

  test("semantic_search_entities candidates carry per-item match reasons", async () => {
    const mcp = await startFakeMcp();
    try {
      const client = createMarketPublicClient({ url: mcp.url, token: "test-token" });
      const res = await semanticSearchEntities({ client, query: "卖白酒的上市公司", limit: 5 });
      assert.equal(res.schema, SEARCH_SCHEMA);
      assert.equal(res.status, "candidates");
      assert.equal(res.candidates.length, 2);
      for (const c of res.candidates) {
        assert.ok(c.match_reason && c.match_reason.length > 0);
        assert.equal(c.basis.kind, "semantic_search");
        assert.match(c.match_reason, /score=/);
      }
      assert.equal(res.candidates[0].code, "600519");
      assert.match(res.candidates[0].match_reason, /0\.92/);
      assert.match(res.answer, /贵州茅台/);
      assert.match(res.answer, /命中理由/);
    } finally {
      await mcp.close();
    }
  });

  test("no semantic hit → 没有匹配实体, empty candidates, no substitution", async () => {
    const mcp = await startFakeMcp();
    try {
      const client = createMarketPublicClient({ url: mcp.url, token: "test-token" });
      const res = await resolveMarketEntity({ name: "火星", client, directory: FAKE_ENTITIES.stock });
      assert.equal(res.status, "not_found");
      assert.equal(res.method, "semantic_search");
      assert.equal(res.entity, null);
      assert.deepEqual(res.candidates, []);
      assert.equal(res.semantic_checked, true);
      assert.match(res.answer, /没有匹配实体/);
      assert.doesNotMatch(res.answer, /600519|贵州茅台/);

      const direct = await semanticSearchEntities({ client, query: "不存在的实体" });
      assert.equal(direct.status, "not_found");
      assert.equal(direct.upstream_count, 0);
      assert.deepEqual(direct.candidates, []);
      assert.match(direct.answer, /没有匹配实体/);
    } finally {
      await mcp.close();
    }
  });

  test("natural-language phrase with no directory hit falls back to semantic candidates", async () => {
    const mcp = await startFakeMcp();
    try {
      const client = createMarketPublicClient({ url: mcp.url, token: "test-token" });
      const directory = await fetchEntityDirectory(client);
      const res = await resolveMarketEntity({ name: "卖白酒的上市公司", client, directory });
      assert.equal(res.status, "candidates");
      assert.equal(res.method, "semantic_search");
      assert.equal(res.entity, null);
      assert.equal(res.needs_user_choice, true);
      assert.equal(res.candidates.length, 2);
      assert.ok(res.candidates.every((c) => c.match_reason));
    } finally {
      await mcp.close();
    }
  });
});

describe("GET /api/marketing/public/entities/resolve + /search (anonymous public routes)", () => {
  test("routes sit under the anonymous /api/marketing/public/ prefix and are mounted by the existing server.js entry", async () => {
    for (const p of [MARKET_ENTITY_RESOLVE_PATH, MARKET_ENTITY_SEARCH_PATH]) {
      assert.ok(p.startsWith("/api/marketing/public/"), `route ${p} must sit under the anonymous public marketing prefix`);
    }
    assert.ok(AUTH_EXEMPT_PREFIXES.includes("/api/marketing/public/"), "auth prefix exemption must cover the public routes");
    assert.equal(MARKET_ENTITY_RESOLVE_PATH, "/api/marketing/public/entities/resolve");
    assert.equal(MARKET_ENTITY_SEARCH_PATH, "/api/marketing/public/entities/search");

    // server.js already calls registerMarketingDataCoverageRoutes; mounting here proves
    // the new routes are live without editing server.js / RBAC host route tables.
    const mcp = await startFakeMcp();
    const app = express();
    registerMarketingDataCoverageRoutes(app, {
      env: { MARKET_PUBLIC_MCP_URL: mcp.url, MARKET_PUBLIC_MCP_TOKEN: "route-token" },
      fetchImpl: fetch,
      now: () => Date.UTC(2026, 11, 29, 1, 0, 0),
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const r = await fetch(`${base}${MARKET_ENTITY_RESOLVE_PATH}?name=${encodeURIComponent("茅台")}`);
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.status, "resolved");
      assert.equal(body.entity.code, "600519");
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("resolve returns entity + basis; ambiguous returns candidates; miss says 没有匹配实体", async () => {
    const mcp = await startFakeMcp();
    const app = express();
    registerMarketEntityResolveRoutes(app, {
      env: { MARKET_PUBLIC_MCP_URL: mcp.url, MARKET_PUBLIC_MCP_TOKEN: "route-token" },
      fetchImpl: fetch,
      now: () => Date.UTC(2026, 11, 27, 19, 0, 0),
      cacheTtlMs: 60000,
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;

      const res = await fetch(`${base}${MARKET_ENTITY_RESOLVE_PATH}?name=${encodeURIComponent("茅台")}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      assert.equal(res.headers.get("cache-control"), "no-store, max-age=0");
      const body = await res.json();
      assert.equal(body.available, true);
      assert.equal(body.status, "resolved");
      assert.equal(body.method, "directory_name_match");
      assert.equal(body.entity.code, "600519");
      assert.equal(body.entity.name_zh, "贵州茅台");
      assert.equal(body.entity.name_en, "Kweichow Moutai");
      assert.equal(body.entity.entity_type, "stock");
      assert.equal(body.basis.kind, "name_zh_contains");

      const callsAfterFirst = mcp.state.calls.length;
      const res2 = await fetch(`${base}${MARKET_ENTITY_RESOLVE_PATH}?name=${encodeURIComponent("贵州茅台")}&format=text`);
      assert.equal(res2.status, 200);
      assert.match(res2.headers.get("content-type") || "", /text\/plain/);
      assert.match(await res2.text(), /解析依据/);
      assert.equal(mcp.state.calls.length, callsAfterFirst, "cached directory avoids re-listing entities");

      const amb = await fetch(`${base}${MARKET_ENTITY_RESOLVE_PATH}?name=${encodeURIComponent("深圳")}`);
      assert.equal(amb.status, 200);
      const ambBody = await amb.json();
      assert.equal(ambBody.status, "ambiguous");
      assert.equal(ambBody.entity, null);
      assert.equal(ambBody.candidates.length, 2);
      assert.equal(ambBody.needs_user_choice, true);

      const miss = await fetch(`${base}${MARKET_ENTITY_RESOLVE_PATH}?name=${encodeURIComponent("火星")}`);
      const missBody = await miss.json();
      assert.equal(missBody.status, "not_found");
      assert.deepEqual(missBody.candidates, []);
      assert.match(missBody.answer, /没有匹配实体/);

      const bad = await fetch(`${base}${MARKET_ENTITY_RESOLVE_PATH}`);
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).error, "missing name");
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("search returns candidates with match reasons and honest zero-hit answer", async () => {
    const mcp = await startFakeMcp();
    const app = express();
    registerMarketEntityResolveRoutes(app, {
      env: { MARKET_PUBLIC_MCP_URL: mcp.url, MARKET_PUBLIC_MCP_TOKEN: "route-token" },
      fetchImpl: fetch,
      now: () => Date.UTC(2026, 11, 27, 19, 0, 0),
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const hit = await fetch(`${base}${MARKET_ENTITY_SEARCH_PATH}?q=${encodeURIComponent("卖白酒的上市公司")}`);
      assert.equal(hit.status, 200);
      const hitBody = await hit.json();
      assert.equal(hitBody.status, "candidates");
      assert.equal(hitBody.candidates.length, 2);
      assert.ok(hitBody.candidates.every((c) => c.match_reason));

      const zero = await fetch(`${base}${MARKET_ENTITY_SEARCH_PATH}?q=${encodeURIComponent("火星")}`);
      const zeroBody = await zero.json();
      assert.equal(zeroBody.status, "not_found");
      assert.deepEqual(zeroBody.candidates, []);
      assert.match(zeroBody.answer, /没有匹配实体/);

      const bad = await fetch(`${base}${MARKET_ENTITY_SEARCH_PATH}`);
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).error, "missing q");
    } finally {
      server.close();
      await mcp.close();
    }
  });

  test("returns honest 503 when upstream is unauthorized", async () => {
    const mcp = await startFakeMcp({ forceStatus: 401 });
    const app = express();
    registerMarketEntityResolveRoutes(app, {
      env: { MARKET_PUBLIC_MCP_URL: mcp.url, MARKET_PUBLIC_MCP_TOKEN: "bad" },
      fetchImpl: fetch,
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const r = await fetch(`${base}${MARKET_ENTITY_RESOLVE_PATH}?name=${encodeURIComponent("茅台")}`);
      assert.equal(r.status, 503);
      const body = await r.json();
      assert.equal(body.available, false);
      assert.equal(body.error, "market-entity-resolve unavailable");
      assert.equal(body.code, "MCP_UNAUTHORIZED");

      const s = await fetch(`${base}${MARKET_ENTITY_SEARCH_PATH}?q=${encodeURIComponent("白酒")}`);
      assert.equal(s.status, 503);
      const sBody = await s.json();
      assert.equal(sBody.available, false);
      assert.equal(sBody.error, "market-entity-search unavailable");
      assert.equal(sBody.code, "MCP_UNAUTHORIZED");
    } finally {
      server.close();
      await mcp.close();
    }
  });
});