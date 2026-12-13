// Link coverage audit (openspec: knowledge-link-coverage). Read-only.

import fs from "node:fs";
import path from "node:path";
import { splitFrontmatter, conceptIdFromRel, extractLinks, resolveLink } from "../knowledge-okf.js";
import { listConceptFiles } from "../knowledge-map.js";

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const bundleDir = path.resolve(argValue("--bundle", process.env.KNOWLEDGE_DIR || "knowledge"));

const pages = new Map();
for (const rel of listConceptFiles(bundleDir)) {
  try {
    const page = splitFrontmatter(fs.readFileSync(path.join(bundleDir, rel), "utf8"));
    if (!page.frontmatter?.type) continue;
    const id = conceptIdFromRel(rel);
    pages.set(id, { id, rel, title: String(page.frontmatter.title || id), type: page.frontmatter.type, body: page.body, related: page.frontmatter.related || [] });
  } catch {
    // skip
  }
}
const ids = new Set(pages.keys());
const out = new Map();
const inn = new Map();
const add = (from, to) => {
  if (!out.has(from)) out.set(from, new Set());
  out.get(from).add(to);
  if (!inn.has(to)) inn.set(to, new Set());
  inn.get(to).add(from);
};
for (const p of pages.values()) {
  for (const l of extractLinks(p.body)) {
    const r = resolveLink(p.rel, l.target);
    if (r.kind === "concept" && ids.has(r.id)) add(p.id, r.id);
  }
  for (const id of p.related) if (ids.has(id)) add(p.id, id);
}

// Reachability from any MOC page.
const seen = new Set([...pages.values()]
  .filter((p) => String(p.type).toLowerCase() === "moc")
  .map((p) => p.id));
const queue = [...seen];
while (queue.length) {
  const cur = queue.shift();
  for (const n of out.get(cur) || []) {
    if (!seen.has(n)) {
      seen.add(n);
      queue.push(n);
    }
  }
}

const orphans = [...pages.values()].filter((p) => (out.get(p.id)?.size || 0) === 0 && (inn.get(p.id)?.size || 0) === 0).map((p) => p.id);
const unreachable = [...pages.keys()].filter((id) => !seen.has(id));

// Candidate pairs by shared title tokens (≥2), excluding existing edges.
const tokens = (p) => new Set(p.title.toLowerCase().split(/[^a-z0-9一-鿿]+/).filter((t) => t.length >= 3));
const list = [...pages.values()];
const candidates = [];
for (let i = 0; i < list.length; i++) {
  const a = list[i];
  const ta = tokens(a);
  if (!ta.size) continue;
  for (let j = i + 1; j < list.length; j++) {
    const b = list[j];
    if (out.get(a.id)?.has(b.id) || out.get(b.id)?.has(a.id)) continue;
    const shared = [...tokens(b)].filter((t) => ta.has(t));
    if (shared.length >= 2) candidates.push({ pair: [a.id, b.id], shared });
  }
}
candidates.sort((x, y) => y.shared.length - x.shared.length);

console.log(`[link-audit] concepts=${pages.size} edges=${[...out.values()].reduce((n, s) => n + s.size, 0)}`);
console.log(`[link-audit] mocReachable=${pages.size - unreachable.length} unreachable=${unreachable.length} orphans=${orphans.length}`);
console.log(`[link-audit] orphan sample: ${orphans.slice(0, 10).join(", ") || "-"}`);
console.log(`[link-audit] candidate pairs (>=2 shared title tokens): ${candidates.length}`);
for (const c of candidates.slice(0, 20)) console.log(`  ${c.pair[0]} <-> ${c.pair[1]}  [${c.shared.join(",")}]`);
