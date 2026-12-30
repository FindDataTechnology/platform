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

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_DASHBOARDS } from "../facet/dashboard-catalog.js";
import { buildCapabilityRegistry } from "../facet/capability-registry.js";
import { dashboardSpecReport } from "../lib/dashboard-spec.js";

const strict = process.argv.includes("--strict");

// Platform layer declarations come from the registry's own defaults. Pack boards
// are read straight from the repo's `packs/*/manifest.json` (the same declarations
// the boot bootstrap installs), so a generated spec is checked here before it can
// ship; a pack board without `web/spec.json` keeps counting as legacy.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packsDir = path.join(REPO_ROOT, "packs");
const packs = fs.existsSync(packsDir)
  ? fs
      .readdirSync(packsDir)
      .sort()
      .map((packId) => {
        const manifestPath = path.join(packsDir, packId, "manifest.json");
        if (!fs.existsSync(manifestPath)) return null;
        try {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
          return { packId, name: manifest.name ?? packId, manifest };
        } catch {
          return { packId, name: packId, manifest: {} };
        }
      })
      .filter(Boolean)
  : [];

const registry = buildCapabilityRegistry({
  builtins: BUILTIN_DASHBOARDS,
  packs,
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
  `  entries ${entryReport.total} — spec ${entryReport.spec} (workbench ${entryReport.workbench} / surface ${entryReport.surface}) / href ${entryReport.href} (invalid ${entryReport.invalid})`,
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
