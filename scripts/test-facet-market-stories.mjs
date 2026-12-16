#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; invoked by change acceptance.yaml
// facet-market 2 条 ready 故事的场景判据（openspec: facet-market-story-evidence）。
// 证据源：本仓 supply-catalog 常量与 marketplace-json 的单一准入实现。
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story"); const scenario = arg("scenario");
if (!story || !scenario) { console.log("usage: --story <id> --scenario <A1|A2>（acceptance 探针，无参即空跑）"); process.exit(0); }
const fail = (m) => { console.error(`FAIL ${story}.${scenario}: ${m}`); process.exit(1); };

const supply = readFileSync(path.join(ROOT, "facet/supply-catalog.js"), "utf8");
const m = /export const SUPPLY_SPECIES = \[([^\]]+)\]/.exec(supply);
if (!m) fail("supply-catalog.js 找不到 SUPPLY_SPECIES");
const species = m[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);

/** 递归数 loadListedPacks 的定义处数（不含 node_modules/dist）。 */
function countDefinitions(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "dist", "dist-opensource", "archive"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { countDefinitions(p, acc); continue; }
    if (!/\.(mjs|js|ts)$/.test(e.name)) continue;
    const src = readFileSync(p, "utf8");
    if (/function\s+loadListedPacks\s*\(/.test(src)) acc.push(path.relative(ROOT, p));
  }
  return acc;
}

const CHECKS = {
  "us-fm-filter-two-axes.A1": () => {
    if (species.length < 5) fail(`SUPPLY_SPECIES 少于 5 项（${species.length}）`);
    for (const req of ["pack", "skill", "mcp"]) if (!species.includes(req)) fail(`物种集合缺 ${req}`);
    return `SUPPLY_SPECIES ${species.length} 项含 pack/skill/mcp`;
  },
  "us-fm-filter-two-axes.A2": () => {
    // 两轴真源（2026-12-16 取证）：物种轴 = supply-catalog 的 SUPPLY_SPECIES
    // （单一常量）；分类轴 = lib/pack-category-lines.js 的归位词。目录面
    // （plugin-catalog / marketplace-json）都从这两处取，不各写一份。
    const lines = readFileSync(path.join(ROOT, "lib/pack-category-lines.js"), "utf8");
    if (!/export function lineOf|lineOf/.test(lines)) fail("pack-category-lines 未见 lineOf（分类轴归位不在）");
    const mj = readFileSync(path.join(ROOT, "facet/marketplace-json.js"), "utf8");
    if (!/lineOf/.test(mj)) fail("marketplace-json 未消费 lineOf（分类轴未接）");
    const pc = readFileSync(path.join(ROOT, "server/plugin-catalog.js"), "utf8");
    if (!/SUPPLY_SPECIES_VERSION/.test(pc)) fail("plugin-catalog 未消费 supply-catalog 的物种版本（物种轴未接）");
    return "两轴各自单一真源并被目录面消费（SUPPLY_SPECIES + lineOf）";
  },
  "us-fm-one-listing-rule.A1": () => {
    const defs = countDefinitions(ROOT);
    if (defs.length !== 1) fail(`loadListedPacks 定义 ${defs.length} 处（应恰好 1：${defs.join(", ")}）`);
    if (!defs[0].includes("marketplace-json")) fail(`唯一实现不在 marketplace-json：${defs[0]}`);
    return "loadListedPacks 唯一实现于 marketplace-json（无第二份拷贝）";
  },
  "us-fm-one-listing-rule.A2": () => {
    const t = readFileSync(path.join(ROOT, "scripts/test-facet-marketplace-repo.mjs"), "utf8");
    if (!/loadListedPacks/.test(t)) fail("repo 测试未调 loadListedPacks（单一性比对不在）");
    if (!/direct/.test(t)) fail("repo 测试未见 direct 对照");
    return "repo 测试真调 loadListedPacks 做 direct 对照（同一准入规则）";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) fail("unknown story/scenario pair");
console.log(`pass ${story}.${scenario}: ${check()}`);
