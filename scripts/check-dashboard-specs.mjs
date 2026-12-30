#!/usr/bin/env node
// ── Dashboard render contract gate ───────────────────────────────────────────
//
// Every entry `/api/dashboards` can emit must say how it renders:
// `renderMode: "spec"` with a validated spec + digest, or `renderMode: "href"`
// marked `legacy: true`. A spec that fails validation is an error (a board must
// never render half-way), and the legacy backlog is printed as a number so
// "how much hand-written board code is left" is measurable instead of a vibe.
//
//   node scripts/check-dashboard-specs.mjs            # invalid spec = red
//   node scripts/check-dashboard-specs.mjs --strict    # any legacy entry = red
//
// Wired to `npm run check:dashboards`.

import { BUILTIN_DASHBOARDS } from "../facet/dashboard-catalog.js";
import { buildCapabilityRegistry } from "../facet/capability-registry.js";
import { dashboardSpecReport } from "../lib/dashboard-spec.js";

const strict = process.argv.includes("--strict");

// Platform layer declarations come from the registry's own defaults: omitting the
// argument keeps the baseline honest (builtins + every layer board, pack boards
// need an installed-pack store and are counted by the route, not here).
const registry = buildCapabilityRegistry({
  builtins: BUILTIN_DASHBOARDS,
  packs: [],
});

const entryReport = dashboardSpecReport(registry.capabilities.dashboards);
const errors = registry.capabilities.dashboards
  .filter((entry) => Array.isArray(entry.specErrors) && entry.specErrors.length > 0)
  .map((entry) => ({ key: entry.key, specErrors: entry.specErrors }));

console.log("dashboard render contract:");
const bySource = registry.capabilities.dashboards.reduce((acc, entry) => {
  const key = entry.source ?? "unknown";
  acc[key] = (acc[key] ?? 0) + 1;
  return acc;
}, {});
console.log(
  `  entries ${entryReport.total} — spec ${entryReport.spec} / href ${entryReport.href} (invalid ${entryReport.invalid})`,
);
console.log(`  by source: ${Object.entries(bySource).map(([k, v]) => `${k}=${v}`).join(" ")}`);
if (entryReport.legacyKeys.length > 0) {
  const shown = entryReport.legacyKeys.slice(0, 12).join(", ");
  const more = entryReport.legacyKeys.length > 12 ? `, … +${entryReport.legacyKeys.length - 12}` : "";
  console.log(`${strict ? "  FAIL" : "  warn"}  LEGACY_BOARDS  ${entryReport.legacyKeys.length} hand-written: ${shown}${more}`);
}
for (const item of errors) {
  for (const error of item.specErrors) {
    console.log(`  FAIL  INVALID_SPEC  ${item.key} ${error.path || ""} ${error.code}: ${error.message}`);
  }
}

const failed = errors.length > 0 || (strict && entryReport.legacyKeys.length > 0);
if (failed) {
  console.log("✗ dashboard spec contract failed");
  process.exit(1);
}
console.log("✓ dashboard spec contract ok");
