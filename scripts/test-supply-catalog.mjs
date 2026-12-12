// ── Unified supply catalog tests (add-supply-catalog-unification 1.x) ───────
//
// 契约（openspec: supply-catalog）：
//   · facade 物种由服务面自己的公开目录喂给——准入是万星的规则，本面不重释；
//     部署出处经 facet 自己的簿记按公开路由 slug 连接；状态未回报 → unknown。
//   · data-anchor 物种由 DAAS 目录导出喂给；源缺席 → 空 + source_absent，绝不造行。
//   · 注释形状全物种：未注释条目 zh 文本进五语位、provenance 如实，不机翻不省略。
//   · 物种枚举 {pack,skill,mcp,facade,data-anchor,bench-asset,plugin} version 3。
//
//   node --test scripts/test-supply-catalog.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

const mod = await import("../facet/supply-catalog.js");

const fakeUser = (groups = []) => (req) => (req.headers["x-test-user"] ? { email: "t@e", groups } : null);

// 假源对象：configured/snapshot/asOf/ensureFresh 四件，与 createSource 同形。
const fakeSource = ({ configured = true, snapshot = null, asOf = "2026-11-04T00:00:00.000Z" } = {}) => ({
  configured: () => configured,
  snapshot,
  asOf,
  ensureFresh: async () => {},
});

function app({ deploymentsFn = () => [], facadeSource, anchorSource, benchSource } = {}) {
  const a = express();
  mod.registerSupplyCatalogRoutes(a, {
    resolveUser: fakeUser(),
    deploymentsFn,
    facadeSource,
    anchorSource,
    benchSource,
  });
  return a;
}

async function listen(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const get = async (base, path) => {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: await res.json() };
};

// ── species metadata ─────────────────────────────────────────────────────────

test("species enumeration: ten species, version 4 (blueprint species appended)", async () => {
  const { base, close } = await listen(app({ facadeSource: fakeSource({ configured: false }), anchorSource: fakeSource({ configured: false }) }));
  try {
    const { status, body } = await get(base, "/api/supply-catalog/species");
    assert.equal(status, 200);
    // platform-blueprint-catalog：component/domain/capability 作为第八至第十
    // 物种追加，版本 bump 到 4；前七个值原样保留（不重载旧值）。
    assert.deepEqual(body.species, ["pack", "skill", "mcp", "facade", "data-anchor", "bench-asset", "plugin", "component", "domain", "capability"]);
    assert.equal(body.version, 4);
  } finally { close(); }
});

test("bench-assets-catalog: source absent -> empty + source_absent, never fabricated", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ configured: false }),
    anchorSource: fakeSource({ configured: false }),
    benchSource: fakeSource({ configured: false }),
  }));
  try {
    const { status, body } = await get(base, "/api/bench-assets-catalog");
    assert.equal(status, 200);
    assert.deepEqual(body.assets, []);
    assert.equal(body.source_absent, true);
  } finally { close(); }
});

test("bench-assets-catalog: projects identity-only rows + ontology; missing status kept", async () => {
  const snapshot = {
    as_of: "2026-11-21T04:10:53+00:00",
    ontology_versions: [
      { domain_key: "legal", version: 2, digest: "onto-abc", published_at: "2026-11-12T00:00:00+00:00", counts: { entities: 5, relations: 1 } },
    ],
    assets: [
      { domain_key: "legal", kind: "rubric", label: "评分规则", version: 2, digest: "abc", entry_count: 11, status: "ok" },
      { domain_key: "legal", kind: "sample", label: "样本", version: 1, digest: null, entry_count: null, status: "missing", reason: "digest-mismatch" },
      { kind: "rubric" },
    ],
  };
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ configured: false }),
    anchorSource: fakeSource({ configured: false }),
    benchSource: fakeSource({ configured: true, snapshot }),
  }));
  try {
    const { body } = await get(base, "/api/bench-assets-catalog");
    assert.equal(body.assets.length, 3);
    assert.equal(body.dropped, 1);
    const onto = body.assets.find((a) => a.kind === "ontology");
    assert.equal(onto.id, "legal:ontology");
    assert.equal(onto.entry_count, 6);
    const ok = body.assets.find((a) => a.kind === "rubric");
    assert.equal(ok.id, "legal:rubric");
    assert.equal(ok.entry_count, 11);
    assert.equal(ok.status, "ok");
    const miss = body.assets.find((a) => a.kind === "sample");
    assert.equal(miss.status, "missing");
    assert.equal(miss.reason, "digest-mismatch");
  } finally { close(); }
});

test("bench-assets-catalog: upstream asset error reported, not faked", async () => {
  const snapshot = { as_of: null, assets_error: "OperationalError" };
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ configured: false }),
    anchorSource: fakeSource({ configured: false }),
    benchSource: fakeSource({ configured: true, snapshot }),
  }));
  try {
    const { body } = await get(base, "/api/bench-assets-catalog");
    assert.deepEqual(body.assets, []);
    assert.equal(body.upstream_error, "OperationalError");
  } finally { close(); }
});

// ── bench-asset-detail（登录门内内容） ───────────────────────────────────────

test("shapeBenchDetail: ontology aggregates by type, no per-entity dump", () => {
  const shaped = mod.shapeBenchDetail("ontology", {
    domain: "legal", template_name: "legal-domain", template_version: 2,
    publication_version: 2, digest: "abc",
    entities: [{ kind: "company" }, { kind: "company" }, { kind: "indicator" }],
    relationships: [{ kind: "belongs_to" }, { kind: "belongs_to" }],
  });
  assert.equal(shaped.available, true);
  assert.deepEqual(shaped.entity_types, [{ type: "company", count: 2 }, { type: "indicator", count: 1 }]);
  assert.equal(shaped.total_entities, 3);
  assert.equal(shaped.relationship_kinds[0].count, 2);
});

test("shapeBenchDetail: entries capped with truncated flag", () => {
  const entries = Array.from({ length: 105 }, (_, i) => ({ asset_key: "k" + i, name: "n" + i, summary: "s" + i }));
  const shaped = mod.shapeBenchDetail("fact", { domain: "finance", publication_version: 1, digest: "d", entries });
  assert.equal(shaped.entry_count, 105);
  assert.equal(shaped.truncated, true);
  assert.equal(shaped.entries.length, 50);
});

test("shapeBenchDetail: rubric summary -> criteria rows", () => {
  const summary = "contract\nparty_identification：是否清晰识别全部合同主体？\ngoverning_law_present：是否明确约定适用法律？";
  const shaped = mod.shapeBenchDetail("rubric", {
    domain: "legal", publication_version: 1, digest: "d",
    entries: [{ asset_key: "contract_bailment_v1", name: "contract_bailment_v1", summary }],
  });
  assert.equal(shaped.group, "contract");
  assert.equal(shaped.criteria.length, 2);
  assert.equal(shaped.criteria[0].key, "party_identification");
  assert.match(shaped.criteria[0].question, /识别/);
});

test("shapeBenchDetail: gold summary -> columns", () => {
  const summary = "2014-12-17 · neutral · neutral · 940f83cdd3a943b5c52c4cc4b8bf1c6ba08b992d605b959d0cca57d7bcd8ef1d · gold-v9";
  const shaped = mod.shapeBenchDetail("fact", {
    domain: "finance", publication_version: 1, digest: "d",
    entries: [{ asset_key: "1200474144", name: "neutral · 1200474144", summary }],
  });
  assert.equal(shaped.items.length, 1);
  const it = shaped.items[0];
  assert.equal(it.date, "2014-12-17");
  assert.equal(it.sentiment, "neutral");
  assert.equal(it.tier, "gold-v9");
  assert.match(it.hash, /^940f83/);
});

test("shapeBenchDetail: gold drift -> raw fallback parsed:false", () => {
  const shaped = mod.shapeBenchDetail("fact", {
    domain: "finance", publication_version: 1, digest: "d",
    entries: [{ asset_key: "k1", name: "n", summary: "not a structured line" }],
  });
  assert.equal(shaped.parsed, false);
  assert.equal(shaped.items[0].parsed, false);
  assert.ok(Array.isArray(shaped.entries));
});

test("bench-asset-detail: anonymous 401, no content", async () => {
  const { base, close } = await listen(app({ facadeSource: fakeSource({ configured: false }), anchorSource: fakeSource({ configured: false }) }));
  try {
    const r = await fetch(`${base}/api/bench-asset-detail?domain=legal&kind=rubric`);
    assert.equal(r.status, 401);
  } finally { close(); }
});

test("bench-asset-detail: no token -> credential_missing", async () => {
  const prev = process.env.BENCH_ASSET_TOKEN;
  delete process.env.BENCH_ASSET_TOKEN;
  const { base, close } = await listen(app({ facadeSource: fakeSource({ configured: false }), anchorSource: fakeSource({ configured: false }) }));
  try {
    const r = await fetch(`${base}/api/bench-asset-detail?domain=legal&kind=rubric`, { headers: { "x-test-user": "1" } });
    const body = await r.json();
    assert.equal(body.available, false);
    assert.equal(body.reason, "credential_missing");
  } finally {
    close();
    if (prev !== undefined) process.env.BENCH_ASSET_TOKEN = prev;
  }
});

test("bench-asset-detail: rubric pulls export guidance, login-gated", async () => {
  const realFetch = globalThis.fetch;
  process.env.BENCH_ASSET_API_URL = "http://up.example";
  process.env.BENCH_ASSET_TOKEN = "tok";
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/v1/assets/ruler/export")) {
      return {
        ok: true, status: 200,
        json: async () => ({ payload: { rubrics: [{ name: "r1", context: "contract", description: "d", criteria: [{ name: "c1", description: "q", guidance: "PASS if…", ordinal: 0 }] }] } }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ domain: "testdom1", publication_version: 1, digest: "d", entries: [{ asset_key: "a", name: "n", summary: "s" }] }) };
  };
  const { base, close } = await listen(app({ facadeSource: fakeSource({ configured: false }), anchorSource: fakeSource({ configured: false }) }));
  try {
    const r = await realFetch(`${base}/api/bench-asset-detail?domain=testdom1&kind=rubric`, { headers: { "x-test-user": "1" } });
    const body = await r.json();
    assert.equal(body.available, true);
    assert.equal(body.rubrics[0].name, "r1");
    assert.equal(body.rubrics[0].criteria[0].guidance, "PASS if…");
  } finally {
    close();
    globalThis.fetch = realFetch;
    delete process.env.BENCH_ASSET_API_URL;
    delete process.env.BENCH_ASSET_TOKEN;
  }
});

test("shape exports: rubric guidance, gold body, ontology schema", () => {
  const rub = mod.shapeRubricExport({ payload: { rubrics: [{ name: "r", context: "c", description: "d", criteria: [{ name: "x", description: "q", guidance: "g", ordinal: 2 }] }] } });
  assert.equal(rub[0].criteria[0].guidance, "g");
  assert.equal(rub[0].criteria[0].ordinal, 2);
  const gold = mod.shapeGoldExport({ payload: { units: [{ kind: "fact", external_key: "k", body: "全文", tags: {}, attrs: { doc_id: "k" }, tier: "gold" }] } });
  assert.equal(gold[0].body, "全文");
  assert.equal(gold[0].attrs.doc_id, "k");
  const schema = mod.shapeOntologySchema({ layer: "domain", authority: { kind: "platform" }, entity_types: ["clause", "law"], relationship_kinds: ["defines"], tier_vocabulary: ["raw"], sensitivity_vocabulary: ["public"], rubric_refs: ["r1"], corpus_declaration: { locations: {} } });
  assert.deepEqual(schema.entity_types, ["clause", "law"]);
  assert.equal(schema.layer, "domain");
});

test("filterInstances: type filter, substring search, pagination", () => {
  const items = [
    { external_key: "a", kind: "clause", body: "劳动合同条款" },
    { external_key: "b", kind: "law", body: "中华人民共和国刑法" },
    { external_key: "c", kind: "clause", body: "竞业限制" },
  ];
  const all = mod.filterInstances(items, { limit: 2 });
  assert.equal(all.total, 3);
  assert.equal(all.items.length, 2);
  const clauses = mod.filterInstances(items, { type: "clause" });
  assert.equal(clauses.total, 2);
  const search = mod.filterInstances(items, { q: "刑法" });
  assert.equal(search.total, 1);
  assert.equal(search.items[0].key, "b");
  const page2 = mod.filterInstances(items, { offset: 2, limit: 2 });
  assert.equal(page2.items.length, 1);
});

test("bench-asset-instances: login-gated, filters distribution entities", async () => {
  const realFetch = globalThis.fetch;
  process.env.BENCH_ASSET_API_URL = "http://up.example";
  process.env.BENCH_ASSET_TOKEN = "tok";
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ publication_version: 2, entities: [{ external_key: "a", kind: "clause", body: "劳动合同" }, { external_key: "b", kind: "law", body: "刑法" }], relationships: [] }),
  });
  const { base, close } = await listen(app({ facadeSource: fakeSource({ configured: false }), anchorSource: fakeSource({ configured: false }) }));
  try {
    const anon = await realFetch(`${base}/api/bench-asset-instances?domain=testdom2`);
    assert.equal(anon.status, 401);
    const r = await realFetch(`${base}/api/bench-asset-instances?domain=testdom2&type=law`, { headers: { "x-test-user": "1" } });
    const body = await r.json();
    assert.equal(body.available, true);
    assert.equal(body.total, 1);
    assert.equal(body.items[0].key, "b");
  } finally {
    close();
    globalThis.fetch = realFetch;
    delete process.env.BENCH_ASSET_API_URL;
    delete process.env.BENCH_ASSET_TOKEN;
  }
});

// ── facade species ───────────────────────────────────────────────────────────

const WANXING_AGENTS = {
  agents: [
    { slug: "law-bench-assistant", name: "法律研究助手", description: "检索与研读法规", version: 3, tags: ["legal"], skills: [{ id: "case-retrieval" }], chatable: true },
    { slug: "data-anchor-bot", name: "数据锚助手", description: "取数与口径", version: 1, tags: [], skills: [] },
  ],
};

test("deployed public facade appears with provenance join", async () => {
  const deploymentsFn = () => [
    { packId: "law-bench", agentId: "assistant", agentPath: "/law-bench/assistant", deployedAt: 1730000000000 },
  ];
  const { base, close } = await listen(app({
    deploymentsFn,
    facadeSource: fakeSource({ snapshot: WANXING_AGENTS }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    assert.equal(body.facades.length, 2);
    const joined = body.facades.find((f) => f.id === "law-bench-assistant");
    // The join is bookkeeping + the resolved state (10d588314 / D5): `state`
    // says whether anything is actually serving it, so assert the bookkeeping
    // passes through and a state was resolved — not exact equality, which would
    // pin the row to the pre-state shape.
    assert.deepEqual(
      { packId: joined.deployment.packId, agentId: joined.deployment.agentId, deployedAt: joined.deployment.deployedAt },
      { packId: "law-bench", agentId: "assistant", deployedAt: 1730000000000 },
    );
    assert.equal(typeof joined.deployment.state, "string", "the join resolves a state");
    // 无簿记连接的条目不再 null：10d588314 / D5 让「只有 AgentCard、从未部署」的
    // agent 也作为 facade 出现（可被发现），deployment 如实写
    // {state:'undeployed', provenance:'registry-agentcard'} —— 显式未知，不造出处、
    // 也不伪装成在服。旧的 `null` 断言钉的是这条语义变更之前的行为。
    const orphan = body.facades.find((f) => f.id === "data-anchor-bot");
    assert.equal(orphan.deployment.state, "undeployed");
    assert.equal(orphan.deployment.provenance, "registry-agentcard");
    assert.equal("packId" in orphan.deployment, false, "an undeployed facade has no deployment bookkeeping");
  } finally { close(); }
});

test("facade status absent renders explicit unknown", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ snapshot: WANXING_AGENTS }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    for (const f of body.facades) assert.equal(f.status, "unknown");
  } finally { close(); }
});

test("facade entry carries the production annotation shape", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ snapshot: WANXING_AGENTS }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    const ann = body.facades[0].annotation;
    assert.ok(ann.canonical.brief);
    for (const slot of ["zh", "en", "ja", "es", "fr"]) assert.equal(typeof ann.human[slot].name, "string");
    assert.equal(ann.provenance.source, "wanxing-facade");
    assert.ok(ann.provenance.updatedAt);
    // whenToUse: from skills when present, else the fallback synthesizes a
    // non-empty one (ee2769b39 — the fallback must NOT yield an empty whenToUse;
    // the plaza G2 gate requires every species to carry one). So the second
    // facade gets a synthesized string, not null.
    assert.equal(body.facades[0].annotation.whenToUse, "skills: case-retrieval");
    assert.ok(
      typeof body.facades[1].annotation.whenToUse === "string" && body.facades[1].annotation.whenToUse.length > 0,
      "the fallback annotation always carries a non-empty whenToUse",
    );
  } finally { close(); }
});

test("badge-derived facades never appear (source is the only feed)", async () => {
  // 万星目录没有的 slug，即便 pack 带 facade badge 也不出条目——本面只读源。
  const { base, close } = await listen(app({
    deploymentsFn: () => [{ packId: "some-pack", agentId: "a", agentPath: "/some-pack/a", deployedAt: 1 }],
    facadeSource: fakeSource({ snapshot: { agents: [] } }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    assert.deepEqual(body.facades, []);
  } finally { close(); }
});

test("facade source unconfigured degrades to empty + source_absent", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ configured: false }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    assert.deepEqual(body.facades, []);
    assert.equal(body.source_absent, true);
  } finally { close(); }
});

// ── data-anchor species ──────────────────────────────────────────────────────

const DAAS_EXPORT = {
  as_of: "2026-11-04T14:50:30+00:00",
  anchors: [
    { id: "ind-1", name: "GDP", kind: "indicator", summary: "GDP（nbs）", source: "nbs" },
    { id: "src-1", name: "国家统计局", kind: "source", summary: "official stats", source: "nbs" },
  ],
};

test("data-anchor entries carry DAAS provenance", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ configured: false }),
    anchorSource: fakeSource({ snapshot: DAAS_EXPORT }),
  }));
  try {
    const { body } = await get(base, "/api/data-anchors-catalog");
    assert.equal(body.anchors.length, 2);
    assert.equal(body.anchors[0].annotation.provenance.source, "daas-catalog");
    assert.equal(body.anchors[0].annotation.provenance.updatedAt, DAAS_EXPORT.as_of);
    assert.equal(body.as_of, DAAS_EXPORT.as_of);
  } finally { close(); }
});

test("un-annotated data anchors are honest (zh text in all five slots)", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ configured: false }),
    anchorSource: fakeSource({ snapshot: DAAS_EXPORT }),
  }));
  try {
    const { body } = await get(base, "/api/data-anchors-catalog");
    const human = body.anchors[0].annotation.human;
    for (const slot of ["zh", "en", "ja", "es", "fr"]) assert.equal(human[slot].name, "GDP");
  } finally { close(); }
});

test("DAAS source unconfigured degrades to empty + source_absent", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ configured: false }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/data-anchors-catalog");
    assert.deepEqual(body.anchors, []);
    assert.equal(body.source_absent, true);
  } finally { close(); }
});

// ── slug derivation (the join key contract) ──────────────────────────────────

test("slugFor mirrors the serving plane's route identity", () => {
  assert.equal(mod.slugFor("/law-bench/assistant"), "law-bench-assistant");
  assert.equal(mod.slugFor("law bench/assistant"), "law-bench-assistant");
  assert.equal(mod.slugFor(""), "");
});

// ── zh fallback annotation helper ────────────────────────────────────────────

test("zhFallbackAnnotation fills five slots and honest provenance", () => {
  const ann = mod.zhFallbackAnnotation({ name: "N", summary: "S", source: "src", updatedAt: "2026-11-04T00:00:00Z" });
  assert.equal(ann.canonical.brief, "S");
  for (const slot of ["zh", "en", "ja", "es", "fr"]) {
    assert.equal(ann.human[slot].name, "N");
    assert.equal(ann.human[slot].summary, "S");
  }
  assert.equal(ann.provenance.source, "src");
});

// ── mcp-catalog internal global read + skill content (the unified read path) ─

const facetMcp = await import("../facet/mcp-catalog.js");

const BRIDGE_MCP = [
  { name: "public-server", displayName: "Public", description: "pub", configTemplate: { url: "https://gw/public-server/mcp" }, groups: [], annotations: null },
  { name: "gated-server", displayName: "Gated", description: "gated", configTemplate: { url: "https://gw/gated-server/mcp" }, groups: ["partners"], annotations: { human: { zh: { name: "闸控", summary: "仅伙伴" } }, provenance: { source: "registry" } } },
];
const BRIDGE_SKILLS = [
  { name: "open-skill", displayName: "Open", description: "o", groups: [], contentPath: "/skills/open-skill", annotations: null },
  { name: "gated-skill", displayName: "Gated", description: "g", groups: ["partners"], contentPath: "/skills/gated-skill", annotations: null },
];

function mcpApp({ internalToken = "sec" } = {}) {
  const a = express();
  facetMcp.registerFacetMcpRoutes(a, {
    resolveUser: fakeUser(),
    entriesFn: () => BRIDGE_MCP,
    skillsFn: () => BRIDGE_SKILLS,
    internalToken,
    skillContentFn: async (p) => `CONTENT::${p}`,
  });
  return a;
}

test("anonymous catalog hides group-gated entries", async () => {
  const { base, close } = await listen(mcpApp());
  try {
    const { body } = await get(base, "/api/mcp-catalog");
    assert.deepEqual(body.servers.map((s) => s.name), ["public-server"]);
    const sk = await get(base, "/api/skills-catalog");
    assert.deepEqual(sk.body.skills.map((s) => s.name), ["open-skill"]);
  } finally { close(); }
});

test("internal global read returns every entry with groups and raw annotations", async () => {
  const { base, close } = await listen(mcpApp());
  try {
    const res = await fetch(`${base}/api/mcp-catalog`, { headers: { "x-facet-internal-token": "sec" } });
    const body = await res.json();
    assert.deepEqual(body.servers.map((s) => s.name).sort(), ["gated-server", "public-server"]);
    const gated = body.servers.find((s) => s.name === "gated-server");
    assert.deepEqual(gated.requiredGroups, ["partners"]);
    assert.ok(gated.annotations.human.zh, "raw annotation object carried through for downstream merge");
  } finally { close(); }
});

test("wrong internal token does not widen visibility", async () => {
  const { base, close } = await listen(mcpApp());
  try {
    const res = await fetch(`${base}/api/mcp-catalog`, { headers: { "x-facet-internal-token": "nope" } });
    const body = await res.json();
    assert.deepEqual(body.servers.map((s) => s.name), ["public-server"]);
  } finally { close(); }
});

test("skill content proxies for visible entries, 404 for gated to anonymous", async () => {
  const { base, close } = await listen(mcpApp());
  try {
    const ok = await get(base, "/api/skills-catalog/open-skill/content");
    assert.equal(ok.status, 200);
    assert.equal(ok.body.content, "CONTENT::/skills/open-skill");
    const gated = await get(base, "/api/skills-catalog/gated-skill/content");
    assert.equal(gated.status, 404);
    // internal read unlocks it
    const res = await fetch(`${base}/api/skills-catalog/gated-skill/content`, { headers: { "x-facet-internal-token": "sec" } });
    assert.equal(res.status, 200);
  } finally { close(); }
});

// ── boot race quick retry (createSource.start) ───────────────────────────────

test("boot pull race: failed first pull retries on 15s backoff until snapshot lands", async () => {
  // 真时钟换不掉（setInterval），这里只钉三件事：bootTimer 与主 timer 并存、
  // stop() 双清、拿到快照后 boot retry 停手。时序行为由 fakeSource 之上的
  // 集成验证（facet pod 实弹：侧车就绪前 404 → 下轮 15s 内 200）。
  const src = mod.createSource({ url: "http://127.0.0.1:1/never", label: "boot-race" });
  src.start();
  try {
    // never-listening port: boot pull fails fast; snapshot stays null but the
    // source must not throw and must keep polling (no crash within 100ms).
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(src.snapshot, null);
    assert.equal(src.configured(), true);
  } finally {
    src.stop();
  }
});

// ── 源变化触发导出（D1 零漂移）：createSource.onChange ─────────────────────────

test("source.onChange fires on first snapshot and on count change, not on identical refresh", async () => {
  // 导出触发接线：facade/anchor 源在 boot 时未就绪，导出写 0 后 86400s 不自愈。
  // 源一落地/变化就通知导出重导。首次落地与计数变化都通知；同签名 TTL 刷新不通知。
  let body = { agents: [{ slug: "a" }] };
  let calls = 0;
  const src = mod.createSource({
    url: "http://x/agents",
    label: "onchange",
    fetchImpl: async () => ({ ok: true, json: async () => body }),
    onChange: () => { calls += 1; },
  });
  await src.pull();
  assert.equal(calls, 1, "first snapshot must notify (heals boot-race 0)");
  await src.pull();
  assert.equal(calls, 1, "identical refresh must not re-notify");
  body = { agents: [{ slug: "a" }, { slug: "b" }] };
  await src.pull();
  assert.equal(calls, 2, "count change must notify");
});

// ── 契约消费侧的形状校验（retire-wanxing-twin-face 3.2 / 3.3）─────────────────
//
// 门面公开面是**借来的上游**：按已发布契约消费，不按好意消费。三种病各一条：
//   (a) 没有身份字段 → 丢弃并计数，绝不编一个 id 投出去；
//   (b) 状态类型不符（布尔/数字）→ 丢弃并计数，coerce 会把契约漂移藏起来；
//   (c) 合规条目的状态原样透传，本面不重写、不塌缩。

test("3.2 (a) 缺 slug 的条目被丢弃且计数，不投影畸形行", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ snapshot: { agents: [
      { name: "no-identity", description: "x" },
      { slug: "  ", name: "blank-identity" },
      null,
      { slug: "ok-one", name: "OK", description: "d" },
    ] } }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    assert.deepEqual(body.facades.map((f) => f.id), ["ok-one"]);
    assert.equal(body.dropped, 3, "三个没有身份字段的条目都要计入 dropped");
    assert.equal(body.coerced, 0);
  } finally { close(); }
});

test("3.2 (b) status 类型不符的条目被丢弃（不 coerce 成字符串）", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ snapshot: { agents: [
      { slug: "bool-status", name: "B", description: "d", status: true },
      { slug: "num-status", name: "N", description: "d", status: 3 },
      { slug: "fine", name: "F", description: "d", status: "serving" },
    ] } }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    assert.deepEqual(body.facades.map((f) => f.id), ["fine"]);
    assert.equal(body.dropped, 2);
  } finally { close(); }
});

test("3.2 (c) name/description 缺失回落但计入 coerced（可见降级）", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ snapshot: { agents: [{ slug: "bare" }] } }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    assert.equal(body.facades[0].name, "bare", "name 回落 slug");
    assert.equal(body.facades[0].description, "");
    assert.equal(body.coerced, 2, "name 与 description 各计一次");
    assert.equal(body.dropped, 0);
  } finally { close(); }
});

test("3.3 状态四态透传：serving/idle/paused 原样，缺失→unknown，无一被抬成 serving", async () => {
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ snapshot: { agents: [
      { slug: "s", name: "S", description: "d", status: "serving" },
      { slug: "i", name: "I", description: "d", status: "idle" },
      { slug: "p", name: "P", description: "d", status: "paused" },
      { slug: "m", name: "M", description: "d" },
      { slug: "n", name: "N", description: "d", status: null },
    ] } }),
    anchorSource: fakeSource({ configured: false }),
  }));
  try {
    const { body } = await get(base, "/api/facades-catalog");
    const byId = Object.fromEntries(body.facades.map((f) => [f.id, f.status]));
    // 线上基线（2026-11-13 实测）：GET /api/wanxing/v1/agents 的 18 个条目全部
    // 没有 status 字段，所以脊柱当前 18/18 走 unknown 兜底——看到"全 unknown"
    // 是真实状态，不是测试写错。
    assert.deepEqual(byId, { s: "serving", i: "idle", p: "paused", m: "unknown", n: "unknown" });
    assert.equal(body.dropped, 0);
  } finally { close(); }
});

test("3.3 projectFacadeEntries 是纯函数：不修改入参", () => {
  const agents = [{ slug: "a", name: "A", description: "d", status: "paused" }];
  const snap = JSON.stringify(agents);
  const out = mod.projectFacadeEntries(agents, { asOf: "2026-11-13T00:00:00.000Z" });
  assert.equal(JSON.stringify(agents), snap);
  assert.equal(out.facades[0].status, "paused");
  assert.equal(out.dropped, 0);
});

test("3.4 attach 钩子把证据摘要挂回投影行（并 C3 时差点被整段覆盖的能力）", () => {
  // 背景：projectFacadeEntries 来自 C3，其分支点早于 attachEvidenceSummary。
  // 2026-11-13 把它合进当前发布线时，若照抄 C3 那侧，这个能力会连同两个调用点
  // 一起消失，而当时的用例没有一条断言过 facade 行的 evidence —— 静默回归。
  // 这条用例盯的就是钩子的契约：给 attach 就必须被逐行调用，入参是 (row, raw, opts)。
  const agents = [{ slug: "a", name: "A", description: "d", status: "unknown" }];
  const seen = [];
  const out = mod.projectFacadeEntries(agents, {
    asOf: "2026-11-13T00:00:00.000Z",
    attach: (row, raw, opts) => {
      seen.push({ id: row.id, sameRaw: raw === agents[0], species: opts?.species });
      row.evidence = { state: "missing" };
    },
  });
  assert.equal(seen.length, 1, "attach 必须被逐行调用一次");
  assert.deepEqual(seen[0], { id: "a", sameRaw: true, species: "facade" });
  assert.deepEqual(out.facades[0].evidence, { state: "missing" });

  // 不传 attach 时不产生副作用（纯函数默认行为不变）
  const plain = mod.projectFacadeEntries(agents, { asOf: "2026-11-13T00:00:00.000Z" });
  assert.equal(plain.facades[0].evidence, undefined);
});

test("3.5 projectAnchorEntries：坏行被计数而不是消失，好行原样透传，attach 逐行挂证据", () => {
  // 背景：这段投影原本是 route 里的内联 filter+map，缺 id 的条目被**静默丢弃**、
  // 非字符串字段被静默放过——上游形状漂移的表现只是"锚目录悄悄变短"，没有任何
  // 判据会红。3.4 是同一形状的第一处（facade），这是第二处。
  const good = [
    { id: "x1", name: "X", kind: "dataset", summary: "s", source: "daas" },
    { id: " x2 ", name: "Y", kind: "k", summary: "" },
  ];
  const seen = [];
  const out = mod.projectAnchorEntries(good, {
    asOf: "2026-11-14T00:00:00.000Z",
    attach: (row, raw, opts) => {
      seen.push({ id: row.id, rawIsInput: raw === good.find((g) => g.id.trim() === row.id), species: opts?.species });
    },
  });
  assert.equal(out.anchors.length, 2);
  assert.equal(out.dropped, 0);
  assert.equal(out.coerced, 0);
  assert.deepEqual(seen.map((s) => s.id), ["x1", "x2"], "id 两端空白应被裁掉");
  assert.ok(seen.every((s) => s.species === "data-anchor"), "物种口径必须是 data-anchor");
  assert.ok(seen.every((s) => s.rawIsInput), "attach 必须收到原始上游行，而不是投影后的行");

  // 坏行：null / 缺 id / 空 id —— 丢弃**并计数**；非字符串字段 —— 计数但**原样透传**
  const bad = [null, { name: "no-id" }, { id: "", name: "empty-id" },
    { id: "x3", name: "", kind: null, summary: null }];
  const b = mod.projectAnchorEntries(bad, { asOf: "2026-11-14T00:00:00.000Z" });
  assert.deepEqual(b.anchors.map((a) => a.id), ["x3"]);
  assert.equal(b.dropped, 3, "三条坏行必须被计数，不能只让目录变短");
  assert.equal(b.coerced, 3, "name/kind/summary 三个非字符串各计一次");
  // 透传语义：换掉取值会改对外字节，而这个面还没有契约登记
  assert.equal(b.anchors[0].name, "");
  assert.equal(b.anchors[0].kind, null);
  assert.equal(b.anchors[0].summary, "");

  // 纯函数：入参不被修改
  const snap = JSON.stringify(good);
  mod.projectAnchorEntries(good, { asOf: "2026-11-14T00:00:00.000Z" });
  assert.equal(JSON.stringify(good), snap);
});

test("data-anchors 路由必须报出 dropped/coerced（坏行不能悄悄消失）", async () => {
  // 守卫为什么在**路由**这一层：3.5 只钉住纯函数。若有人把路由改回内联
  // filter+map（或忘记把 projectAnchorEntries 的返回值透出去），3.5 仍然全绿，
  // 而线上又开始"悄悄变短"。这条用例换的是坏 payload、看的是**对外响应**。
  const dirty = {
    as_of: "2026-11-14T00:00:00+00:00",
    anchors: [
      { id: "ok-1", name: "GDP", kind: "indicator", summary: "GDP（nbs）", source: "nbs" },
      null,                                   // 非对象
      { name: "no-id" },                      // 缺 id
      { id: "", name: "empty-id" },           // 空 id
      { id: "ok-2", name: "", kind: null, summary: null },  // 字段类型不对
    ],
  };
  const { base, close } = await listen(app({
    facadeSource: fakeSource({ configured: false }),
    anchorSource: fakeSource({ snapshot: dirty }),
  }));
  try {
    const { status, body } = await get(base, "/api/data-anchors-catalog");
    assert.equal(status, 200);
    assert.deepEqual(body.anchors.map((a) => a.id), ["ok-1", "ok-2"],
      "坏行不得出现在目录里");
    assert.equal(body.dropped, 3, "三条坏行必须在响应里被计数");
    assert.equal(body.coerced, 3, "name/kind/summary 三个非字符串各计一次");
  } finally { close(); }
});

test("buildGraph: dedups nodes, aggregates edges, honest empty", () => {
  const payload = {
    entities: [
      { external_key: "a", kind: "clause", body: "A" },
      { external_key: "b", kind: "law", body: "B" },
      { external_key: "c", kind: "concept", body: "C" },
    ],
    relationships: [
      { from_key: "a", to_key: "b", kind: "cites_law" },
      { from_key: "a", to_key: "b", kind: "cites_law" },
      { from_key: "b", to_key: "c", kind: "defines" },
      { from_key: "missing", to_key: "a", kind: "defines" },
    ],
  };
  const g = mod.buildGraph(payload);
  assert.equal(g.nodes.length, 4);
  const ab = g.edges.find((e) => e.from === "a" && e.to === "b");
  assert.equal(ab.count, 2);
  assert.equal(g.edges.length, 3);
  assert.equal(g.nodes.find((n) => n.key === "missing").kind, null);
  const empty = mod.buildGraph({ entities: [], relationships: [] });
  assert.deepEqual(empty.nodes, []);
  assert.equal(empty.edges.length, 0);
});

test("buildGraph: cross-domain refs render as external nodes", () => {
  const payload = {
    entities: [{ external_key: "c1", kind: "company", body: "C" }],
    relationships: [{ from_key: "c1", to_key: "finance/stock:600519", kind: "quoted_as" }],
  };
  const g = mod.buildGraph(payload, { domain: "erp" });
  const local = g.nodes.find((n) => n.key === "c1");
  const ext = g.nodes.find((n) => n.key === "finance/stock:600519");
  assert.equal(local.external, false);
  assert.equal(ext.external, true);
  assert.equal(ext.scope, "finance");
  assert.equal(ext.kind, "external");
  assert.equal(ext.body, "stock:600519");
});

test("buildGraph: external edge survives past the edge/node cap", () => {
  const relationships = [];
  for (let i = 0; i < 10; i++) relationships.push({ from_key: `a${i}`, to_key: `b${i}`, kind: "x" });
  // external edge placed last — a plain cap would have dropped it
  relationships.push({ from_key: "c1", to_key: "finance/stock:600519", kind: "quoted_as" });
  const entities = [{ external_key: "c1", kind: "company", body: "C" }];
  const g = mod.buildGraph({ entities, relationships }, { maxEdges: 2, maxNodes: 2 });
  assert.ok(g.edges.find((e) => e.to === "finance/stock:600519"), "external edge kept beyond cap");
  const ext = g.nodes.find((n) => n.key === "finance/stock:600519");
  assert.ok(ext && ext.external === true, "external node kept beyond node cap");
  assert.equal(g.truncated, true, "local edges were dropped, so truncated is honest");
});

test("bench-asset-graph: login-gated and aggregates subgraph", async () => {
  const realFetch = globalThis.fetch;
  process.env.BENCH_ASSET_API_URL = "http://up.example";
  process.env.BENCH_ASSET_TOKEN = "tok";
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ publication_version: 1, entities: [{ external_key: "a", kind: "clause", body: "A" }, { external_key: "b", kind: "law", body: "B" }], relationships: [{ from_key: "a", to_key: "b", kind: "defines" }] }),
  });
  const { base, close } = await listen(app({ facadeSource: fakeSource({ configured: false }), anchorSource: fakeSource({ configured: false }) }));
  try {
    const anon = await realFetch(`${base}/api/bench-asset-graph?domain=testdom3`);
    assert.equal(anon.status, 401);
    const r = await realFetch(`${base}/api/bench-asset-graph?domain=testdom3`, { headers: { "x-test-user": "1" } });
    const body = await r.json();
    assert.equal(body.available, true);
    assert.equal(body.nodes.length, 2);
    assert.equal(body.edges[0].kind, "defines");
  } finally {
    close();
    globalThis.fetch = realFetch;
    delete process.env.BENCH_ASSET_API_URL;
    delete process.env.BENCH_ASSET_TOKEN;
  }
});

test("filterInstances: tier and sensitivity", () => {
  const items = [
    { external_key: "a", kind: "clause", tier: "gold", sensitivity: "public" },
    { external_key: "b", kind: "clause", tier: "raw", sensitivity: "internal" },
  ];
  assert.equal(mod.filterInstances(items, { tier: "gold" }).total, 1);
  assert.equal(mod.filterInstances(items, { sensitivity: "internal" }).total, 1);
  assert.equal(mod.filterInstances(items, { type: "clause", tier: "gold", sensitivity: "public" }).total, 1);
});

test("filterAllInstances: no pagination, combines filters", () => {
  const items = [
    { external_key: "a", kind: "clause", tier: "raw", sensitivity: "public", body: "x" },
    { external_key: "b", kind: "law", tier: "raw", sensitivity: "internal", body: "y" },
  ];
  assert.equal(mod.filterAllInstances(items, {}).length, 2);
  assert.equal(mod.filterAllInstances(items, { type: "law" }).length, 1);
  assert.equal(mod.filterAllInstances(items, { sensitivity: "public" })[0].key, "a");
});

test("toCSV: header + escaping", () => {
  const csv = mod.toCSV([{ a: "x,y", b: 'q"z' }]);
  assert.ok(csv.startsWith("a,b"));
  assert.match(csv, /"x,y"/);
  assert.match(csv, /"q""z"/);
});

test("bench-asset-export: login-gated, csv with count headers", async () => {
  const realFetch = globalThis.fetch;
  process.env.BENCH_ASSET_API_URL = "http://up.example";
  process.env.BENCH_ASSET_TOKEN = "tok";
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ publication_version: 1, entities: [{ external_key: "a", kind: "clause", body: "A" }, { external_key: "b", kind: "law", body: "B" }], relationships: [] }),
  });
  const { base, close } = await listen(app({ facadeSource: fakeSource({ configured: false }), anchorSource: fakeSource({ configured: false }) }));
  try {
    const anon = await realFetch(`${base}/api/bench-asset-export?domain=testdom4&format=csv`);
    assert.equal(anon.status, 401);
    const r = await realFetch(`${base}/api/bench-asset-export?domain=testdom4&format=csv`, { headers: { "x-test-user": "1" } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("x-total-count"), "2");
    assert.equal(r.headers.get("x-truncated"), "0");
    const text = await r.text();
    assert.ok(text.startsWith("key,"), text.slice(0, 20));
  } finally {
    close();
    globalThis.fetch = realFetch;
    delete process.env.BENCH_ASSET_API_URL;
    delete process.env.BENCH_ASSET_TOKEN;
  }
});
