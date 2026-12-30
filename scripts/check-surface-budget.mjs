#!/usr/bin/env node
/**
 * Surface budget gate.
 *
 *   node scripts/check-surface-budget.mjs [--json] [--strict] [--require-build]
 *
 * Two independent checks:
 *   - heavy deps (echarts, xyflow, xterm, codemirror, assistant-ui) must be behind
 *     `import()` in application sources — a static import makes every route pay;
 *   - every surface's shipped gzip must fit its budget from
 *     packages/facet-components/registry/surface-budgets.json.
 *
 * A missing build is a NO_BUILD warning, never a silent pass. `--require-build`
 * turns it into a failure for release runs; `--strict` promotes the heavy-sync
 * ratchet from warning to failure (release runs use both).
 */

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { evaluateBudgets, findHeavySyncImports, measureApp } from "../packages/facet-components/registry/lib/budget.mjs";
import { scanImports } from "../packages/facet-components/registry/lib/gate.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const requireBuild = args.includes("--require-build");
const strict = args.includes("--strict");

const config = JSON.parse(
  readFileSync(path.join(repoRoot, "packages/facet-components/registry/surface-budgets.json"), "utf8")
);

const appSources = ["web/src", "facet/web/src"].filter((dir) => existsSync(path.join(repoRoot, dir)));
const imports = appSources.flatMap((dir) => scanImports(path.join(repoRoot, dir), ["."]));
const heavySync = findHeavySyncImports(imports, config.heavy);

const measurements = {};
for (const app of config.apps) {
  measurements[app.id] = measureApp({ root: path.join(repoRoot, app.root), manifest: app.manifest });
}

const result = evaluateBudgets({
  apps: config.apps,
  surfaces: config.surfaces,
  measurements,
  heavySync,
  strict,
});

let errors = result.errors;
const warnings = [...result.warnings];
if (requireBuild) {
  const missing = warnings.filter((item) => item.code === "NO_BUILD");
  for (const item of missing) {
    errors = errors.concat({ ...item, code: "NO_BUILD", message: `${item.message} (required by --require-build)` });
  }
}

if (asJson) {
  console.log(
    JSON.stringify(
      { ok: errors.length === 0, surfaces: config.surfaces, measurements, heavySync, errors, warnings },
      null,
      2
    )
  );
} else {
  console.log(`surface budget (gzip, ${appSources.length} app source root(s) scanned):`);
  for (const app of config.apps) {
    const measured = measurements[app.id];
    const budget = config.surfaces[app.surface]?.budget;
    const shown = measured ? `${measured.gzipKB.toFixed(1)}KB (${measured.mode}, ${measured.chunks} chunks)` : "no build";
    console.log(`  ${app.id.padEnd(12)} ${app.surface.padEnd(10)} ${shown}${budget ? ` / ${budget}KB` : ""}`);
  }
  for (const warning of warnings) console.log(`  warn  ${warning.code}  ${warning.message}`);
  for (const error of errors) console.log(`  FAIL  ${error.code}  ${error.message}`);
  console.log(errors.length === 0 ? "✓ surface budget ok" : `✗ surface budget: ${errors.length} violation(s)`);
}

process.exit(errors.length === 0 ? 0 : 1);
