// ── 跨物种统一搜索（add-cross-species-catalog-search 1.x / 2.x）──────────────
//
//   node --test scripts/test-cross-species-catalog-search.mjs
//
// 钉住三件事：
//   1. 扇出分组：一次查询按物种分组，组内条目原样回到客户端模型。
//   2. 诚实三态：搜过为空 / 不可读 / 有命中必须可区分——不可读绝不能折成「没有」。
//   3. 单物种语义不变：本 change 只给「全部」页签加搜索，单物种页签的本地过滤不动。
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

const srv = await import("../facet/supply-catalog.js");
const model = await import("../facet/web/src/catalog-model.ts");

// ── 服务端纯函数 ─────────────────────────────────────────────────────────────

test("searchAcrossSpecies: groups every species, total matches item count", () => {
  const out = srv.searchAcrossSpecies({
    q: "回测",
    searchers: {
      pack: () => [{ id: "p1", name: "回测包" }, { id: "p2", name: "再回测" }],
      skill: () => [],
    },
  });
  const byId = Object.fromEntries(out.groups.map((g) => [g.species, g]));
  assert.equal(byId.pack.total, 2);
  assert.equal(byId.pack.items.length, 2);
  assert.equal(byId.pack.unavailable, false);
  // 搜过为空 ≠ 不可读
  assert.equal(byId.skill.total, 0);
  assert.equal(byId.skill.unavailable, false);
  // 没注入 searcher 的物种如实标不可读，不静默当空
  assert.equal(byId.mcp.unavailable, true);
  assert.equal(byId.mcp.reason, "not_searchable");
});

test("searchAcrossSpecies: a throwing searcher is unavailable with the reason, not empty", () => {
  const out = srv.searchAcrossSpecies({
    q: "合规",
    searchers: {
      mcp: () => {
        throw new Error("upstream down");
      },
    },
  });
  const mcp = out.groups.find((g) => g.species === "mcp");
  assert.equal(mcp.unavailable, true);
  assert.match(mcp.reason, /upstream down/);
  assert.equal(mcp.items.length, 0);
});

test("searchAcrossSpecies: a non-array searcher result is a contract violation, not []", () => {
  const out = srv.searchAcrossSpecies({ q: "x", searchers: { pack: () => ({ not: "an array" }) } });
  const pack = out.groups.find((g) => g.species === "pack");
  assert.equal(pack.unavailable, true);
  assert.equal(pack.reason, "bad_shape");
});

test("searchAcrossSpecies: empty q answers no groups (never the whole inventory)", () => {
  const out = srv.searchAcrossSpecies({ q: "   ", searchers: { pack: () => [{ id: "x" }] } });
  assert.deepEqual(out.groups, []);
});

// ── 路由（真实 express，注入假 searcher）────────────────────────────────────

async function listen(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test("GET /api/supply-catalog/search wires the injected searchers and fans out", async () => {
  const app = express();
  srv.registerSupplyCatalogRoutes(app, {
    resolveUser: () => ({ email: "t@e", groups: [] }),
    facadeSource: { configured: () => false, snapshot: null, asOf: null, ensureFresh: async () => {} },
    anchorSource: { configured: () => false, snapshot: null, asOf: null, ensureFresh: async () => {} },
    searchSearchers: {
      pack: () => (needle) => [{ id: "p1", name: `命中 ${needle}` }],
      skill: () => () => {
        throw new Error("skills upstream down");
      },
    },
  });
  const { base, close } = await listen(app);
  try {
    const res = await fetch(`${base}/api/supply-catalog/search?q=回测&locale=zh`);
    assert.equal(res.status, 200);
    const body = await res.json();
    const byId = Object.fromEntries(body.groups.map((g) => [g.species, g]));
    assert.equal(byId.pack.items[0].name, "命中 回测");
    assert.equal(byId.skill.unavailable, true);
    // facade 源缺席 → 空但可读（不是不可读）
    assert.equal(byId.facade.total, 0);
    assert.equal(byId.facade.unavailable, false);
  } finally {
    close();
  }
});

// ── 客户端模型 ───────────────────────────────────────────────────────────────

test("mapSearchGroups: maps rows through the card model per species", () => {
  const groups = model.mapSearchGroups(
    {
      groups: [
        { species: "pack", total: 1, items: [{ id: "p1", name: "回测包", description: "d", tags: [] }] },
        { species: "skill", total: 0, items: [] },
      ],
    },
    "zh-CN",
  );
  assert.equal(groups.length, 1); // skill 搜过为空 → 整组丢掉
  assert.equal(groups[0].species, "pack");
  assert.equal(groups[0].items[0].title, "回测包");
});

test("mapSearchGroups: an unavailable species survives as a visible row", () => {
  const groups = model.mapSearchGroups({
    groups: [{ species: "mcp", total: 0, items: [], unavailable: true, reason: "upstream down" }],
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].unavailable, true);
  assert.equal(groups[0].reason, "upstream down");
});

test("mapSearchGroups: a body with no groups array is null (could not read, not empty)", () => {
  assert.equal(model.mapSearchGroups({ error: "bad" }), null);
  assert.equal(model.mapSearchGroups(null), null);
});

test("searchHitCount counts readable items only", () => {
  const n = model.searchHitCount([
    { species: "pack", total: 2, items: [{ key: "a" }, { key: "b" }], unavailable: false },
    { species: "mcp", total: 0, items: [], unavailable: true },
  ]);
  assert.equal(n, 2);
});

test("fetchCatalogSearch: empty query short-circuits without a request", async () => {
  let called = 0;
  const out = await model.fetchCatalogSearch("   ", {
    fetchImpl: async () => {
      called += 1;
      return { ok: true, json: async () => ({ groups: [] }) };
    },
  });
  assert.deepEqual(out, []);
  assert.equal(called, 0);
});

test("fetchCatalogSearch: a failed request is null, not []", async () => {
  const out = await model.fetchCatalogSearch("回测", {
    fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({}) }),
  });
  assert.equal(out, null);
});
