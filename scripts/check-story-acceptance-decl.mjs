#!/usr/bin/env node
// Validate one change's acceptance.yaml story-scenario declaration.
// Usage: node scripts/check-story-acceptance-decl.mjs <changeId>
// Exit 0 = valid (or no declaration); 1 = invalid (errors printed); 2 = usage/IO.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readAcceptanceDecl, validateAcceptanceDecl } from "../lib/story-evidence-decl.js";
import { loadBlueprints } from "./check-product-blueprint.mjs";

const changeId = process.argv[2];
if (!changeId || changeId.startsWith("--")) {
  console.error("usage: node scripts/check-story-acceptance-decl.mjs <changeId>");
  process.exit(2);
}
const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(repoRoot, "openspec", "changes", changeId);
const decl = readAcceptanceDecl(dir);
if (!decl.ok) {
  for (const e of decl.errors) console.error(`${e.code} ${e.path}: ${e.message}`);
  process.exit(1);
}
if (decl.scenarios.length === 0) { console.log(`${changeId}: no acceptance.yaml scenarios (ok)`); process.exit(0); }
const blueprints = loadBlueprints(repoRoot).map((b) => ({ product: b.product ?? b.rel, doc: b.doc }));
const v = validateAcceptanceDecl({ changeId, scenarios: decl.scenarios, blueprints });
if (!v.ok) {
  for (const e of v.errors) console.error(`${e.code} ${e.path}: ${e.message}`);
  process.exit(1);
}
console.log(`${changeId}: ${decl.scenarios.length} scenario declaration(s) valid`);
