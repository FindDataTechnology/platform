#!/usr/bin/env node
/**
 * AI-surface decision gate.
 *
 *   node scripts/check-ai-surface-decision.mjs [--json]
 *
 * A conversation surface is the kind of thing that quietly grows a third
 * implementation. This gate keeps the decision document and the supply registry
 * telling the same story: one primary, one fallback, and exactly one `active`
 * chat-surface entry.
 */

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const asJson = process.argv.includes("--json");
const decisionPath = path.join(repoRoot, "docs/tide/decisions/ai-surface.md");
const registryPath = path.join(repoRoot, "packages/facet-components/registry/supply.json");

const errors = [];
const checks = [];

if (!existsSync(decisionPath)) {
  errors.push("missing docs/tide/decisions/ai-surface.md");
}
const doc = existsSync(decisionPath) ? readFileSync(decisionPath, "utf8") : "";

const primary = doc.match(/^\s*-\s*主选：(.+)$/m);
const fallback = doc.match(/^\s*-\s*备选：(.+)$/m);
if (!primary) errors.push("decision doc: no `主选：` line — the surface must have one owner");
if (!fallback) errors.push("decision doc: no `备选：` line — a fallback keeps the choice reversible");
if ((doc.match(/主选：/g) ?? []).length > 1) errors.push("decision doc: more than one `主选` — one surface, one runtime");
checks.push(`primary: ${primary ? primary[1].trim() : "missing"}`);

for (const section of ["现状", "候选矩阵", "结论", "复审触发条件"]) {
  if (!doc.includes(`## ${section}`)) errors.push(`decision doc: missing section "${section}"`);
}
const candidates = (doc.match(/chat-kit|fd-conversation-kit|assistant-ui/g) ?? []).length;
if (candidates < 3) errors.push("decision doc: the matrix must compare all three candidates");
checks.push("matrix compares all three");

const registry = JSON.parse(readFileSync(registryPath, "utf8"));
const chatEntries = registry.entries.filter((entry) => entry.replacesGroup === "chat-surface");
const actives = chatEntries.filter((entry) => entry.status === "active");
if (actives.length !== 1) {
  errors.push(`registry: expected exactly one active chat-surface runtime, found ${actives.length}`);
}
checks.push(`active chat-surface: ${actives.map((entry) => entry.package).join(", ") || "none"}`);

const primaries = registry.entries.filter(
  (entry) => entry.status === "active" && primary && primary[1].includes(entry.package)
);
if (primary && primaries.length === 0) {
  errors.push(`decision doc and registry disagree: "${primary[1].trim()}" has no active registry entry`);
}

if (asJson) {
  console.log(JSON.stringify({ ok: errors.length === 0, checks, errors }, null, 2));
} else {
  for (const check of checks) console.log(`  ok    ${check}`);
  for (const error of errors) console.log(`  FAIL  ${error}`);
  console.log(errors.length === 0 ? "✓ ai surface decision ok" : `✗ ai surface decision: ${errors.length} violation(s)`);
}
process.exit(errors.length === 0 ? 0 : 1);
