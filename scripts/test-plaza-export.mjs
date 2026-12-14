// plaza-export gate tests (add-agent-materials-plaza v2): the six-lint, the
// annotation shape gate, the per-source count reconciliation gates, species
// pages, and the slug/address stability contract — driven on fixtures, no
// network.
//
// Run: node --test scripts/test-plaza-export.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  admissionPredicate,
  annotatePack,
  annotateSkill,
  annotateMcp,
  annotateFacade,
  annotateDataAnchor,
  buildCatalog,
  buildInfrastructurePage,
  buildCapabilityDomainsMarkdown,
  buildLlmsTxt,
  loadCapabilityDomains,
  buildMaterialPages,
  lintAiReadable,
  lintAnnotationShape,
  materialSlug,
  speciesSlug,
  runExport,
  privateSiteBaseViolation,
  loadBlueprintSources,
  buildBlueprintMaterials,
  blueprintGateViolations,
} from "./plaza-export.mjs";
import { createStubServer } from "./fixtures/stub-catalog-server.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const genAt = "2026-11-03";
const mkPack = (id, over = {}) => ({
  id,
  name: `Pack ${id}`,
  description: `Material ${id}: a versioned bundle of skills, MCP references, and personas.`,
  category: "demo",
  featured: false,
  official: false,
  badge: null,
  visibility: "public",
  ...over,
});

const mkFixture = () => {
  const packs = [
    mkPack("alpha-suite", { featured: true, official: true, manifest: { skills: [{ name: "alpha-skill", description: "bundled skill" }], mcpServers: [{ registryName: "eco-mcp-fetch" }] } }),
    mkPack("beta-facade", { badge: "facade", category: "company" }),
    mkPack("gamma-private", { category: null, featured: false, visibility: "private" }), // fails the predicate: not visible, not curation
  ];
  const listingsByLocale = Object.fromEntries(
    ["zh-CN", "en", "es", "fr", "ja"].map((l) => [
      l,
      l === "en" ? packs : packs.map((p) => ({ ...p, name: `${p.name} (${l})`, description: `${p.description} [${l}]` })),
    ]),
  );
  const skills = [
    { name: "contract-review", displayName: "contract-review", description: "中文合同审查:风险维度系统审查商事合同条款", tags: ["法律"], version: "1.0.0", repositoryUrl: null },
    { name: "financial-statement-analysis", description: "上市公司财报分析:三表联动+比率分析", tags: ["金融"] },
  ];
  const mcpZh = [
    { name: "eco-mcp-fetch", displayName: "eco-mcp-fetch", description: "Fetch content from any URL — no configuration needed", endpoint: "https://mcp.example/eco-mcp-fetch/mcp", requiredGroups: [],
      annotation: { name: "网页抓取（托管版）", summary: "托管在平台上的网页抓取：取回指定网址内容并转成可读文本。", whenToUse: "不想在本机装进程时。", source: "finddata-supply-annotations" } },
    { name: "fd-daas-mcp", displayName: "fd-daas-mcp", description: "FindData data MCP: macro and financial real sources", endpoint: "https://mcp.example/fd-daas-mcp/mcp", requiredGroups: [] },
  ];
  const mcpEn = mcpZh.map((s) => s.name === "eco-mcp-fetch"
    ? { ...s, annotation: { name: "Web fetch (hosted)", summary: "Hosted web fetch: retrieve a URL's content.", whenToUse: "When you want page content without installing anything.", source: "finddata-supply-annotations" } }
    : s);
  return {
    listingsByLocale,
    skills,
    mcpServers: mcpZh,
    mcpByLocale: { "zh-CN": mcpZh, en: mcpEn },
    mcpDepths: {
      "eco-mcp-fetch": { name: "eco-mcp-fetch", tools: [{ name: "fetch", description: "Fetches a URL" }], toolCount: 1, license: "MIT", providerOrganization: "modelcontextprotocol", tags: [] },
      "fd-daas-mcp": { name: "fd-daas-mcp", tools: [{ name: "macro_query", description: "Query macro series" }, { name: "stock_query", description: "Query stock series" }], toolCount: 2, license: null, providerOrganization: "FindData", tags: ["数据"] },
    },
    marketplaceCount: 2,
    // The dynamic manifest face, relative sources and all — the export must
    // rewrite each `source` to an absolute URL in the static copy.
    marketplace: {
      name: "facet",
      plugins: [
        { name: "alpha-suite", source: "./packs/alpha-suite/v1.0.0", version: "1.0.0", description: "alpha" },
        { name: "beta-facade", source: "./packs/beta-facade/v1.0.0", version: "1.0.0", description: "beta" },
      ],
    },
  };
};

const listFromFixture = (fx) => fx.listingsByLocale;

test("admission predicate is visibility, not curation; whitelist replaces", () => {
  // Curation must NOT gate admission (pack-marketplace spec: presentation-level only).
  assert.equal(admissionPredicate(mkPack("a", { category: null, featured: false })), true,
    "uncategorised + unfeatured + public is still admitted");
  assert.equal(admissionPredicate(mkPack("a", { category: "x", featured: true })), true);
  // Curation cannot admit what visibility excludes.
  assert.equal(admissionPredicate(mkPack("a", { category: "x", featured: true, visibility: "private" })), false,
    "curation must not override visibility");
  assert.equal(admissionPredicate(mkPack("a", { unlisted: true })), false);
  assert.equal(admissionPredicate(mkPack("a", { visibility: "private" })), false);
  // Missing visibility means public (the market's own default).
  assert.equal(admissionPredicate({ id: "bare" }), true);
  // An explicit whitelist replaces the rule entirely.
  assert.equal(admissionPredicate(mkPack("a", { visibility: "private" }), ["a"]), true);
  assert.equal(admissionPredicate(mkPack("a"), ["other"]), false);
});

test("slug is species-namespaced and stable across content updates", () => {
  assert.equal(materialSlug("Alpha_Suite 2"), "pack-alpha-suite-2");
  assert.equal(speciesSlug("skill", "contract-review"), "skill-contract-review");
  assert.equal(speciesSlug("mcp", "eco-mcp-fetch"), "mcp-eco-mcp-fetch");
  // stability: the same species+id always maps to the same slug
  assert.equal(speciesSlug("skill", "x"), speciesSlug("skill", "x"));
  // no cross-registry collision: same id in different species → different pages
  assert.notEqual(speciesSlug("pack", "fetch"), speciesSlug("mcp", "fetch"));
});

test("un-annotated skills carry the source verbatim in all five slots, never a fabricated translation", () => {
  const fx = mkFixture();
  const m = annotateSkill(fx.skills[0], genAt, "fixture://skills-catalog"); // no skillsByLocale → no annotation
  assert.equal(m.category, "skill");
  for (const l of ["zh-CN", "en", "es", "fr", "ja"]) {
    assert.equal(m.human[l].summary, fx.skills[0].description, `${l} carries the source verbatim (no fabricated translation)`);
  }
  assert.equal(m.provenance.source, "fixture://skills-catalog");
  assert.ok(m.whenToUse.includes("法律"), "tags inform whenToUse");
});

test("skill annotations: per-locale slots render the curated track, canonical rides en", () => {
  const fx = mkFixture();
  const sk = fx.skills[0];
  const row = (name, description) => ({ name: sk.name, annotation: { name, summary: description } });
  const skillsByLocale = {
    "zh-CN": [row("合同审查", "中文合同审查:风险维度系统审查商事合同条款")],
    en: [row("Contract review", "Contract review in Chinese: systematic risk review of commercial clauses.")],
    es: [row("Revisión de contratos", "Revisión de contratos en chino.")],
    fr: [row("Relecture de contrats", "Relecture de contrats en chinois.")],
    ja: [row("契約審査", "中国語契約審査：商務契約条項の体系的なレビュー。")],
  };
  const m = annotateSkill(sk, genAt, "fixture://skills-catalog", skillsByLocale);
  assert.equal(m.human["zh-CN"].summary, skillsByLocale["zh-CN"][0].annotation.summary);
  assert.equal(m.human.en.summary, skillsByLocale.en[0].annotation.summary);
  assert.equal(m.human.fr.summary, skillsByLocale.fr[0].annotation.summary);
  assert.equal(m.canonical.brief, skillsByLocale.en[0].annotation.summary, "canonical rides the en annotation");
  // Distinctness is the whole point: slots are not byte-identical.
  const distinct = new Set(["zh-CN", "en", "es", "fr", "ja"].map((l) => m.human[l].summary));
  assert.equal(distinct.size, 5, "five distinct locale summaries");
});

test("skill annotations: a locale absent from the face falls back to source text", () => {
  const fx = mkFixture();
  const sk = fx.skills[0];
  // Only zh carries an annotation; en is un-annotated → its slot returns source.
  const skillsByLocale = { "zh-CN": [{ name: sk.name, annotation: { name: "合同审查", summary: "中文" } }], en: [{ name: sk.name }] };
  const m = annotateSkill(sk, genAt, "fixture://skills-catalog", skillsByLocale);
  assert.equal(m.human["zh-CN"].summary, "中文");
  assert.equal(m.human.en.summary, sk.description, "un-annotated locale falls back to the source, never a fabricated translation");
});

test("MCP annotation projects per locale and the tool surface rides the entry", () => {
  const fx = mkFixture();
  const pick = (loc) => fx.mcpByLocale[loc].find((s) => s.name === "eco-mcp-fetch");
  const m = annotateMcp(
    Object.fromEntries(["zh-CN", "en"].map((l) => [l, pick(l)])),
    fx.mcpDepths["eco-mcp-fetch"],
    genAt,
    "fixture://mcp-catalog",
  );
  assert.equal(m.category, "mcp");
  assert.equal(m.human["zh-CN"].name, "网页抓取（托管版）");
  assert.equal(m.human.en.name, "Web fetch (hosted)");
  assert.equal(m.toolCount, 1);
  assert.equal(m.license, "MIT");
  assert.deepEqual(m.tools.map((t) => t.name), ["fetch"]);
  assert.ok(m.endpoint);
});

test("pack contents enumerate the manifest's own skills and MCP references", () => {
  const fx = mkFixture();
  const listings = listFromFixture(fx);
  for (const p of listings["zh-CN"]) {
    if (p.id === "alpha-suite") p.contents = { skills: [{ name: "alpha-skill", description: "bundled skill" }], mcpServers: [{ registryName: "eco-mcp-fetch" }] };
  }
  const materials = annotatePack(listings, genAt, "fixture://facet");
  const alpha = materials.find((m) => m.id === "alpha-suite");
  assert.deepEqual(alpha.contents.skills, [{ name: "alpha-skill", description: "bundled skill" }]);
  assert.deepEqual(alpha.contents.mcpServers, [{ registryName: "eco-mcp-fetch" }]);
});

test("annotation shape gate: complete entries pass, missing provenance/category red", () => {
  const fx = mkFixture();
  const materials = [
    ...annotatePack(listFromFixture(fx), genAt, "fixture://facet"),
    ...fx.skills.map((s) => annotateSkill(s, genAt, "fixture://skills-catalog")),
    ...fx.mcpServers.map((s) => annotateMcp({ "zh-CN": s }, fx.mcpDepths[s.name], genAt, "fixture://mcp-catalog")),
  ];
  assert.equal(materials.length, 6, "2 packs (predicate) + 2 skills + 2 mcp");
  assert.deepEqual(lintAnnotationShape(materials), [], "complete entries pass G2");
  const broken = structuredClone(materials);
  delete broken[0].provenance.updatedAt;
  assert.ok(lintAnnotationShape(broken).some((v) => v.includes("provenance")), "G2 catches missing provenance");
  broken[0].provenance = { source: "x", updatedAt: genAt };
  broken[0].category = "fleet";
  assert.ok(lintAnnotationShape(broken).some((v) => v.includes("closed enum")), "G2 catches enum escape");
});

test("ai_readable lint: cold-read applies to ALL species pages, table on infrastructure", () => {
  const fx = mkFixture();
  const materials = [
    ...annotatePack(listFromFixture(fx), genAt, "fixture://facet"),
    ...fx.skills.map((s) => annotateSkill(s, genAt, "fixture://skills-catalog")),
    ...fx.mcpServers.map((s) => annotateMcp({ "zh-CN": s }, fx.mcpDepths[s.name], genAt, "fixture://mcp-catalog")),
  ];
  const pages = [...buildMaterialPages(materials, "https://x", genAt), buildInfrastructurePage(genAt, "https://x")];
  assert.deepEqual(lintAiReadable(pages), [], "well-formed pages of every species pass G3");
  const bad = structuredClone(pages);
  bad.find((p) => p.name.includes("skill-")).content = bad.find((p) => p.name.includes("skill-")).content.replace(/## How to obtain/, "## Usage");
  assert.ok(lintAiReadable(bad).some((v) => v.includes("cold-read")), "skill page without obtain section red");
});

test("species pages embed their specifics: mcp tools, skill obtain, pack contents", () => {
  const fx = mkFixture();
  const materials = [
    ...annotatePack(listFromFixture(fx), genAt, "fixture://facet"),
    ...fx.skills.map((s) => annotateSkill(s, genAt, "fixture://skills-catalog")),
    ...fx.mcpServers.map((s) => annotateMcp({ "zh-CN": s }, fx.mcpDepths[s.name], genAt, "fixture://mcp-catalog")),
  ];
  const pages = buildMaterialPages(materials, "https://x", genAt);
  const mcpPage = pages.find((p) => p.name.includes("mcp-eco-mcp-fetch"));
  assert.ok(mcpPage.content.includes("fetch"), "tool name on the page");
  assert.ok(/Public tools: 1/.test(mcpPage.content), "toolCount on the page");
  assert.ok(mcpPage.content.includes("Extensions → MCP"), "mcp obtain = connect path");
  const skillPage = pages.find((p) => p.name.includes("skill-contract-review"));
  assert.ok(skillPage.content.includes("Extensions → Skills"), "skill obtain = extensions face");
  const packPage = pages.find((p) => p.name.includes("pack-alpha-suite"));
  assert.ok(packPage.content.includes("## What it contains"), "pack page enumerates contents");
  assert.ok(packPage.content.includes("alpha-skill"), "bundled skill named");
  assert.ok(packPage.content.includes("eco-mcp-fetch"), "mcp reference named");
});

test("count reconciliation gate: any species mismatch red, zero artifacts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-export-"));
  const fixture = path.join(dir, "fixture.json");
  const fx = mkFixture();
  fx.skills = [...fx.skills, { description: "malformed registry entry without a name — annotator skips it, G1 must see the drop", tags: [] }];
  fs.writeFileSync(fixture, JSON.stringify(fx));
  await assert.rejects(
    () => runExport({ fixture, outDir: path.join(dir, "gen") }),
    (err) => err.message.includes("G1 skills"),
  );
  assert.equal(fs.existsSync(path.join(dir, "gen", "catalog.json")), false, "zero artifacts on red");
});

test("投影丢行必须让导出变红——dropped/coerced 不能只有供方报、没人读", async () => {
  // 供方（facet）从 2026-11-14 起在 /api/{facades,data-anchors}-catalog 回
  // dropped/coerced。导出侧的 exported==source 校验比的是「收到的那份」跟它
  // 自己，投影已经丢掉的行在那一比里**天然不可见** —— 所以这里必须单独读计数，
  // 否则上游形状一漂移，广场就只是悄悄变短。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-loss-"));

  async function runWith(patch, outName) {
    const fx = mkFixture();
    Object.assign(fx, patch);
    const fixture = path.join(dir, `${outName}.json`);
    fs.writeFileSync(fixture, JSON.stringify(fx));
    return { run: () => runExport({ fixture, outDir: path.join(dir, outName) }), outDir: path.join(dir, outName) };
  }

  // 1) dropped>0 → 红，且消息点名数量与端点
  {
    const { run } = await runWith({ anchorProjection: { dropped: 2, coerced: 0 } }, "dropped");
    await assert.rejects(run, (err) => /G1 data-anchors: .*dropped 2 upstream row/.test(err.message));
  }

  // 2) coerced>0 → 红（字段非字符串 ⇒ 发布出去是空字段）
  {
    const { run } = await runWith({ facadeProjection: { dropped: 0, coerced: 3 } }, "coerced");
    await assert.rejects(run, (err) => /G1 facades: .*coerced 3 row/.test(err.message));
  }

  // 3) 全零 → 不红（证明判据不是「有键就红」）
  {
    const { run, outDir } = await runWith({ anchorProjection: { dropped: 0, coerced: 0 }, facadeProjection: { dropped: 0, coerced: 0 } }, "zero");
    await run();
    assert.ok(fs.existsSync(path.join(outDir, "catalog.json")), "全零时正常出产物");
  }

  // 4) 计数缺失（老片供方）→ 不红，不把「未报告」当成「有丢行」
  {
    const { run, outDir } = await runWith({}, "absent");
    await run();
    assert.ok(fs.existsSync(path.join(outDir, "catalog.json")), "计数缺失时照旧出产物");
  }
});

test("网络路径同样读投影计数——供方真回 dropped 时导出必须红（防接线写错）", async () => {
  // 夹具路径证明的是「规则对」，证明不了「接线对」：把 response.dropped 写错成
  // 别的字段名，夹具用例照样全绿。这里起一个真 HTTP 桩，走 runFresh 的真实抓取
  // 路径，只断言一件事——供方报 dropped=2，导出就红且消息点名端点。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-loss-net-"));
  const stub = createStubServer({ dropped: 2 });
  const base = await stub.listen();
  try {
    await assert.rejects(
      () => runExport({ base, outDir: path.join(dir, "gen") }),
      (err) => /G1 data-anchors: \/api\/data-anchors-catalog dropped 2 upstream row/.test(err.message),
    );
    assert.equal(fs.existsSync(path.join(dir, "gen", "catalog.json")), false, "红时零产物");
  } finally {
    await stub.close();
  }

  // 对照：同一桩、计数为零 → 正常出产物（证明不是「打到本地就红」）
  const clean = createStubServer({ dropped: 0, coerced: 0 });
  const cleanBase = await clean.listen();
  try {
    const r = await runExport({ base: cleanBase, outDir: path.join(dir, "green") });
    assert.ok(r.counts, "零计数时导出照常完成");
    assert.ok(fs.existsSync(path.join(dir, "green", "catalog.json")));
  } finally {
    await clean.close();
  }
});

test("a species source absent marks the generation stale — never false-fresh 0", async () => {
  // Boot-race: /api/facades-catalog answers source_absent:true before the 万星
  // feed lands. That run must not publish "0 facades, stale:false" as fresh.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-absent-"));
  const absent = createStubServer({ facadeAbsent: true });
  const absentBase = await absent.listen();
  try {
    const r = await runExport({ base: absentBase, outDir: path.join(dir, "absent") });
    assert.equal(r.stale, true, "absent source must be stale");
    const counts = JSON.parse(fs.readFileSync(path.join(dir, "absent", "counts.json"), "utf8"));
    assert.equal(counts.stale, true, "counts.json must carry stale:true");
  } finally {
    await absent.close();
  }
  // 对照：源在但为空 → 不是 stale（空集是诚实的，缺席才不是）。
  const clean = createStubServer();
  const cleanBase = await clean.listen();
  try {
    const r2 = await runExport({ base: cleanBase, outDir: path.join(dir, "clean") });
    assert.equal(r2.stale, false, "empty-but-present source is fresh");
  } finally {
    await clean.close();
  }
});

test("published URLs use the public site base, never the catalog loopback", async () => {
  // The in-service exporter FETCHES from FACET_SELF_BASE_URL=http://127.0.0.1:3200.
  // That base must never leak into the published face: on 2026-12-04 the live
  // snapshot.json carried "source": "http://127.0.0.1:3200" and every static
  // plugin source pointed at the pod's own loopback.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-base-"));
  const fixture = path.join(dir, "fixture.json");
  fs.writeFileSync(fixture, JSON.stringify(mkFixture()));
  const siteBase = "https://agent.finddatatech.cloud";
  await runExport({ fixture, base: "http://127.0.0.1:3200", siteBase, outDir: path.join(dir, "gen") });
  const snap = JSON.parse(fs.readFileSync(path.join(dir, "gen", "snapshot.json"), "utf8"));
  assert.equal(snap.source, siteBase, "snapshot.source is the published base");
  const mp = JSON.parse(fs.readFileSync(path.join(dir, "gen", "marketplace.json"), "utf8"));
  for (const p of mp.plugins) {
    assert.ok(p.source.startsWith(`${siteBase}/api/marketplace/packs/`), `source uses siteBase: ${p.source}`);
    assert.doesNotMatch(p.source, /127\.0\.0\.1|localhost/, `source must not be loopback: ${p.source}`);
  }
});

test("negative self-proof: a loopback published base turns the export red", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-base-red-"));
  const fixture = path.join(dir, "fixture.json");
  fs.writeFileSync(fixture, JSON.stringify(mkFixture()));
  await assert.rejects(
    () => runExport({ fixture, base: "http://127.0.0.1:3200", siteBase: "http://127.0.0.1:3200", outDir: path.join(dir, "gen") }),
    (err) => /G1 source: siteBase .*loopback/.test(err.message),
  );
  assert.equal(fs.existsSync(path.join(dir, "gen", "snapshot.json")), false, "red run writes no face");
});

test("the published-base gate rejects every unreachable host shape, and passes a public one", () => {
  const bad = [
    "http://127.0.0.1:3200",
    "http://127.0.0.2:3200",
    "http://localhost:3200",
    "http://localhost.:3200",
    "http://facet:3200", // cluster short name — the likeliest misconfiguration
    "http://facet.default.svc:3200",
    "http://facet.default.svc.cluster.local",
    "http://facet.local",
    "http://10.1.2.3",
    "http://192.168.1.10",
    "http://172.20.0.1",
    "http://169.254.1.1",
    "http://[::1]:3200",
    "http://[fd00::1]:3200",
    "http://[fe80::1]:3200",
    "http://[::ffff:127.0.0.1]:3200",
    "not a url",
  ];
  for (const base of bad) assert.ok(privateSiteBaseViolation(base), `${base} must be rejected`);
  for (const base of ["https://facet.finddatatech.cloud", "https://agent.finddatatech.cloud", "https://example.com:443"]) {
    assert.equal(privateSiteBaseViolation(base), null, `${base} must pass`);
  }
});

test("a lost marketplace manifest fails the run; stale replay keeps the old face", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-mp-"));
  // Green run first so there is a previous generation to replay.
  const clean = createStubServer();
  const cleanBase = await clean.listen();
  try {
    await runExport({ base: cleanBase, siteBase: "https://agent.finddatatech.cloud", outDir: path.join(dir, "gen") });
  } finally {
    await clean.close();
  }
  assert.ok(fs.existsSync(path.join(dir, "gen", "marketplace.json")), "green run writes the face");
  // Seed the on-disk face with the pre-fix pollution the incident left behind:
  // a loopback absolute source. The stale replay must heal it, not copy it.
  fs.writeFileSync(path.join(dir, "gen", "marketplace.json"), JSON.stringify({
    name: "facet",
    plugins: [
      { name: "poisoned", source: "http://127.0.0.1:3200/api/marketplace/packs/poisoned/v1", version: "1" },
      { name: "relative", source: "./packs/relative/v1", version: "1" },
    ],
  }));

  const broken = createStubServer({ marketplaceFail: true });
  const brokenBase = await broken.listen();
  try {
    await assert.rejects(
      () => runExport({ base: brokenBase, outDir: path.join(dir, "hard") }),
      (err) => /marketplace\.json fetch failed/.test(err.message),
    );
    assert.equal(fs.existsSync(path.join(dir, "hard", "catalog.json")), false, "hard failure publishes nothing");

    const r = await runExport({
      base: brokenBase,
      siteBase: "https://agent.finddatatech.cloud",
      outDir: path.join(dir, "stale"),
      allowStale: true,
      previousCatalog: path.join(dir, "gen", "catalog.json"),
    });
    assert.equal(r.stale, true);
    const carried = JSON.parse(fs.readFileSync(path.join(dir, "stale", "marketplace.json"), "utf8"));
    assert.equal(carried.plugins.length, 2, "stale replay carries every plugin");
    for (const p of carried.plugins) {
      assert.ok(p.source.startsWith("https://agent.finddatatech.cloud/api/marketplace/packs/"), `stale face healed onto siteBase: ${p.source}`);
      assert.doesNotMatch(p.source, /127\.0\.0\.1|localhost/, `stale face must not republish loopback: ${p.source}`);
    }

    // The stale branch runs the same published-base gate: a loopback siteBase
    // must not launder a face through the outage path.
    await assert.rejects(
      () => runExport({
        base: brokenBase,
        siteBase: "http://127.0.0.1:3200",
        outDir: path.join(dir, "stale-red"),
        allowStale: true,
        previousCatalog: path.join(dir, "gen", "catalog.json"),
      }),
      (err) => /G1 source: siteBase .*loopback/.test(err.message),
    );
    assert.equal(fs.existsSync(path.join(dir, "stale-red", "marketplace.json")), false, "red stale run publishes no face");
  } finally {
    await broken.close();
  }
});

test("full export on green fixture writes all artifact kinds with three species", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-export-"));
  const fixture = path.join(dir, "fixture.json");
  const fx = mkFixture();
  // 本测只锁材料物种的产物形状；蓝图三源显式缺席（`blueprint: null` = D4 退化），
  // 三新物种的落地由后面的 blueprint 专项测覆盖。
  fx.blueprint = null;
  fs.writeFileSync(fixture, JSON.stringify(fx));
  const r = await runExport({ fixture, outDir: path.join(dir, "gen") });
  assert.deepEqual(r.counts, { packs: 2, skills: 2, mcpServers: 2, facades: 0, officialData: 0, components: 0, domains: 0, capabilities: 0, tools: 3 });
  for (const f of ["snapshot.json", "catalog.json", "marketplace.json", "llms.txt", "llms-full.txt", "infrastructure.md", "counts.json", "skills-snapshot.json"]) {
    assert.ok(fs.existsSync(path.join(dir, "gen", f)), `${f} written`);
  }
  const mp = JSON.parse(fs.readFileSync(path.join(dir, "gen", "marketplace.json"), "utf8"));
  assert.equal(mp.plugins.length, 2, "static marketplace carries every plugin");
  for (const p of mp.plugins) {
    assert.doesNotMatch(p.source, /^\.\//, `plugin source must not stay relative: ${p.source}`);
    assert.match(p.source, /^https?:\/\/.+\.cloud\/api\/marketplace\/packs\//, "source resolves to an absolute plugin URL");
  }
  assert.ok(fs.existsSync(path.join(dir, "gen", "materials", "skill-contract-review.md")));
  assert.ok(fs.existsSync(path.join(dir, "gen", "materials", "mcp-eco-mcp-fetch.md")));
  const cat = JSON.parse(fs.readFileSync(path.join(dir, "gen", "catalog.json"), "utf8"));
  assert.equal(cat.schema, "yizuo-agent-materials-plaza/catalog@2");
  assert.equal(cat.count, 6);
  const llms = fs.readFileSync(path.join(dir, "gen", "llms.txt"), "utf8");
  assert.ok(llms.includes("## Skills (2)"), "skills section in the index");
  assert.ok(llms.includes("## MCP servers (2 — 3 public tools embedded across their pages)"), "mcp section with tool total");
});

// ── machine surfaces speak per-species counts (fix-supply-machine-faces 3.x) ─
//
// 机器面上的计数必须按物种逐项报，且 llms.txt 与 catalog.json 同一口径、
// 同一生成时间。跨物种合称（旧头的「577 agents = pack+facade+official-data」）
// 一律不许再出现——AI 客户端按那个数字对账会永远对不上。
test("llms.txt reports every species separately and no merged total", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-counts-"));
  const fixture = path.join(dir, "fixture.json");
  const fx = mkFixture();
  fx.facades = [mkFacade("law-assistant")];
  fx.dataAnchors = [mkAnchor("gdp")];
  fs.writeFileSync(fixture, JSON.stringify(fx));

  const r = await runExport({ fixture, outDir: path.join(dir, "gen") });
  const llms = fs.readFileSync(path.join(dir, "gen", "llms.txt"), "utf8");
  const cat = JSON.parse(fs.readFileSync(path.join(dir, "gen", "catalog.json"), "utf8"));

  // 五物种各报各的
  assert.ok(llms.includes(`${r.counts.packs} packs`), "pack count named");
  assert.ok(llms.includes(`${r.counts.skills} skills`), "skill count named");
  assert.ok(llms.includes(`${r.counts.mcpServers} MCP servers`), "mcp count named");
  assert.ok(llms.includes(`${r.counts.facades} facades`), "facade count named");
  assert.ok(llms.includes(`${r.counts.officialData} official data anchors`), "official-data count named");

  // 不许出现跨物种合称
  assert.equal(/\b\d+ agents\b/.test(llms), false, "no merged 'agents' total on the machine surface");
  assert.equal(llms.includes("## Agents ("), false, "no merged Agents section");

  // catalog 的 per-species 计数与 llms 同源
  const byCat = cat.materials.reduce((a, m) => { a[m.category] = (a[m.category] ?? 0) + 1; return a; }, {});
  assert.equal(cat.counts.packs, byCat.pack ?? 0);
  assert.equal(cat.counts.skills, byCat.skill ?? 0);
  assert.equal(cat.counts.mcpServers, byCat.mcp ?? 0);
  assert.equal(cat.counts.facades, byCat.facade ?? 0);
  assert.equal(cat.counts.officialData, byCat["official-data"] ?? 0);

  // 同一生成时间：机器面两处逐字节相等
  const stamp = cat.generatedAt;
  assert.ok(stamp, "catalog carries generatedAt");
  assert.ok(llms.includes(`As of: ${stamp}`), "llms.txt carries the same generation timestamp");

  // 机器面自指的地址是根路径（发布脚本把三份导出物拷到站点根）
  assert.ok(llms.includes("/catalog.json"), "catalog link uses the root path");
});

// ── five species (add-supply-catalog-unification): facade + data-anchor ─────

const mkFacade = (id, over = {}) => ({
  id,
  name: `Facade ${id}`,
  description: `A deployed agent service ${id}.`,
  status: "unknown",
  deployment: null,
  tags: [],
  annotation: {
    canonical: { brief: `A deployed agent service ${id}.` },
    human: { zh: { name: `分身 ${id}`, summary: `已部署的智能体服务 ${id}。` }, en: { name: `Facade ${id}`, summary: `A deployed agent service ${id}.` }, ja: { name: `分身 ${id}`, summary: `已部署的智能体服务 ${id}。` }, es: { name: `分身 ${id}`, summary: `已部署的智能体服务 ${id}。` }, fr: { name: `分身 ${id}`, summary: `已部署的智能体服务 ${id}。` } },
    whenToUse: "Talk to a running service.",
    provenance: { source: "wanxing-facade", updatedAt: genAt },
  },
  ...over,
});

const mkAnchor = (id, over = {}) => ({
  id,
  name: `Indicator ${id}`,
  kind: "indicator",
  summary: `GDP series ${id}`,
  source: "nbs",
  annotation: {
    canonical: { brief: `GDP series ${id}` },
    human: { zh: { name: `指标 ${id}`, summary: `GDP 序列 ${id}` }, en: { name: `Indicator ${id}`, summary: `GDP series ${id}` }, ja: { name: `指标 ${id}`, summary: `GDP 序列 ${id}` }, es: { name: `指标 ${id}`, summary: `GDP 序列 ${id}` }, fr: { name: `指标 ${id}`, summary: `GDP 序列 ${id}` } },
    whenToUse: "Reference a macro indicator.",
    provenance: { source: "daas-catalog", updatedAt: genAt },
  },
  ...over,
});

test("badge-derived pack is no longer a facade species (category stays pack)", () => {
  const fx = mkFixture();
  const packs = annotatePack(listFromFixture(fx), genAt, "fixture://facet");
  const beta = packs.find((p) => p.id === "beta-facade");
  assert.equal(beta.category, "pack", "facade badge no longer derives the species");
  assert.equal(beta.badges.facade, true, "the display badge still rides the pack");
});

test("facade annotator: honest unknown status, deployment provenance, lint-clean", () => {
  const m = annotateFacade(mkFacade("law-assistant", { status: "running", deployment: { packId: "law-bench", agentId: "assistant", deployedAt: 1 } }), genAt, "fixture://facades-catalog");
  assert.equal(m.category, "facade");
  assert.equal(m.status, "running");
  assert.equal(m.deployment.packId, "law-bench");
  assert.equal(m.provenance.source, "wanxing-facade");
  assert.deepEqual(lintAnnotationShape([m]), []);
  // status absent → explicit unknown, never a defaulted healthy
  const noStatus = annotateFacade({ id: "x", name: "X", description: "d" }, genAt, "fixture://facades-catalog");
  assert.equal(noStatus.status, "unknown");
});

test("data-anchor annotator: DAAS provenance, lint-clean", () => {
  const m = annotateDataAnchor(mkAnchor("gdp"), genAt, "fixture://data-anchors-catalog");
  assert.equal(m.category, "official-data");
  assert.equal(m.provenance.source, "daas-catalog");
  assert.equal(m.anchorKind, "indicator");
  assert.deepEqual(lintAnnotationShape([m]), []);
});

test("data-anchor kind survives the catalog projection so the fold is possible", () => {
  // buildCatalog's materials.map is a destructure whitelist — a field the
  // annotator produced but the whitelist omits is silently dropped. anchorKind
  // / anchorSource must reach catalog.json, or no consumer can layer by kind.
  const ind = annotateDataAnchor(mkAnchor("gdp", { kind: "indicator" }), genAt, "fixture://data-anchors-catalog");
  const src = annotateDataAnchor(
    { id: "ckan", name: "CKAN Open Data", kind: "source", summary: "Open data portals", source: "ckan", annotation: { canonical: { brief: "Open data portals" }, human: { zh: { name: "CKAN 开放数据", summary: "开放数据门户" } }, whenToUse: "Open data." } },
    genAt,
    "fixture://data-anchors-catalog",
  );
  const cat = buildCatalog([ind, src]);
  const byId = Object.fromEntries(cat.materials.map((m) => [m.id, m]));
  assert.equal(byId[`anchor:gdp`].anchorKind, "indicator", "indicator kind survives");
  assert.equal(byId[`anchor:ckan`].anchorKind, "source", "source kind survives — the two are separable by kind alone");
  assert.equal(byId[`anchor:ckan`].anchorSource, "ckan", "native source survives");
  // The fold the spec requires needs exactly this split.
  const indicators = cat.materials.filter((m) => m.category === "official-data" && m.anchorKind === "indicator");
  const sources = cat.materials.filter((m) => m.category === "official-data" && m.anchorKind === "source");
  assert.equal(indicators.length, 1);
  assert.equal(sources.length, 1);
});

// Curation evidence must survive the LAST hop — the public catalog json. The
// serving faces compute it (facet/supply-catalog.attachEvidenceSummary) and the
// plaza export projects materials field-by-field, so a whitelist that forgets it
// silently drops the whole dimension between the API and the market.
test("curation evidence reaches the exported material, projected (no reviewer)", () => {
  const withEvidence = annotateFacade(
    mkFacade("law-assistant", {
      evidence: { state: "complete", licence: "MIT-0", reviewValidUntil: "2027-11-01", reviewedBy: "ops@acme", reasons: ["internal"] },
    }),
    genAt,
    "fixture://facades-catalog",
  );
  assert.deepEqual(withEvidence.evidence, { state: "complete", licence: "MIT-0", reviewValidUntil: "2027-11-01" });
  assert.equal(JSON.stringify(withEvidence).includes("ops@acme"), false, "a public json never carries the reviewer");

  // A material with no evidence carries NO key — not an invented state.
  const bare = annotateFacade(mkFacade("plain"), genAt, "fixture://facades-catalog");
  assert.equal("evidence" in bare, false);

  // …and the catalog projection keeps what the annotator produced.
  const cat = buildCatalog([withEvidence, bare, annotateDataAnchor(mkAnchor("gdp"), genAt, "fixture://data-anchors-catalog")]);
  const facade = cat.materials.find((m) => m.category === "facade" && m.evidence);
  assert.deepEqual(facade.evidence, { state: "complete", licence: "MIT-0", reviewValidUntil: "2027-11-01" });
  assert.equal(cat.materials.filter((m) => "evidence" in m).length, 1, "only the reviewed material carries the key");
});

test("full export spans five species with counts and material pages", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-five-"));
  const fixture = path.join(dir, "fixture.json");
  const fx = mkFixture();
  fx.facades = [mkFacade("law-assistant"), mkFacade("data-bot", { status: "paused" })];
  fx.dataAnchors = [mkAnchor("gdp"), mkAnchor("cpi"), mkAnchor("cn-region-bj", { kind: "entity", name: "CN11", source: "1" })];
  fx.blueprint = null; // 材料物种口径专项：蓝图三源缺席，不影响五物种对账
  fs.writeFileSync(fixture, JSON.stringify(fx));
  const r = await runExport({ fixture, outDir: path.join(dir, "gen") });
  // 真实口径（五物种各归各类）：packs 只数 pack——部署类物种不再并入
  // （counts.packs 与 byCategory.pack 必须同值，消费方对账锚点）。
  assert.equal(r.counts.packs, 2); // 2 packs（facade 2 + anchors 3 各归各类）
  assert.equal(r.counts.skills, 2);
  assert.equal(r.counts.mcpServers, 2);
  const cat = JSON.parse(fs.readFileSync(path.join(dir, "gen", "catalog.json"), "utf8"));
  assert.equal(cat.count, 2 + 2 + 2 + 2 + 3);
  const byCat = cat.materials.reduce((a, m) => { a[m.category] = (a[m.category] ?? 0) + 1; return a; }, {});
  assert.equal(byCat.facade, 2);
  assert.equal(byCat["official-data"], 3);
  assert.ok(fs.existsSync(path.join(dir, "gen", "materials", "facade-law-assistant.md")));
  assert.ok(fs.existsSync(path.join(dir, "gen", "materials", "official-data-gdp.md")));
  const page = fs.readFileSync(path.join(dir, "gen", "materials", "facade-data-bot.md"), "utf8");
  assert.ok(page.includes("Live status (serving plane): paused"), "facade page states status");
  // Provenance names a face, never an internal address — on the public machine
  // surface, a loopback/pod URL anywhere is the bug (measured 279/824 entries
  // leaked `http://127.0.0.1:3200/...` before this guard).
  const leaked = cat.materials.filter((m) => /127\.0\.0\.1|localhost|:\d{2,5}\/api\//.test(m.provenance?.source ?? ""));
  assert.equal(leaked.length, 0, `no internal address in provenance.source: ${leaked.map((m) => m.id).join(",")}`);
});

test("G1 facade count mismatch fails the build with zero artifacts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-g1facade-"));
  const fixture = path.join(dir, "fixture.json");
  const fx = mkFixture();
  fx.facades = [mkFacade("law-assistant"), { name: "no-id", description: "missing id — annotator drops it, G1 sees the mismatch" }];
  fs.writeFileSync(fixture, JSON.stringify(fx));
  await assert.rejects(
    () => runExport({ fixture, outDir: path.join(dir, "gen") }),
    (err) => err.message.includes("G1 facades"),
  );
  assert.equal(fs.existsSync(path.join(dir, "gen", "catalog.json")), false);
});

test("capability-domain map rides both machine faces from one curated source", () => {
  const domains = loadCapabilityDomains();
  const md = buildCapabilityDomainsMarkdown(domains);
  const HEAD = "## 能力域（整体解决方案）/ Capability domains";
  assert.ok(md.includes(HEAD), "section builder emits the heading");
  for (const d of domains.domains) assert.ok(md.includes(d.labels["zh-CN"]), `markdown carries ${d.slug}`);
  const infra = buildInfrastructurePage(genAt, "https://x").content;
  assert.ok(infra.includes(HEAD), "infrastructure.md carries capability domains");
  assert.ok(/\| Action \|/.test(infra), "the input–action–output table is still present");
  const llms = buildLlmsTxt({ materials: [], counts: { tools: 0 } }, "https://x", genAt);
  assert.ok(llms.includes(HEAD), "llms.txt carries capability domains");
});

// The curated capability-domain map is public-face data with no derivation
// behind it, so nothing else would notice a half-translated card or a boundary
// that merely restates the summary. Each check below can fail: five-locale fill,
// boundary ≠ summary, a parseable entry URL, and no invented counts on the card.
const LOCALES = ["zh-CN", "en", "es", "fr", "ja"];

export function validateCapabilityDomainCards(doc) {
  const errors = [];
  for (const d of doc?.domains ?? []) {
    const at = `domain ${d?.slug ?? "(no slug)"}`;
    if (typeof d?.slug !== "string" || !d.slug.trim()) errors.push(`${at}: missing slug`);
    if (!doc.clusters?.some((c) => c.id === d?.cluster)) {
      errors.push(`${at}: cluster ${JSON.stringify(d?.cluster)} is not declared in clusters[]`);
    }
    for (const field of ["labels", "summary", "boundary"]) {
      const missing = LOCALES.filter((l) => typeof d?.[field]?.[l] !== "string" || !d[field][l].trim());
      if (missing.length) errors.push(`${at}: ${field} is missing ${missing.join(", ")}`);
    }
    const zhSummary = d?.summary?.["zh-CN"];
    const zhBoundary = d?.boundary?.["zh-CN"];
    if (zhSummary && zhBoundary && zhSummary.trim() === zhBoundary.trim()) {
      errors.push(`${at}: boundary restates summary — it must say what this domain does NOT do`);
    }
    const enSummary = d?.summary?.en;
    const enBoundary = d?.boundary?.en;
    if (enSummary && enBoundary && enSummary.trim() === enBoundary.trim()) {
      errors.push(`${at}: boundary restates summary (en)`);
    }
    const entry = d?.entry;
    if (!entry || typeof entry.kind !== "string") {
      errors.push(`${at}: entry.kind is required`);
    } else if (entry.kind !== "internal") {
      try {
        const u = new URL(entry.url);
        if (!u.protocol.startsWith("https:")) errors.push(`${at}: entry.url must be https (got ${entry.url})`);
      } catch {
        errors.push(`${at}: entry.url is not a parseable URL (got ${JSON.stringify(entry.url)})`);
      }
    }
    // Invented counts: a curated card states what the domain is, never a metric
    // nobody measured ("12 sources", "99.9% uptime"). Digits in prose are the tell.
    for (const field of ["summary", "boundary"]) {
      for (const l of LOCALES) {
        if (/\d/.test(d?.[field]?.[l] ?? "")) {
          errors.push(`${at}: ${field}.${l} carries a number — curated cards state no invented counts`);
        }
      }
    }
  }
  return errors;
}

test("every capability-domain card is fully filled, bounded and free of invented counts", () => {
  const doc = loadCapabilityDomains();
  assert.deepEqual(validateCapabilityDomainCards(doc), []);
});

test("the card gate actually fails: a card missing one locale is rejected", () => {
  const doc = structuredClone(loadCapabilityDomains());
  delete doc.domains[0].labels.ja;
  const errors = validateCapabilityDomainCards(doc);
  assert.ok(
    errors.some((e) => e.includes("labels is missing ja")),
    `expected a missing-ja error, got ${JSON.stringify(errors)}`,
  );
});

test("the card gate actually fails: a boundary that restates the summary is rejected", () => {
  const doc = structuredClone(loadCapabilityDomains());
  doc.domains[0].boundary["zh-CN"] = doc.domains[0].summary["zh-CN"];
  doc.domains[0].boundary.en = doc.domains[0].summary.en;
  const errors = validateCapabilityDomainCards(doc);
  assert.ok(errors.some((e) => e.includes("boundary restates summary")));
});

// ── fix-mcp-material-page-tool-embed: the MCP page carries the full surface ──
test("MCP page embeds every tool name + description; dropping the surface fails G3", () => {
  const fx = mkFixture();
  const materials = fx.mcpServers.map((s) => annotateMcp({ "zh-CN": s }, fx.mcpDepths[s.name], genAt, "fixture://mcp-catalog"));
  const pages = buildMaterialPages(materials, "https://x", genAt);
  const page = pages.find((p) => p.name.includes("mcp-fd-daas-mcp"));
  assert.ok(page.content.includes("## Tools (2)"), "tools section with the real count");
  assert.ok(page.content.includes("- macro_query — Query macro series"), "tool name + description on the page");
  assert.ok(page.content.includes("- stock_query — Query stock series"), "second tool on the page");
  assert.deepEqual(lintAiReadable(pages), [], "a complete surface passes G3");

  // Negative self-proof: strip the rendered section → the lint must name the loss.
  const bad = structuredClone(pages);
  const bp = bad.find((p) => p.name.includes("mcp-fd-daas-mcp"));
  bp.content = bp.content.replace(/## Tools \(2\)[\s\S]*?(?=## As of)/, "");
  assert.ok(
    lintAiReadable(bad).some((v) => v.includes("omits 2/2 tool names")),
    "a page with only '- Public tools: N' is red",
  );
});

// ── fix-plaza-annotation-locale-and-when-to-use ──────────────────────────────
test("pack five-locale slots never carry an untranslated zh string as another locale", () => {
  const zhP = { id: "p", name: "包", category: null, description: "中文描述。", display: { promise: "中文承诺" }, visibility: "public" };
  const enP = { id: "p", name: "Pack", category: null, description: "English description.", display: { promise: "English promise" }, visibility: "public" };
  // es: promise untranslated, description localized
  const esP = { ...enP, name: "Paquete", description: "Descripción en español.", display: { promise: "中文承诺" } };
  // fr: promise AND description untranslated → english fallback, never zh
  const frP = { ...enP, name: "Paquet", description: "中文描述。", display: { promise: "中文承诺" } };
  // ja: localized description contains Han (kanji) but differs from zh — must survive
  const jaP = { ...enP, name: "パック", description: "日本語の説明です。", display: { promise: "中文承诺" } };
  const m = annotatePack({ "zh-CN": [zhP], en: [enP], es: [esP], fr: [frP], ja: [jaP] }, genAt, "fixture://facet").find((x) => x.id === "p");
  assert.equal(m.human.es.summary, "Descripción en español.", "es uses its localized description");
  assert.equal(m.human.ja.summary, "日本語の説明です。", "ja-localized kanji is not mistaken for Chinese");
  assert.notEqual(m.human.fr.summary, "中文描述。", "fr never poses as zh");
  assert.equal(m.human.fr.summary, "English promise", "fr falls back to en when untranslated");
  assert.deepEqual(lintAnnotationShape([m]), [], "a fully localized entry passes G2");

  // Negative self-proof: a slot equal to the zh string is red.
  const bad = structuredClone(m);
  bad.human.es.summary = bad.human["zh-CN"].summary;
  assert.ok(
    lintAnnotationShape([bad]).some((v) => v.includes("human.es.summary repeats the zh string")),
    "untranslated zh in an es slot is red",
  );
});

test("whenToUse is a whole sentence, never a 120-char hard cut", () => {
  const long = "想清楚权重怎么定、回测怎么读、风控参数意味着什么".repeat(12); // no terminal, >120
  const p = { id: "p", name: "P", category: "demo", description: long, visibility: "public" };
  const m = annotatePack({ "zh-CN": [p], en: [p] }, genAt, "fixture://facet").find((x) => x.id === "p");
  assert.notEqual(m.whenToUse.length, 120, "the old slice-left-120 signature is gone");
  assert.ok(m.whenToUse.length > 120, "whole text wins over a mid-clause cut");

  const p2 = { ...p, description: "First sentence. Second one that is long.", display: { promise: "" } };
  const m2 = annotatePack({ "zh-CN": [p2], en: [p2] }, genAt, "fixture://facet").find((x) => x.id === "p");
  assert.equal(m2.whenToUse, "First sentence.", "cuts at the sentence boundary, not mid-clause");

  // Negative self-proof: both truncation signatures are red.
  const badLen = structuredClone(m); badLen.whenToUse = "x".repeat(120);
  assert.ok(lintAnnotationShape([badLen]).some((v) => v.includes("mid-sentence truncation")));
  const badComma = structuredClone(m); badComma.whenToUse = "前半句，";
  assert.ok(lintAnnotationShape([badComma]).some((v) => v.includes("mid-sentence truncation")));
});

// ── batch-21 rejection: two G3 holes in the MCP tool gate ────────────────────
test("G3 tool presence is line-anchored: a name that is a prefix of another cannot satisfy it", () => {
  const depth = { name: "x", toolCount: 2, tools: [
    { name: "read", description: "Read one" },
    { name: "read_series", description: "Read many" },
  ] };
  const list = { "zh-CN": { name: "x", description: "d", toolCount: 2 } };
  const m = annotateMcp(list, depth, genAt, "fixture://mcp-catalog");
  const pages = buildMaterialPages([m], "https://x", genAt);
  assert.deepEqual(lintAiReadable(pages), [], "complete surface is green");

  // Drop the `- read` bullet but keep `- read_series`: an unanchored substring
  // check would still see "- read" inside "- read_series" and stay green.
  const bad = structuredClone(pages);
  bad[0].content = bad[0].content.replace(/^- read — Read one\n/m, "");
  assert.ok(bad[0].content.includes("- read_series — Read many"), "the longer name survives");
  assert.ok(
    lintAiReadable(bad).some((v) => v.includes("omits 1/2")),
    "a prefix collision must not satisfy the missing tool",
  );
});

test("a failed depth fetch reds instead of publishing a green '0 tools'", () => {
  // depth fetch failed → tools=[], but the LIST still carries the true count.
  const list = { "zh-CN": { name: "x", description: "d", toolCount: 3 } };
  const m = annotateMcp(list, null, genAt, "fixture://mcp-catalog");
  assert.equal(m.toolCount, 3, "list toolCount is the lower bound when depth is missing");
  assert.equal((m.tools ?? []).length, 0);
  const pages = buildMaterialPages([m], "https://x", genAt);
  assert.ok(
    lintAiReadable(pages).some((v) => v.includes("surface incomplete (0/3)")),
    "depth failure is red, not a self-sufficient 'Public tools: 0'",
  );
});

// ── blueprint species (platform-blueprint-catalog 2.1–2.4) ──────────────────
//
// 三新物种走同一条导出管线、同一套闸：入册 → G1 对源计数 → G2 注释形状 →
// G3 冷读 → 三处机器面同计数。反向用例（缺 whenToUse 的 component 条目必须
// 让导出红并点名）与正向用例成对，避免「接线写错也不报」。
test("species enums agree on the appended values (drift gate)", async () => {
  const { SUPPLY_SPECIES, SUPPLY_SPECIES_VERSION } = await import("../facet/supply-catalog.js");
  const cats = buildCatalog([]).categories;
  const added = ["component", "domain", "capability"];
  // 两处枚举各自保留自己的历史名（supply 的 data-anchor vs plaza 的 official-data），
  // 但追加的三物种必须同名同序 —— 任一处漏改，这条就红。
  assert.deepEqual(cats.slice(-3), added);
  assert.deepEqual(SUPPLY_SPECIES.slice(-3), added);
  assert.equal(cats.includes("official-data"), true, "plaza keeps its own older name");
  assert.equal(SUPPLY_SPECIES.includes("data-anchor"), true, "supply keeps its own older name");
  assert.equal(SUPPLY_SPECIES_VERSION, 4);
  assert.equal(buildCatalog([]).categoryEnumVersion, 2);
});

test("blueprint species: three sources land with counts, pages and one census", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-blueprint-"));
  const fixture = path.join(dir, "fixture.json");
  fs.writeFileSync(fixture, JSON.stringify(mkFixture())); // 未声明 blueprint → 读工作区真源

  const r = await runExport({ fixture, outDir: path.join(dir, "gen") });
  const sources = loadBlueprintSources();
  const expected = buildBlueprintMaterials(sources);
  const cat = JSON.parse(fs.readFileSync(path.join(dir, "gen", "catalog.json"), "utf8"));

  // 枚举 v2 且三物种作为追加值出现（不重载旧值）
  assert.equal(cat.categoryEnumVersion, 2);
  assert.deepEqual(cat.categories.slice(-3), ["component", "domain", "capability"]);

  // G1 对源：计数逐项相等
  assert.equal(r.counts.components, sources.index.components.length);
  assert.equal(r.counts.domains, sources.domains.domains.filter((d) => d.visibility !== "internal").length);
  assert.equal(r.counts.capabilities, sources.capabilities.domains.length);
  assert.equal(expected.excludedInternal, sources.domains.domains.filter((d) => d.visibility === "internal").length);

  // internal 域不得泄漏
  for (const d of sources.domains.domains.filter((x) => x.visibility === "internal")) {
    assert.equal(cat.materials.some((m) => m.id === `domain:${d.id}`), false, `${d.id} leaked into the public catalog`);
  }

  // 抽样形状：三物种各 ≥1 条，brief/human/whenToUse/provenance 齐备
  for (const species of ["component", "domain", "capability"]) {
    const sample = cat.materials.filter((m) => m.category === species);
    assert.ok(sample.length >= 1, `${species} present`);
    for (const m of sample) {
      assert.ok(m.canonical?.brief, `${m.id} brief`);
      assert.ok(m.whenToUse, `${m.id} whenToUse`);
      assert.ok(m.provenance?.source && m.provenance?.updatedAt, `${m.id} provenance`);
      for (const l of ["zh-CN", "en", "es", "fr", "ja"]) assert.ok(m.human?.[l]?.name, `${m.id} human.${l}.name`);
    }
  }
  const comp = cat.materials.find((m) => m.category === "component");
  assert.equal(comp.provenance.source, "facet-components");
  assert.ok(comp.schemaPath && comp.guidePath, "component entry names its schema + guide");
  const dom = cat.materials.find((m) => m.category === "domain");
  assert.match(dom.provenance.updatedAt, /^\d{4}-\d{2}-\d{2}/, "domain as-of is the evidence date");
  const cap = cat.materials.find((m) => m.category === "capability");
  assert.ok("entryKind" in cap, "capability entry carries its entry kind (internal marked)");

  // 物料页：三物种各一页，冷读三问齐（As of 是日期，即使源 as-of 是包版本）
  const page = fs.readFileSync(path.join(dir, "gen", "materials", `${comp.slug}.md`), "utf8");
  assert.match(page, /## What this is/);
  assert.match(page, /## How to obtain/);
  assert.match(page, /As of: 20\d\d-\d\d-\d\d/);
  assert.match(page, /Source as-of: \d+\.\d+\.\d+/, "a version as-of is printed beside the export date");

  // 三处计数一致：counts.json / catalog.json / llms.txt / infrastructure.md
  const counts = JSON.parse(fs.readFileSync(path.join(dir, "gen", "counts.json"), "utf8"));
  assert.equal(counts.components, cat.counts.components);
  assert.equal(counts.domains, cat.counts.domains);
  assert.equal(counts.capabilities, cat.counts.capabilities);
  assert.deepEqual(counts.blueprint.sources, { component: "facet-components", domain: "domain-catalog", capability: "capability-domains" });
  const llms = fs.readFileSync(path.join(dir, "gen", "llms.txt"), "utf8");
  assert.ok(llms.includes(`## Blueprint species (what you can build WITH)`), "llms names the blueprint section");
  assert.ok(llms.includes(`Components (${cat.counts.components})`), "llms carries the component count");
  assert.ok(llms.includes(`Business domains (${cat.counts.domains} public)`), "llms carries the public domain count");
  assert.ok(llms.includes(`Capability axes (${cat.counts.capabilities})`), "llms carries the capability count");
  const infra = fs.readFileSync(path.join(dir, "gen", "infrastructure.md"), "utf8");
  assert.ok(infra.includes(`| component | ${cat.counts.components} |`), "census: component");
  assert.ok(infra.includes(`| domain | ${cat.counts.domains} |`), "census: domain");
  assert.ok(infra.includes(`| capability | ${cat.counts.capabilities} |`), "census: capability");
  assert.ok(infra.includes(`| pack | ${cat.counts.packs} |`), "census: pack (same source as catalog counts)");
});

test("blueprint G1: a component with no 'When to use' guide reds the export and names the row", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-bp-red-"));
  const fixture = path.join(dir, "fixture.json");
  const fx = mkFixture();
  fx.blueprint = {
    index: { version: "9.9.9", components: [{ id: "no-guide", name: "No guide", description: "d", guidePath: "docs/for-agents/none.md" }] },
    guides: {},
    domains: null,
    capabilities: null,
  };
  fs.writeFileSync(fixture, JSON.stringify(fx));
  await assert.rejects(
    () => runExport({ fixture, outDir: path.join(dir, "gen") }),
    (err) => /G1 component: dropped 1 row\(s\).*no-guide.*When to use/.test(err.message),
  );
  assert.equal(fs.existsSync(path.join(dir, "gen", "catalog.json")), false, "red export writes zero artifacts");
});

test("blueprint D4: an absent source is an honest empty species, not a failed export", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plaza-bp-absent-"));
  const fixture = path.join(dir, "fixture.json");
  const fx = mkFixture();
  fx.blueprint = null;
  fs.writeFileSync(fixture, JSON.stringify(fx));
  const r = await runExport({ fixture, outDir: path.join(dir, "gen") });
  assert.equal(r.counts.components, 0);
  assert.equal(r.counts.domains, 0);
  assert.equal(r.counts.capabilities, 0);
  const counts = JSON.parse(fs.readFileSync(path.join(dir, "gen", "counts.json"), "utf8"));
  assert.deepEqual(counts.blueprint.sources, { component: "unavailable", domain: "unavailable", capability: "unavailable" });
});

test("blueprint gate: source count drift is a violation even when every row survived", () => {
  const bp = buildBlueprintMaterials({
    index: { version: "1.0.0", components: [{ id: "one", name: "One", description: "d", guidePath: "g.md" }] },
    guides: { "g.md": "## When to use\n\n- Use one.\n" },
    domains: null,
    capabilities: null,
  });
  const ids = new Set(bp.materials.map((m) => m.id));
  assert.deepEqual(blueprintGateViolations(bp, ids), [], "green when exported == source");
  // Source grew after projection (a row the exporter never saw): caught by count.
  bp.sourceCounts.component = 2;
  assert.ok(blueprintGateViolations(bp, ids).some((v) => /exported=1, source=2/.test(v)));
  // A projected id that never reached the catalog: caught by set equality.
  assert.ok(blueprintGateViolations(bp, new Set()).some((v) => /"component:one" projected but missing/.test(v)));
});
