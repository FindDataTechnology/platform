// Docs -> OKF bundle import (openspec: knowledge-onboarding-upkeep).
//
// Curated onboarding: only the documented source set (docs/, docs/adr/,
// CONTEXT.md) plus explicitly named openspec capability specs are imported.
// Idempotent by source path: a second run leaves unchanged files byte-identical.
// After import the reserved index.md map is regenerated. No DB, no server.
//
// Usage:
//   node scripts/knowledge-import.mjs [repoRoot] [bundleDir] [--specs cap1,cap2]

import fs from "node:fs";
import path from "node:path";
import { splitFrontmatter, dumpPage } from "../knowledge-okf.js";
import { generateIndexMap } from "../knowledge-map.js";

const args = process.argv.slice(2);
const specsIdx = args.indexOf("--specs");
const specList = specsIdx >= 0 ? (args[specsIdx + 1] || "").split(",").map((s) => s.trim()).filter(Boolean) : [];
const positional = args.filter((a, i) => !a.startsWith("--") && i !== specsIdx + 1);

const repoRoot = path.resolve(positional[0] || ".");
const bundleDir = path.resolve(
  positional[1] || process.env.KNOWLEDGE_DIR || path.join(process.env.PLATFORM_DATA_DIR || repoRoot, "knowledge"),
);

// Documented curated set. `openspec/specs` is NOT walked wholesale; only named
// capabilities are imported.
const BASE_SOURCES = ["docs", "docs/adr"];
const BASE_FILES = ["CONTEXT.md"];

function slugFor(rel) {
  return rel
    .replace(/\.md$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9/-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function idFor(rel) {
  const slug = slugFor(rel);
  if (rel === "CONTEXT.md") return "context";
  if (rel.startsWith("openspec/specs/")) return `specs/${slug.split("/")[2] || "spec"}`;
  if (rel.startsWith("docs/")) return slug.slice("docs/".length);
  return slug;
}

function typeFor(rel) {
  if (/(^|\/)adr\//.test(rel) || /decision/i.test(rel)) return "Decision";
  if (/context\.md$/i.test(rel)) return "Explanation";
  if (/runbook|on-?call/i.test(rel)) return "Runbook";
  if (/how-?to|guide|tutorial/i.test(rel)) return "Howto";
  if (/(^|\/)(index|moc)\.md$/i.test(rel) || /(^|\/)map\.md$/i.test(rel)) return "Index";
  return "Reference";
}

function titleFor(rel, body) {
  const h1 = body.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim();
  return path.basename(rel, ".md").replace(/[-_]/g, " ");
}

function walkDocs(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkDocs(abs, base, out);
    else if (ent.isFile() && ent.name.endsWith(".md")) {
      out.push(path.relative(base, abs).split(path.sep).join("/"));
    }
  }
  return out;
}

function curatedCandidates(root) {
  const found = new Set();
  for (const sub of BASE_SOURCES) {
    for (const rel of walkDocs(path.join(root, sub), root)) found.add(rel);
  }
  for (const name of BASE_FILES) {
    if (fs.existsSync(path.join(root, name))) found.add(name);
  }
  const wanted = new Set(specList.map((cap) => `openspec/specs/${cap}/spec.md`));
  for (const rel of wanted) {
    if (fs.existsSync(path.join(root, rel))) found.add(rel);
  }
  return [...found].sort();
}

function skippedSpecs(root) {
  if (!specList.length) return { count: 0, names: [] };
  const wanted = new Set(specList);
  const all = fs.existsSync(path.join(root, "openspec/specs"))
    ? fs.readdirSync(path.join(root, "openspec/specs"), { withFileTypes: true })
        .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, "openspec/specs", e.name, "spec.md")))
        .map((e) => e.name)
    : [];
  const names = all.filter((n) => !wanted.has(n));
  return { count: names.length, names: names.slice(0, 10) };
}

function insideBundle(target) {
  const root = path.resolve(bundleDir) + path.sep;
  return path.resolve(target).startsWith(root);
}

const candidates = curatedCandidates(repoRoot);
let imported = 0;
let unchanged = 0;
const errors = [];

for (const rel of candidates) {
  try {
    const abs = path.join(repoRoot, rel);
    const raw = fs.readFileSync(abs, "utf8");
    const parsed = splitFrontmatter(raw);
    const body = parsed.hasFrontmatter ? parsed.body : raw;
    const id = idFor(rel);
    const target = path.join(bundleDir, `${id}.md`);
    if (!insideBundle(target)) {
      errors.push(`${rel}: resolved outside bundle`);
      continue;
    }
    const previous = fs.existsSync(target) ? splitFrontmatter(fs.readFileSync(target, "utf8")) : null;
    const frontmatter = {
      type: typeFor(rel),
      title: parsed.frontmatter.title || titleFor(rel, body),
      description: parsed.frontmatter.description || `导入自 ${rel}`,
      status: "stable",
      // Keep the first import time so an unchanged source is byte-identical.
      generated: previous?.frontmatter?.generated || { by: "process:docs-import", at: new Date().toISOString() },
      sources: [{ id: slugFor(rel), resource: rel, title: rel }],
    };
    // Curated fields survive a re-import: body links cannot carry them.
    for (const key of ["related", "visibility"]) {
      if (previous?.frontmatter?.[key] !== undefined) frontmatter[key] = previous.frontmatter[key];
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const next = dumpPage({ frontmatter, body });
    if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === next) {
      unchanged++;
      continue;
    }
    fs.writeFileSync(target, next, "utf8");
    imported++;
  } catch (err) {
    errors.push(`${rel}: ${err.message}`);
  }
}

const map = generateIndexMap(bundleDir);
const skipped = skippedSpecs(repoRoot);
console.log(
  `[knowledge-import] ${imported} imported, ${unchanged} unchanged, ${errors.length} error(s) -> ${bundleDir}`,
);
console.log(`[knowledge-import] index.md lists ${map.count} concept(s)`);
console.log(
  `[knowledge-import] curated ${candidates.length} candidate(s); ` +
    `${specList.length} spec(s) selected, ${skipped.count} spec(s) skipped` +
    (skipped.names.length ? ` (e.g. ${skipped.names.join(", ")})` : ""),
);
for (const e of errors) console.error(`[knowledge-import] ${e}`);
process.exit(errors.length ? 1 : 0);
