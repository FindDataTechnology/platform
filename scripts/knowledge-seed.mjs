// Knowledge seed (openspec: knowledge-seed-and-eval).
//
// Config-driven, idempotent: imports the curated repository set through the
// existing importer, then writes curated MOC pages and regenerates index.md.
// No DB, no server.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { splitFrontmatter, dumpPage, conceptIdFromRel, extractLinks, resolveLink } from "../knowledge-okf.js";
import { generateIndexMap, listConceptFiles } from "../knowledge-map.js";

const args = process.argv.slice(2);
const argValue = (name, fallback = null) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const repoRoot = path.resolve(argValue("--repo", "."));
const bundleDir = path.resolve(
  argValue("--bundle", process.env.KNOWLEDGE_DIR || path.join(process.env.PLATFORM_DATA_DIR || repoRoot, "knowledge")),
);
const configPath = path.resolve(argValue("--config", path.join(repoRoot, "scripts", "knowledge-seed.config.json")));

if (!fs.existsSync(configPath)) {
  console.error(`[knowledge-seed] config not found: ${configPath}`);
  process.exit(2);
}
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
if (!Array.isArray(config.specs) || !Array.isArray(config.mocs)) {
  console.error("[knowledge-seed] config must declare specs[] and mocs[]");
  process.exit(2);
}

console.log(`[knowledge-seed] config ${configPath}`);
console.log(`[knowledge-seed] sources=${(config.sources || []).join(",")} specs=${config.specs.length}`);

const importer = path.join(repoRoot, "scripts", "knowledge-import.mjs");
const run = spawnSync(
  process.execPath,
  [importer, repoRoot, bundleDir, "--specs", config.specs.join(",")],
  { encoding: "utf8", env: { ...process.env, KNOWLEDGE_DIR: bundleDir } },
);
if (run.stdout) process.stdout.write(run.stdout);
if (run.stderr) process.stderr.write(run.stderr);
if (run.status !== 0) process.exit(run.status ?? 1);

// Resolve the current concept ids so MOCs only link to real pages.
const ids = [];
for (const rel of listConceptFiles(bundleDir)) {
  try {
    const page = splitFrontmatter(fs.readFileSync(path.join(bundleDir, rel), "utf8"));
    if (page.frontmatter?.type) ids.push(conceptIdFromRel(rel));
  } catch {
    // unreadable page is skipped
  }
}

let written = 0;
for (const moc of config.mocs) {
  if (!moc.id || !moc.title || !moc.match) {
    console.error("[knowledge-seed] moc entries need id/title/match");
    process.exit(2);
  }
  const match = moc.match;
  const members = ids
    .filter((id) => id !== moc.id && !id.startsWith("maps/"))
    .filter((id) => (match.prefix ? id.startsWith(match.prefix) : true))
    .filter((id) => (match.contains ? id.toLowerCase().includes(String(match.contains).toLowerCase()) : true))
    .sort()
    .slice(0, 80);
  if (!members.length) {
    console.warn(`[knowledge-seed] MOC ${moc.id}: no members matched, skipped`);
    continue;
  }
  const rel = `${moc.id}.md`;
  const previous = fs.existsSync(path.join(bundleDir, rel))
    ? splitFrontmatter(fs.readFileSync(path.join(bundleDir, rel), "utf8"))
    : null;
  const body = [
    `# ${moc.title}`,
    "",
    moc.description || "",
    "",
    ...members.map((id) => `- [${id}](/${id}.md)`),
    "",
  ].join("\n");
  const frontmatter = {
    type: "MOC",
    title: moc.title,
    description: moc.description || moc.title,
    status: "stable",
    generated: previous?.frontmatter?.generated || { by: "process:knowledge-seed", at: new Date().toISOString() },
  };
  const next = dumpPage({ frontmatter, body });
  const abs = path.join(bundleDir, rel);
  if (fs.existsSync(abs) && fs.readFileSync(abs, "utf8") === next) continue;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, next, "utf8");
  written++;
}

// Curated related edges: validated after import, idempotent writes.
const known = new Set(ids.concat((config.mocs || []).map((m) => m.id)));
let relatedChanged = 0;
for (const [source, targets] of Object.entries(config.related || {})) {
  if (!known.has(source)) {
    console.error(`[knowledge-seed] related source not in bundle: ${source}`);
    process.exit(2);
  }
  for (const t of targets) {
    if (!known.has(t)) {
      console.error(`[knowledge-seed] related target not in bundle: ${source} -> ${t}`);
      process.exit(2);
    }
  }
  const rel = `${source}.md`;
  const abs = path.join(bundleDir, rel);
  const page = splitFrontmatter(fs.readFileSync(abs, "utf8"));
  const nextList = [...new Set(targets)].sort();
  const current = Array.isArray(page.frontmatter.related) ? page.frontmatter.related : [];
  if (current.length === nextList.length && current.every((v, i) => v === nextList[i])) continue;
  const next = dumpPage({ frontmatter: { ...page.frontmatter, related: nextList }, body: page.body });
  fs.writeFileSync(abs, next, "utf8");
  relatedChanged++;
}

// Count resolved links across the bundle (provenance-independent).
let links = 0;
const allIds = new Set(ids.concat(config.mocs.map((m) => m.id)));
for (const rel of listConceptFiles(bundleDir)) {
  try {
    const page = splitFrontmatter(fs.readFileSync(path.join(bundleDir, rel), "utf8"));
    for (const l of extractLinks(page.body)) {
      const r = resolveLink(rel, l.target);
      if (r.kind === "concept" && allIds.has(r.id)) links++;
    }
  } catch {
    // skip
  }
}
const map = generateIndexMap(bundleDir);
console.log(`[knowledge-seed] MOC pages written ${written}; related updated ${relatedChanged}; map lists ${map.count}; resolved links ${links}`);
