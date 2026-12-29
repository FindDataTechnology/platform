import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_OBJECTS_DIR,
  buildObjectDocument,
  buildObjectLibrary,
  registerObjectRoutes,
  resolveObjectsRoot,
} from "./object-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_PUBLIC = path.join(REPO_ROOT, "facet/web/public");

function register(options = {}) {
  const routes = new Map();
  const app = {
    use(prefix, router) {
      for (const layer of router.stack) {
        if (!layer.route) continue;
        const routePath = layer.route.path === "/" ? prefix : `${prefix}${layer.route.path}`;
        for (const method of Object.keys(layer.route.methods)) {
          routes.set(`${method.toUpperCase()} ${routePath}`, layer.route.stack.map((s) => s.handle));
        }
      }
    },
  };
  registerObjectRoutes(app, options);
  return async function call(method, url, { params = {} } = {}) {
    const handlers = routes.get(`${method} ${url}`);
    assert.ok(handlers, `route not registered: ${url}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; return this; },
      send(text) { this.body = text; return this; },
    };
    for (const handler of handlers) await handler({ method, params, headers: {} }, res);
    return res;
  };
}

test("resolveObjectsRoot honours explicit store, runtime overlay, then builtin seed", () => {
  const explicit = resolveObjectsRoot({ env: { FACET_OBJECTS_ROOT: "/tmp/custom-objects" } });
  assert.equal(explicit.source, "configured");
  assert.equal(explicit.dir, "/tmp/custom-objects");

  const emptyRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "facet-objects-runtime-"));
  const viaRuntimeMissing = resolveObjectsRoot({ env: {}, dataRoot: emptyRuntime });
  assert.equal(viaRuntimeMissing.source, "builtin");
  assert.equal(viaRuntimeMissing.dir, DEFAULT_OBJECTS_DIR);

  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), "facet-objects-runtime-"));
  fs.mkdirSync(path.join(runtime, "objects", "registry"), { recursive: true });
  fs.writeFileSync(path.join(runtime, "objects", "registry", "index.json"), "{}");
  const overlay = resolveObjectsRoot({ env: {}, dataRoot: runtime });
  assert.equal(overlay.source, "runtime");
  assert.equal(overlay.dir, path.join(runtime, "objects"));
});

test("buildObjectLibrary summarises pinned templates, mode plans and linked domain instances", () => {
  const lib = buildObjectLibrary({ dir: DEFAULT_OBJECTS_DIR, source: "builtin", env: {}, webDist: null });
  assert.equal(lib.ok, true);
  assert.equal(lib.schema, "facet-object-documents/1");
  assert.equal(lib.counts.templates, 12);
  assert.equal(lib.counts.instances, 30);
  assert.equal(lib.counts.invalidInstances, 0);
  assert.equal(lib.counts.domainCapabilityDocuments, 20);
  assert.equal(lib.counts.pilotCapabilityDocuments, 1);
  assert.equal(lib.counts.domainCapabilityAtoms, 96);
  assert.equal(lib.counts.capabilityAtoms, 103);
  assert.equal(lib.modes.length, 8, "仅 Tide 有效 mode 的 8 个计划（architecture-review 已移除）");
  assert.equal(lib.templates.filter((t) => t.latest).length, 10);
  assert.equal(lib.counts.capabilitySkillBindings, 97);
  assert.equal(lib.counts.capabilitiesWithSkills, 46);
  assert.equal(lib.counts.uniqueBoundSkills, 72);
  assert.equal(lib.counts.domainCapabilitySkillBindings, 80);
  assert.equal(lib.counts.domainCapabilitiesWithSkills, 39);
  assert.equal(lib.counts.domainUniqueBoundSkills, 72);
  assert.equal(lib.counts.skillCoverageSolutions, 20);
  assert.equal(lib.counts.skillCoverageCapabilities, 96);
  assert.equal(lib.counts.skillCoverageBound, 39);
  assert.equal(lib.counts.skillCoverageUnbound, 57);
  assert.equal(lib.counts.skillCoverageUnregistered, 0);
  assert.equal(lib.skillCoverage.present, true);
  assert.equal(lib.skillCoverage.consistent, true);
  assert.equal(lib.skillCoverage.generatedAt, lib.skillCatalog.generatedAt);
  assert.deepEqual(lib.skillCoverage.summary.triageKinds, {
    "external-service": 20,
    "planned": 13,
    "platform-property": 24,
  });
  assert.equal(lib.templates.some((t) => t.id === "doc-business-plan" && t.latest), true, "business plan object template should be published");
  assert.equal(lib.counts.skillCatalogSkills, 95);
  assert.equal(lib.counts.skillCatalogToolkits, 1);
  assert.equal(lib.counts.skillCatalogWithMcpServers, 59);
  assert.equal(lib.counts.skillCatalogUniqueMcpServers, 14);
  assert.equal(lib.counts.skillCatalogWithMcpTools, 41);
  assert.equal(lib.counts.skillCatalogUniqueMcpTools, 67);
  assert.equal(lib.counts.skillCatalogMcpToolRefs, 336);
  assert.deepEqual(lib.skillCatalog, {
    schema: "skill-catalog/1",
    generatedAt: lib.skillCatalog.generatedAt,
    skills: 95,
    toolkits: 1,
    withMcpServers: 59,
    uniqueMcpServers: 14,
    withMcpTools: 41,
    uniqueMcpTools: 67,
    mcpToolRefs: 336,
  });
  assert.ok(lib.skillCatalog.generatedAt, "skill catalog snapshot carries generatedAt");
  assert.equal(lib.skillRuntime.skills, 95);
  assert.equal(lib.skillRuntime.installedPacks, 0);
  assert.equal(lib.skillRuntime.ready, 1);
  assert.equal(lib.skillRuntime.partial, 0);
  assert.equal(lib.skillRuntime.missing, 58);
  assert.equal(lib.skillRuntime.none, 36);
  assert.equal(lib.skillRuntime.requiredServers, 14);
  assert.equal(lib.skillRuntime.missingServers, 13);
  assert.equal(lib.counts.skillRuntimeInstalledPacks, 0);
  assert.equal(lib.counts.skillRuntimeReady, 1);
  assert.equal(lib.counts.skillRuntimeMissing, 58);
  assert.equal(lib.counts.skillRuntimeNone, 36);
  assert.equal(lib.counts.skillRuntimeMissingServers, 13);

  const domain = lib.instances.find((i) => i.id === "investment-research-solution");
  assert.ok(domain, "domain solution instance present");
  assert.equal(domain.domain, "investment-research");
  assert.equal(domain.pack, "wire-investment-research");
  assert.equal(domain.ref, "investment-research-solution@1.1.2");
  assert.equal(domain.template.id, "doc-capability-solution");
  assert.equal(domain.template.version, "1.1.0");
  assert.match(domain.template.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(domain.skillDependencies.mcpServers.length, 4);
  assert.ok(domain.skillDependencies.mcpServers.includes("fd-open-data-mcp"));
  assert.equal(domain.skillDependencies.missingSkills, 0);
  assert.deepEqual(domain.skillCoverage, {
    capabilities: 6,
    bound: 6,
    unbound: 0,
    unboundByKind: {},
    unregistered: 0,
    triageEntries: [],
  });
  const legalWorkbench = lib.instances.find((i) => i.id === "law-workbench-solution");
  assert.equal(legalWorkbench.skillCoverage.capabilities, 5);
  assert.equal(legalWorkbench.skillCoverage.bound, 1);
  assert.equal(legalWorkbench.skillCoverage.unbound, 4);
  assert.equal(legalWorkbench.skillCoverage.unregistered, 0);
  assert.equal(legalWorkbench.skillCoverage.triageEntries.length, 4);
  assert.deepEqual(legalWorkbench.skillCoverage.unboundByKind, { "platform-property": 4 });
  assert.equal(legalWorkbench.skillCoverage.triageEntries[0].kind, "platform-property");
  assert.ok(legalWorkbench.skillCoverage.triageEntries[0].reason.length >= 8);
  assert.equal(domain.integrity.ok, true);
  assert.ok(domain.stats.capabilities > 0);
  assert.equal(domain.stats.capabilitiesWithSkills, 6);
  assert.equal(domain.stats.capabilitySkillBindings, 19);
  assert.ok(domain.stats.boundSkills.includes("macro-cycle-analysis"));
  assert.equal(lib.counts.domainCapabilityDocuments, lib.instances.filter((i) => i.kind === "capability-solution" && i.domain).length);

  // 带领域目录时暴露 mode 文档计划覆盖：当前 17 个领域全部有合规方案对象。
  const withDomains = buildObjectLibrary({ dir: DEFAULT_OBJECTS_DIR, source: "builtin", env: {}, webDist: WEB_PUBLIC });
  const solutionMode = withDomains.modes.find((m) => m.id === "solution-design");
  assert.equal(lib.modes.find((m) => m.id === "bdd")?.coverage, undefined, "packet-scoped mode 不附带领域覆盖");
  assert.equal(solutionMode.coverage.documents[0].scope, "domain", "领域覆盖由显式 scope=domain 决定");
  assert.ok(solutionMode?.coverage, "solution-design mode exposes domain coverage");
  assert.equal(solutionMode.coverage.summary.domains, 17);
  assert.equal(solutionMode.coverage.summary.ok, 17);
  assert.equal(solutionMode.coverage.summary.missing, 0);
  assert.equal(solutionMode.coverage.ok, true);
  assert.equal(withDomains.documentCoverage[0].modeId, "solution-design");
  assert.equal(withDomains.documentCoverage[0].allCovered, true);
  assert.equal(withDomains.counts.uncoveredDomains, 0);
});

test("mode document coverage reports missing and invalid domains, and clears when docs appear", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-objects-coverage-"));
  try {
    const store = path.join(tmp, "objects");
    fs.cpSync(DEFAULT_OBJECTS_DIR, store, { recursive: true });
    const web = path.join(tmp, "web");
    fs.mkdirSync(web, { recursive: true });
    const domains = JSON.parse(fs.readFileSync(path.join(WEB_PUBLIC, "domains.json"), "utf8"));
    domains.domains.push({ id: "brand-new-domain", label: "全新领域", label_en: "Brand New Domain", line: "wire", lineLabel: "柏讯 Wire" });
    fs.writeFileSync(path.join(web, "domains.json"), JSON.stringify(domains, null, 2));

    let lib = buildObjectLibrary({ dir: store, source: "builtin", env: {}, webDist: web });
    let mode = lib.modes.find((m) => m.id === "solution-design");
    assert.equal(mode.coverage.ok, false);
    assert.equal(mode.coverage.summary.missing, 1);
    assert.deepEqual(mode.coverage.documents[0].missingDomains, ["brand-new-domain"]);
    assert.equal(lib.counts.uncoveredDomains, 1);

    // 增加一个校验失败的伪实例：应显示 invalid 而不是 missing。
    const dir = path.join(store, "instances", "brand-new-solution");
    fs.mkdirSync(dir, { recursive: true });
    const invalid = JSON.parse(fs.readFileSync(path.join(store, "instances", "investment-research-solution", "instance.json"), "utf8"));
    invalid.id = "brand-new-solution";
    invalid.domain = "brand-new-domain";
    invalid.blocks = { summary: "缺少必填块" };
    fs.writeFileSync(path.join(dir, "instance.json"), JSON.stringify(invalid, null, 2));
    lib = buildObjectLibrary({ dir: store, source: "builtin", env: {}, webDist: web });
    mode = lib.modes.find((m) => m.id === "solution-design");
    assert.equal(mode.coverage.ok, false);
    assert.equal(mode.coverage.summary.invalid, 1);
    assert.equal(mode.coverage.summary.missing, 0);
    const item = mode.coverage.documents[0].items.find((i) => i.domainId === "brand-new-domain");
    assert.equal(item.status, "invalid");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildObjectDocument returns blocks, template detail and history for a known object", () => {
  const payload = buildObjectDocument("investment-research-solution", {
    dir: DEFAULT_OBJECTS_DIR,
    source: "builtin",
    env: {},
    webDist: null,
  });
  assert.ok(payload);
  assert.equal(payload.ok, true);
  assert.equal(payload.schema, "facet-object-document/1");
  assert.equal(payload.document.id, "investment-research-solution");
  assert.equal(payload.document.domain, "investment-research");
  assert.ok(Array.isArray(payload.document.blocks.capabilities));
  assert.ok(payload.document.blocks.capabilities.length > 0);
  assert.equal(payload.document.templateDetail.id, "doc-capability-solution");
  assert.equal(payload.document.templateDetail.version, "1.1.0");
  assert.ok(payload.document.templateDetail.checks.includes("skills-resolve"));
  const withSkills = payload.document.blocks.capabilities.find((c) => Array.isArray(c.skills) && c.skills.length);
  assert.ok(withSkills, "capability blocks expose resolved skill bindings");
  assert.ok(payload.document.stats.boundSkills.includes(withSkills.skills[0]));
  assert.equal(payload.document.skillCoverage.bound, 6);
  assert.equal(payload.document.skillCoverage.unbound, 0);
  assert.ok(Array.isArray(payload.document.changelog));
  assert.equal(payload.document.integrity.ok, true);
  const macro = payload.skillDetails["macro-cycle-analysis"];
  assert.ok(macro, "detail payload includes catalog details for bound skills");
  assert.match(macro.description, /宏观周期/);
  assert.ok(macro.mcpServers.includes("fd-open-data-mcp"));
  assert.ok(macro.mcpTools.includes("get_entity"));
  assert.ok(macro.sources.some((s) => s.includes("skills/macro-cycle-analysis/SKILL.md")));
  assert.deepEqual(Object.keys(macro.mcpToolsByServer).sort(), [
    "fd-cn-report",
    "fd-daas-mcp",
    "fd-find-data-business-mcp",
    "fd-open-data-mcp",
  ]);
  assert.deepEqual(macro.mcpToolsByServer["fd-daas-mcp"], ["daas_get_indicator"]);
  assert.equal(payload.skillCatalog.uniqueMcpServers, 14);
  assert.equal(payload.skillReadiness["macro-cycle-analysis"].status, "missing");
  assert.deepEqual(payload.skillReadiness["macro-cycle-analysis"].missingServers, [
    "fd-cn-report",
    "fd-daas-mcp",
    "fd-find-data-business-mcp",
    "fd-open-data-mcp",
  ]);
  assert.deepEqual(payload.skillReadinessSummary, {
    bound: 19,
    ready: 0,
    partial: 0,
    missing: 15,
    none: 4,
    unverified: 0,
  });
  const v11 = buildObjectDocument("facet-capability-assembly@1.0.1", { dir: DEFAULT_OBJECTS_DIR, source: "builtin" });
  assert.ok(v11, "version-qualified ref resolves the upgraded instance");
  assert.equal(v11.document.slug, "facet-capability-assembly-v11");
  assert.equal(buildObjectDocument("facet-capability-assembly@1.0.0", { dir: DEFAULT_OBJECTS_DIR, source: "builtin" }), null, "deprecated architecture instance is removed from the builtin library");
  const refs = buildObjectLibrary({ dir: DEFAULT_OBJECTS_DIR, source: "builtin" }).instances.map((i) => i.ref);
  assert.equal(new Set(refs).size, refs.length, "instance refs are unique even when ids repeat across versions");
  assert.equal(buildObjectDocument("does-not-exist", { dir: DEFAULT_OBJECTS_DIR, source: "builtin" }), null);
});

test("skill readiness aligns bound skills with installed pack allowTools", async () => {
  const installedPacks = [
    {
      packId: "research-runtime",
      name: "投研运行态样本",
      manifest: {
        mcpServers: [
          { registryName: "fd-cn-report" },
          { registryName: "fd-daas-mcp", allowTools: ["daas_get_indicator"] },
          { registryName: "fd-find-data-business-mcp", allowTools: [] },
          { registryName: "fd-open-data-mcp", allowTools: ["get_entity"] },
        ],
      },
    },
  ];
  const lib = buildObjectLibrary({ dir: DEFAULT_OBJECTS_DIR, source: "builtin", env: {}, webDist: null, installedPacks });
  assert.equal(lib.skillRuntime.installedPacks, 1);
  assert.equal(lib.skillRuntime.installedServers, 5);
  assert.equal(lib.skillRuntime.missingServers, 9);
  assert.ok(lib.skillRuntime.partial > 0);
  assert.equal(lib.counts.skillRuntimeInstalledPacks, 1);
  const inst = lib.instances.find((i) => i.id === "investment-research-solution");
  assert.equal(inst.skillReadiness.bound, 19);
  assert.equal(inst.skillReadiness.none, 4);
  assert.equal(inst.skillReadiness.missing + inst.skillReadiness.ready + inst.skillReadiness.partial, 15);

  const detail = buildObjectDocument("investment-research-solution", {
    dir: DEFAULT_OBJECTS_DIR,
    source: "builtin",
    env: {},
    webDist: null,
    installedPacks,
  });
  const macro = detail.skillReadiness["macro-cycle-analysis"];
  assert.equal(macro.status, "partial");
  assert.equal(macro.missingServers.length, 0);
  assert.deepEqual(macro.servers.map((s) => s.server), [
    "fd-cn-report",
    "fd-daas-mcp",
    "fd-find-data-business-mcp",
    "fd-open-data-mcp",
  ]);
  const byServer = Object.fromEntries(macro.servers.map((s) => [s.server, s]));
  assert.equal(byServer["fd-cn-report"].verification, "full_surface");
  assert.equal(byServer["fd-daas-mcp"].verification, "verified");
  assert.equal(byServer["fd-find-data-business-mcp"].verification, "missing_tools");
  assert.deepEqual(byServer["fd-find-data-business-mcp"].missingTools, [
    "registry_coverage",
    "wb_read",
    "wb_search_indicators",
    "yearbook_read",
    "yearbook_search_indicators",
  ]);
  assert.equal(byServer["fd-open-data-mcp"].verification, "missing_tools");
  assert.deepEqual(byServer["fd-open-data-mcp"].missingTools, ["ai_search", "data_stats", "list_concepts", "read", "read_series"]);
  assert.ok(macro.missingTools.some((m) => m.server === "fd-open-data-mcp" && m.tool === "read"));
  assert.equal(detail.skillReadiness["mb-business-checkup"].status, "partial");
  assert.equal(detail.skillReadiness["mb-breakeven-calculator"].status, "partial");
  assert.equal(detail.skillReadiness["info-source-dashboard"].status, "none");
  assert.equal(detail.skillReadinessSummary.bound, 19);
  assert.equal(detail.skillReadinessSummary.none, 4);
  assert.equal(detail.skillReadinessSummary.missing, 0);
  assert.ok(detail.skillReadinessSummary.partial > 0);

  const call = register({ env: {}, webDist: null, installedPacksFn: () => installedPacks });
  const list = await call("GET", "/api/object-documents");
  assert.equal(list.statusCode, 200);
  assert.equal(list.body.skillRuntime.installedPacks, 1);
  assert.equal(list.body.skillRuntime.installedServers, 5);
  const apiDetail = await call("GET", "/api/object-documents/:id", { params: { id: "investment-research-solution" } });
  assert.equal(apiDetail.statusCode, 200);
  assert.equal(apiDetail.body.skillReadiness["macro-cycle-analysis"].status, "partial");

  const failing = register({ env: {}, webDist: null, installedPacksFn: () => { throw new Error("db offline"); } });
  const degraded = await failing("GET", "/api/object-documents");
  assert.equal(degraded.statusCode, 200);
  assert.equal(degraded.body.skillRuntime.installedPacks, 0);
});

test("routes are anonymous GET, no-store, and read the store live on every request", async () => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "facet-objects-live-"));
  fs.cpSync(DEFAULT_OBJECTS_DIR, copy, { recursive: true });
  const call = register({ env: { FACET_OBJECTS_ROOT: copy }, webDist: null });

  const list = await call("GET", "/api/object-documents");
  assert.equal(list.statusCode, 200);
  assert.equal(list.headers["access-control-allow-origin"], "*");
  assert.equal(list.headers["cache-control"], "no-store");
  assert.equal(list.body.ok, true);
  assert.equal(list.body.store.source, "configured");
  assert.equal(list.body.counts.instances, 30);

  const detail = await call("GET", "/api/object-documents/:id", { params: { id: "investment-research-solution" } });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.body.document.blocks.summary.length > 0, true);

  // Mutate the on-disk object; the very next request must reflect it without restart.
  const file = path.join(copy, "instances", "investment-research-solution", "instance.json");
  const inst = JSON.parse(fs.readFileSync(file, "utf8"));
  inst.blocks.summary = "实时读取验证：修改后的摘要";
  inst.version = "1.0.1";
  inst.changelog.push({ version: "1.0.1", change: "测试实时更新", date: "2026-12-28" });
  fs.writeFileSync(file, JSON.stringify(inst, null, 2));

  const updated = await call("GET", "/api/object-documents/:id", { params: { id: "investment-research-solution" } });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.document.blocks.summary, "实时读取验证：修改后的摘要");
  assert.equal(updated.body.document.version, "1.0.1");
  assert.equal(updated.body.document.changelog.at(-1).change, "测试实时更新");

  const missing = await call("GET", "/api/object-documents/:id", { params: { id: "missing-object" } });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.error, "object_document_not_found");

  const broken = register({ env: { FACET_OBJECTS_ROOT: path.join(copy, "no-such-dir") }, webDist: null });
  const unavailable = await broken("GET", "/api/object-documents");
  assert.equal(unavailable.statusCode, 503);
  assert.equal(unavailable.body.ok, false);
});


test("skills catalog gates unknown skills and missing catalog as fail-closed integrity errors", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-objects-skills-"));
  try {
    const store = path.join(tmp, "objects");
    fs.cpSync(DEFAULT_OBJECTS_DIR, store, { recursive: true });
    // 1) 写入一个未知 skill：实例整体应校验失败并给出 SKILL_UNKNOWN。
    const file = path.join(store, "instances", "investment-research-solution", "instance.json");
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    const cap = doc.blocks.capabilities.find((c) => Array.isArray(c.skills) && c.skills.length);
    cap.skills.push("definitely-unknown-skill");
    fs.writeFileSync(file, JSON.stringify(doc, null, 2));
    const bad = buildObjectDocument("investment-research-solution", { dir: store, source: "builtin", env: {} });
    assert.equal(bad.document.integrity.ok, false);
    assert.ok(bad.document.integrity.errors.some((e) => e.code === "SKILL_UNKNOWN"));
    const badLib = buildObjectLibrary({ dir: store, source: "builtin", env: {}, webDist: null });
    assert.ok(badLib.counts.invalidInstances >= 1);

    // 2) 删除技能目录：凡是带 skills/toolkits 引用的实例都不得通过校验。
    fs.rmSync(path.join(store, "skills-catalog.json"));
    const noCatalog = buildObjectLibrary({ dir: store, source: "builtin", env: {}, webDist: null });
    assert.equal(noCatalog.skillCatalog, null);
    assert.equal(noCatalog.counts.skillCatalogSkills, 0);
    assert.ok(noCatalog.counts.invalidInstances > 0);
    const missing = buildObjectDocument("investment-research-solution", { dir: store, source: "builtin", env: {} });
    assert.ok(missing.document.integrity.errors.some((e) => e.code === "SKILL_CATALOG_MISSING"));
    assert.equal(missing.skillCatalog, null);
    assert.equal(missing.skillDetails["macro-cycle-analysis"].missing, true);
    assert.deepEqual(missing.skillReadiness, {});
    assert.equal(missing.skillReadinessSummary.unverified, 20);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("skill coverage triage is fail-closed when the snapshot is missing or stale", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-objects-coverage-triage-"));
  try {
    const store = path.join(tmp, "objects");
    fs.cpSync(DEFAULT_OBJECTS_DIR, store, { recursive: true });
    fs.rmSync(path.join(store, "skill-coverage.json"));
    const missing = buildObjectLibrary({ dir: store, source: "builtin", env: {}, webDist: null });
    assert.equal(missing.skillCoverage.present, false);
    assert.equal(missing.skillCoverage.consistent, false);
    assert.equal(missing.counts.skillCoverageBound, 39);
    assert.equal(missing.counts.skillCoverageUnbound, 57);
    assert.equal(missing.counts.skillCoverageUnregistered, 57);
    assert.deepEqual(missing.skillCoverage.summary.triageKinds, { unregistered: 57 });
    const legal = missing.instances.find((i) => i.id === "law-workbench-solution");
    assert.equal(legal.skillCoverage.triageEntries[0].kind, "unregistered");

    // 恢复快照后写入一条陈旧分诊：分诊条目指向已绑定能力，Tide 侧不再把它算作有效分诊。
    fs.copyFileSync(path.join(DEFAULT_OBJECTS_DIR, "skill-coverage.json"), path.join(store, "skill-coverage.json"));
    const file = path.join(store, "instances", "investment-research-solution", "instance.json");
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    const cap = doc.blocks.capabilities.find((c) => Array.isArray(c.skills) && c.skills.length);
    cap.skills = [];
    fs.writeFileSync(file, JSON.stringify(doc, null, 2));
    const stale = buildObjectLibrary({ dir: store, source: "builtin", env: {}, webDist: null });
    assert.equal(stale.skillCoverage.consistent, false, "snapshot summary no longer matches live instances");
    assert.equal(stale.counts.skillCoverageUnbound, 58);
    assert.equal(stale.counts.skillCoverageUnregistered, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("object library read model merges runtime document ledger and actionables", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-objects-runtime-docs-"));
  try {
    const sprintDir = path.join(tmp, "sprint");
    const dispatchDir = path.join(tmp, "dispatch");
    fs.mkdirSync(sprintDir, { recursive: true });
    fs.mkdirSync(dispatchDir, { recursive: true });
    const pin = "sha256:" + "f".repeat(64);
    fs.writeFileSync(path.join(sprintDir, "sprint-obj-ledger.json"), JSON.stringify({
      schema: "facet-sprint/1",
      sprintId: "sprint-obj-ledger",
      mode: "fast-sprint",
      status: "partially_integrated",
      createdAt: 500,
      updatedAt: 501,
      packets: [{
        id: "pkt-obj-1",
        status: "verify_failed",
        documentResults: [{
          id: "change-summary",
          title: "变更摘要",
          stage: "land",
          scope: "packet",
          required: true,
          format: "object",
          template: { id: "doc-change-summary", version: "1.0.0", digest: pin },
          status: "invalid",
          path: "docs/tide/sprints/sprint-obj-ledger/pkt-obj-1-change-summary",
          object: {
            id: "pkt-obj-1-change-summary",
            status: "draft",
            errors: [{ code: "BLOCK_SCHEMA", path: "$.blocks.summary", message: "字符串长度小于 16" }],
          },
        }],
      }],
    }, null, 2));
    const env = { FACET_OBJECTS_ROOT: DEFAULT_OBJECTS_DIR, FACET_SPRINT_DIR: sprintDir, FACET_DISPATCH_DIR: dispatchDir };
    const call = register({ env, webDist: null });
    const list = await call("GET", "/api/object-documents");
    assert.equal(list.statusCode, 200, JSON.stringify(list.body));
    assert.equal(list.body.counts.runtimeDocumentRuns, 1);
    assert.equal(list.body.counts.runtimeDocuments, 1);
    assert.equal(list.body.counts.runtimeDocumentInvalid, 1);
    assert.equal(list.body.counts.runtimeDocumentActionable, 1);
    assert.equal(list.body.runtimeDocuments.summary.total, 1);
    assert.equal(list.body.runtimeDocuments.summary.remediationCounts.fix_document, 1);
    assert.equal(list.body.runtimeDocuments.byMode["fast-sprint"].invalid, 1);
    assert.equal(list.body.runtimeDocuments.byMode["fast-sprint"].actionable, 1);
    assert.equal(list.body.runtimeDocuments.byTemplate["doc-change-summary@1.0.0"].invalid, 1);
    assert.equal(list.body.runtimeDocuments.byWorkstream["(standalone)"].mode, "fast-sprint");
    assert.equal(list.body.runtimeDocuments.byWorkstream["(standalone)"].invalid, 1);
    assert.equal(list.body.runtimeDocuments.byWorkstream["(standalone)"].documents, undefined);
    assert.equal(list.body.runtimeDocuments.actionables.length, 1);
    assert.equal(list.body.runtimeDocuments.actionables[0].documentId, "change-summary");
    assert.equal(list.body.runtimeDocuments.actionables[0].remediation.action, "fix_document");
    assert.equal(list.body.runtimeDocuments.actionables[0].remediation.fields[0].path, "$.blocks.summary");
    assert.equal(list.body.runtimeDocuments.actionables[0].objectIssues[0].path, "$.blocks.summary");
    const fastSprint = list.body.modes.find((m) => m.id === "fast-sprint");
    assert.equal(fastSprint.runtime.runs, 1);
    assert.equal(fastSprint.runtime.invalid, 1);
    assert.equal(fastSprint.runtime.actionable, 1);
    assert.equal(list.body.modes.find((m) => m.id === "tdd")?.runtime, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
