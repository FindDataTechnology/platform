#!/usr/bin/env node
// Backfill `created:` into openspec/changes/<id>/.openspec.yaml for active
// changes that lack it, using the git first-add date of the change dir.
//
// openspec's scaffolder writes only `schema:`/`skip_specs:`, so every change it
// minted read as legacy (created=null) and the story gate never fired
// (measured 2026-12-14: 33/85 active changes). check-product-blueprint.mjs now
// has the same git fallback at read time; this script makes the DATA agree with
// the mechanism so the field is visible in the file a human opens.
//
// Idempotent: a second run finds nothing to write. `--dry-run` writes nothing
// and prints the pending list. Uncommitted change dirs are skipped (no git
// date), as are dirs with no .openspec.yaml at all — the read-time fallback
// covers those and inventing an `schema: spec-driven` line here could change
// how `openspec validate` sees them.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadChanges } from "./check-product-blueprint.mjs";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const rootIdx = argv.indexOf("--root");
const root = rootIdx >= 0 ? path.resolve(argv[rootIdx + 1] ?? ".") : path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const pending = [];
for (const row of loadChanges(root)) {
  if (row.archived || !row.created) continue;
  const meta = path.join(row.dir, ".openspec.yaml");
  if (!existsSync(meta)) continue;
  const text = readFileSync(meta, "utf8");
  if (/^created:\s*\d{4}-\d{2}-\d{2}\s*$/m.test(text)) continue;
  pending.push({ changeId: row.changeId, created: row.created, meta, text });
}

if (pending.length === 0) {
  console.log("没有待回填的 change（created 全部在场）");
  process.exit(0);
}

for (const row of pending) {
  console.log(`${dryRun ? "[dry-run] " : ""}${row.changeId} → created: ${row.created}`);
  if (dryRun) continue;
  const sep = row.text.endsWith("\n") ? "" : "\n";
  writeFileSync(row.meta, `${row.text}${sep}created: ${row.created}\n`);
}
console.log(`共 ${pending.length} 个${dryRun ? "（dry-run 未写盘）" : "已回填"}`);
