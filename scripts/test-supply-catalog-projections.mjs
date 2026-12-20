// ── Blueprint species projection tests (platform-blueprint-catalog 1.x) ─────
//
// 契约（openspec: platform-blueprint-catalog）：
//   · component ← capability-index（9 条）+ agent 指南的 "When to use" 首句；
//   · domain    ← 16 域，internal 域排除且计数注明；evidence.checked_at 随条目走；
//   · capability← 13 能力轴（tide-orchestration 计入），internal entry 保留但标注；
//   · 三投影器纯函数：形状不符 dropped 计数并点名，不造 id；
//   · 源缺失（null/undefined）→ { entries: [], source: "unavailable" }，不抛错。
//
// 只装配纯函数（facet/supply-catalog.js 与 scripts/plaza-export.mjs），不建
// express（本机基线没装 express，这个文件必须能单跑拿红绿）。
//
//   node --test scripts/test-supply-catalog-projections.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import {
  projectComponentEntries,
  projectDomainEntries,
  projectCapabilityEntries,
  guideWhenToUse,
  blueprintSlug,
  SUPPLY_SPECIES,
  SUPPLY_SPECIES_VERSION,
  SEARCH_SPECIES,
} from "../facet/supply-catalog.js";
import { speciesSlug } from "./plaza-export.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

const INDEX = readJson(join(REPO, "packages/facet-components/schemas/capability-index.json"));
const DOMAINS = readJson(join(REPO, "web/public/domains.json"));
const CAPS = readJson(join(REPO, "site-plaza/capability-domains.json"));

/** Guide texts keyed by the index's guidePath, read from the package root. */
function loadGuides(index) {
  const out = {};
  for (const c of index.components) {
    if (!c.guidePath || out[c.guidePath]) continue;
    out[c.guidePath] = readFileSync(join(REPO, "packages/facet-components", c.guidePath), "utf8");
  }
  return out;
}
const GUIDES = loadGuides(INDEX);

// ── species metadata ────────────────────────────────────────────────────────

test("species enumeration: ten species, version 4 (three blueprint species added)", () => {
  assert.deepEqual(SUPPLY_SPECIES, ["pack", "skill", "mcp", "facade", "data-anchor", "bench-asset", "plugin", "component", "domain", "capability"]);
  assert.equal(SUPPLY_SPECIES_VERSION, 4);
  // 跨物种搜索可达：三新物种在枚举里（无 searcher 时如实报 not_searchable，不消失）。
  for (const s of ["component", "domain", "capability"]) assert.ok(SEARCH_SPECIES.includes(s), s);
});

test("slug agreement: the module's species address matches the exporter's", () => {
  for (const [species, id] of [["component", "Data Table"], ["domain", "serious-text"], ["capability", "data-intelligence"]]) {
    assert.equal(blueprintSlug(species, id), speciesSlug(species, id), `${species}:${id}`);
  }
});

// ── 1.1 component ───────────────────────────────────────────────────────────

test("component: nine in, nine out, brief/whenToUse/provenance on every entry", () => {
  const out = projectComponentEntries(INDEX, GUIDES);
  assert.equal(out.source, "facet-components");
  assert.equal(out.entries.length, 9);
  assert.equal(out.entries.length, INDEX.components.length);
  assert.equal(out.dropped, 0);
  assert.equal(out.coerced, 0);
  for (const e of out.entries) {
    assert.match(e.id, /^component:/);
    assert.equal(e.category, "component");
    assert.ok(e.canonical.brief.trim(), `${e.id} brief`);
    assert.ok(e.whenToUse.trim(), `${e.id} whenToUse`);
    assert.equal(e.provenance.source, "facet-components");
    assert.equal(e.provenance.updatedAt, INDEX.version); // 包版本就是该条目的 as-of
    for (const l of ["zh-CN", "en", "es", "fr", "ja"]) assert.ok(e.human[l].name, `${e.id} human.${l}.name`);
  }
});

test("component: whenToUse is the guide's own first 'When to use' sentence", () => {
  const out = projectComponentEntries(INDEX, GUIDES);
  const table = out.entries.find((e) => e.id === "component:data-table");
  const guide = GUIDES["docs/for-agents/data-table.md"];
  const section = guide.split("## When to use")[1].split("## When NOT to use")[0];
  const firstBullet = section.split("\n").find((l) => l.trim().startsWith("- ")).slice(2).trim();
  assert.equal(table.whenToUse, firstBullet);
});

test("component: a shared guide serves two entries, each keyed by its own id", () => {
  const out = projectComponentEntries(INDEX, GUIDES);
  const grid = out.entries.find((e) => e.id === "component:dashboard-grid");
  const kpi = out.entries.find((e) => e.id === "component:kpi-row");
  assert.ok(grid && kpi);
  assert.equal(kpi.guidePath, grid.guidePath);
  assert.equal(kpi.whenToUse, grid.whenToUse); // 同一指南同一句，但条目 id 不同
  assert.notEqual(kpi.slug, grid.slug);
});

test("component: a guide with no 'When to use' section is dropped and named, never invented", () => {
  const index = {
    version: "9.9.9",
    components: [
      { id: "ok-one", name: "Ok", description: "Fine.", guidePath: "docs/for-agents/ok.md" },
      { id: "no-guide", name: "No guide", description: "Fine.", guidePath: "docs/for-agents/missing.md" },
      { id: "no-section", name: "No section", description: "Fine.", guidePath: "docs/for-agents/bare.md" },
      { id: "", description: "no id" },
      { id: "no-brief", name: "No brief", guidePath: "docs/for-agents/ok.md" },
    ],
  };
  const out = projectComponentEntries(index, {
    "docs/for-agents/ok.md": "# Ok\n\n## When to use\n\n- Use it for the ok case.\n",
    "docs/for-agents/bare.md": "# Bare\n\n## Purpose\n\nnothing here.\n",
  });
  assert.equal(out.entries.length, 1);
  assert.equal(out.dropped, 4);
  assert.deepEqual(out.droppedRows.map((r) => r.id), ["no-guide", "no-section", null, "no-brief"]);
  assert.match(out.droppedRows[0].reason, /missing\.md/);
  assert.match(out.droppedRows[1].reason, /When to use/);
});

test("component: expiring locales are counted as fallbacks, not as coercion", () => {
  const out = projectComponentEntries(INDEX, GUIDES);
  // 指南只有英文：zh-CN/es/fr/ja 四个槽位是源文本兜底（如实计数，不红导出）。
  assert.equal(out.fallbackLocales["zh-CN"], 9);
  assert.equal(out.fallbackLocales.es, 9);
  assert.equal(out.fallbackLocales.en, undefined); // en 是源语言，不算兜底
  assert.equal(out.coerced, 0);
});

// ── 1.2 domain ──────────────────────────────────────────────────────────────

test("domain: public 15 in, internal 1 out and counted (no leak)", () => {
  const out = projectDomainEntries(DOMAINS);
  const internal = DOMAINS.domains.filter((d) => d.visibility === "internal");
  assert.equal(internal.length, 1); // 载荷现状：yizuo-platform
  assert.equal(out.entries.length, DOMAINS.domains.length - internal.length);
  assert.equal(out.excludedInternal, internal.length);
  assert.equal(out.dropped, 0);
  const ids = out.entries.map((e) => e.id);
  for (const d of internal) assert.ok(!ids.includes(`domain:${d.id}`), `${d.id} leaked`);
  assert.deepEqual(ids, DOMAINS.domains.filter((d) => d.visibility !== "internal").map((d) => `domain:${d.id}`));
});

test("domain: evidence.checked_at rides on provenance; a missing one is 'unknown'", () => {
  const out = projectDomainEntries(DOMAINS);
  for (const e of out.entries) {
    const src = DOMAINS.domains.find((d) => `domain:${d.id}` === e.id);
    assert.equal(e.provenance.source, "domain-catalog");
    assert.equal(e.provenance.updatedAt, src.evidence.checked_at);
  }
  const fabricated = projectDomainEntries({
    domains: [{ id: "no-ev", visibility: "public", label: "无证据", tagline: "t", dossier: { problem: "p" } }],
  });
  assert.equal(fabricated.entries.length, 1);
  assert.equal(fabricated.entries[0].provenance.updatedAt, "unknown");
});

test("domain: human carries the payload's own five-locale posture (zh repeated, no invention)", () => {
  const out = projectDomainEntries(DOMAINS);
  const e = out.entries.find((x) => x.id === "domain:serious-text");
  const src = DOMAINS.domains.find((d) => d.id === "serious-text");
  assert.equal(e.human["zh-CN"].name, src.label);
  assert.equal(e.human.en.name, src.label_en);
  assert.equal(e.human.ja.name, src.label); // 载荷现状：非中英回退中文
  assert.equal(out.fallbackLocales.es, out.entries.length);
  assert.equal(e.canonical.brief, src.dossier.problem_en);
  assert.match(e.whenToUse, /Access: public\.$/);
});

// ── 1.3 capability ──────────────────────────────────────────────────────────

test("capability: thirteen axes in, thirteen out, internal entry kept and marked", () => {
  const out = projectCapabilityEntries(CAPS);
  assert.equal(out.entries.length, 13);
  assert.equal(out.entries.length, CAPS.domains.length);
  assert.equal(out.dropped, 0);
  const internal = out.entries.filter((e) => e.entryKind === "internal");
  assert.equal(internal.length, CAPS.domains.filter((d) => d.entry && d.entry.kind === "internal").length);
  for (const e of out.entries) {
    assert.match(e.id, /^capability:/);
    assert.equal(e.provenance.source, "capability-domains");
    assert.equal(e.provenance.updatedAt, CAPS.generatedAt);
    assert.ok(e.human["zh-CN"].name && e.human.en.name);
  }
  const crawl = out.entries.find((e) => e.id === "capability:crawl-platform");
  assert.equal(crawl.entryKind, "internal");
  assert.equal(crawl.canonical.brief, CAPS.domains.find((d) => d.slug === "crawl-platform").summary.en);
});

// ── 1.4 缺源退化 ────────────────────────────────────────────────────────────

test("all three projectors: absent source degrades to empty + unavailable, never throws", () => {
  for (const [fn, args] of [
    [projectComponentEntries, [null, GUIDES]],
    [projectComponentEntries, [INDEX, null]],
    [projectDomainEntries, [null]],
    [projectCapabilityEntries, [null]],
  ]) {
    const out = fn(...args);
    assert.deepEqual(out.entries, []);
    assert.equal(out.source, "unavailable");
    assert.equal(out.dropped, 0);
  }
});

test("a present-but-malformed source is named, not silently empty", () => {
  const out = projectDomainEntries({ nope: true });
  assert.deepEqual(out.entries, []);
  assert.match(out.malformed, /domains\[\]/);
});

// ── guide extractor unit ────────────────────────────────────────────────────

test("guideWhenToUse: first bullet, whole sentence, capped without a dangling connector", () => {
  assert.equal(
    guideWhenToUse("# X\n\n## When to use\n\n- First line is the one.\n- Second.\n\n## When NOT to use\n\n- Never.\n"),
    "First line is the one.",
  );
  assert.equal(guideWhenToUse("## Purpose\n\nno section"), null);
  assert.equal(guideWhenToUse("## When to use\n\n## When NOT to use\n\n- x"), null);
  const long = guideWhenToUse(`## When to use\n\n- ${"word ".repeat(80)}\n`);
  assert.ok(long.length <= 201, `len=${long.length}`);
  assert.match(long, /[.。!?…]$/);
});
