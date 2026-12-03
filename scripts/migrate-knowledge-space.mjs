#!/usr/bin/env node
// scope-team-knowledge-boundary 5.1: legacy knowledge pages have no `project`
// (space), so under the new boundary they read as the shared bucket. This
// stamps them into an explicit account-default space WITHOUT touching any
// other byte (the owner survives). Dry-run by default; --apply writes a
// manifest, and --revert removes exactly the lines this run inserted, so the
// migration is byte-reversible.
//
// Usage:
//   node scripts/migrate-knowledge-space.mjs --space account-default          # dry run
//   node scripts/migrate-knowledge-space.mjs --space account-default --apply
//   node scripts/migrate-knowledge-space.mjs --revert [--apply]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MANIFEST = ".knowledge-space-migration.json";
const RESERVED = new Set(["index.md", "log.md"]);
const OPEN = "---\n";

function pages(dir, rel = "", out = []) {
  let entries;
  try {
    entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const child = rel ? path.join(rel, ent.name) : ent.name;
    if (ent.isDirectory()) pages(dir, child, out);
    else if (ent.isFile() && ent.name.endsWith(".md") && !RESERVED.has(ent.name)) out.push(child);
  }
  return out;
}

function frontmatterEnd(text) {
  if (!text.startsWith(OPEN)) return -1;
  const close = text.indexOf("\n---", OPEN.length - 1);
  return close < 0 ? -1 : close + 1;
}

export function stampSpace({ dir, space, apply = false } = {}) {
  const id = String(space ?? "").trim();
  if (!id) throw new Error("--space is required (a non-empty knowledge-space id)");
  const line = `project: ${JSON.stringify(id)}\n`;
  const stamped = [];
  for (const rel of pages(dir)) {
    const abs = path.join(dir, rel);
    const text = fs.readFileSync(abs, "utf8");
    const end = frontmatterEnd(text);
    if (end < 0) continue;
    if (/^project\s*:/m.test(text.slice(OPEN.length, end))) continue;
    if (apply) fs.writeFileSync(abs, `${OPEN}${line}${text.slice(OPEN.length)}`);
    stamped.push(rel);
  }
  if (apply && stamped.length) {
    fs.writeFileSync(path.join(dir, MANIFEST), `${JSON.stringify({ space: id, files: stamped }, null, 2)}\n`);
  }
  return { space: id, files: stamped, applied: apply };
}

export function revertSpace({ dir, apply = false } = {}) {
  const manifestPath = path.join(dir, MANIFEST);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const line = `project: ${JSON.stringify(manifest.space)}\n`;
  const reverted = [];
  const skipped = [];
  for (const rel of manifest.files ?? []) {
    const abs = path.join(dir, rel);
    const text = fs.readFileSync(abs, "utf8");
    // Only the exact line we inserted at the top is ours; anything else means
    // the page changed since the migration and we leave it alone.
    if (!text.startsWith(`${OPEN}${line}`)) {
      skipped.push(rel);
      continue;
    }
    if (apply) fs.writeFileSync(abs, `${OPEN}${text.slice(OPEN.length + line.length)}`);
    reverted.push(rel);
  }
  if (apply && !skipped.length) fs.rmSync(manifestPath);
  return { space: manifest.space, files: reverted, skipped, applied: apply };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const revert = args.includes("--revert");
  const spaceAt = args.indexOf("--space");
  const dirAt = args.indexOf("--dir");
  const dir = dirAt >= 0 ? path.resolve(args[dirAt + 1]) : process.env.KNOWLEDGE_DIR || path.join(process.env.PLATFORM_DATA_DIR || process.cwd(), "knowledge");
  const result = revert
    ? revertSpace({ dir, apply })
    : stampSpace({ dir, space: spaceAt >= 0 ? args[spaceAt + 1] : "", apply });
  console.log(JSON.stringify({ ...result, dir, mode: revert ? "revert" : "stamp" }, null, 2));
}
