// Docs → OKF bundle import (openspec: knowledge-wiki-okf, P5 dogfood).
//
// Maps a repo's prose docs into concepts by house type, copying the content and
// recording the source path. Idempotent by source path: a second run rewrites
// the same file with the same values. No DB, no server — the server rebuilds
// the derived index on startup.
//
// Usage: node scripts/knowledge-import.mjs [repoRoot] [bundleDir]

import fs from "node:fs";
import path from "node:path";
import { splitFrontmatter, dumpPage } from "../knowledge-okf.js";

const repoRoot = path.resolve(process.argv[2] || ".");
const bundleDir = path.resolve(
  process.argv[3] || process.env.KNOWLEDGE_DIR || path.join(process.env.PLATFORM_DATA_DIR || repoRoot, "knowledge"),
);

function slugFor(rel) {
  return rel
    .replace(/\.md$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9/-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function typeFor(rel) {
  if (/(^|\/)adr\//.test(rel) || /decision/i.test(rel)) return "Decision";
  if (/context\.md$/i.test(rel)) return "Explanation";
  if (/how-?to|guide|runbook/i.test(rel)) return "Howto";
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

function candidates(root) {
  const found = new Set();
  for (const sub of ["docs", "docs/adr", "openspec/specs"]) {
    for (const rel of walkDocs(path.join(root, sub), root)) {
      if (sub === "openspec/specs" && !rel.endsWith("/spec.md")) continue;
      found.add(rel);
    }
  }
  for (const name of ["CONTEXT.md"]) {
    if (fs.existsSync(path.join(root, name))) found.add(name);
  }
  return [...found].filter((rel) => !/node_modules|\.git\//.test(rel));
}

let imported = 0;
let skipped = 0;
for (const rel of candidates(repoRoot)) {
  const abs = path.join(repoRoot, rel);
  const raw = fs.readFileSync(abs, "utf8");
  const parsed = splitFrontmatter(raw);
  const body = parsed.hasFrontmatter ? parsed.body : raw;
  const id = `docs/${slugFor(rel)}`;
  const target = path.join(bundleDir, `${id}.md`);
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
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const next = dumpPage({ frontmatter, body });
  if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === next) {
    skipped++;
    continue;
  }
  fs.writeFileSync(target, next, "utf8");
  imported++;
}

console.log(`[knowledge-import] ${imported} imported, ${skipped} unchanged → ${bundleDir}`);
