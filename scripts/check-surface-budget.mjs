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
import { importSite, scanModuleEdges, syncGraphFiles } from "../packages/facet-components/registry/lib/import-graph.mjs";
import { scanImports } from "../packages/facet-components/registry/lib/gate.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const requireBuild = args.includes("--require-build");
const strict = args.includes("--strict");

const config = JSON.parse(
  readFileSync(path.join(repoRoot, "packages/facet-components/registry/surface-budgets.json"), "utf8")
);

// Each app is judged against its own sync graph: files the entry downloads before
// paint. A canvas behind lazy(() => import(...)) is not in that graph, so its static
// @xyflow import is a fact about a chunk the user asked for, not about the first paint.
const appSources = config.apps.map((app) => path.join(app.root, "src")).filter((dir) => existsSync(path.join(repoRoot, dir)));
const heavySync = [];
const graphWarnings = [];
for (const app of config.apps) {
  const appRoot = path.join(repoRoot, app.root);
  if (!existsSync(appRoot)) continue;
  const appImports = scanImports(appRoot, ["src"]); // package edges, for the heavy list
  const appEdges = scanModuleEdges(appRoot, ["src"]); // every edge, for reachability
  const aliases = Object.fromEntries(
    Object.entries(app.alias ?? {}).map(([prefix, target]) => [prefix, path.join(repoRoot, target)])
  );
  const syncFiles = syncGraphFiles({ root: appRoot, imports: appEdges, entries: app.entries ?? [], aliases });
  // An empty graph means the entry never resolved (renamed, alias drift, wrong root).
  // Never let that turn the rule into a silent pass: fall back to the conservative
  // reading and say why, so a broken walk shows up as noise rather than as "clean".
  const graphUsable = syncFiles.size > 0;
  if (!graphUsable) {
    graphWarnings.push({
      code: "NO_SYNC_GRAPH",
      message: `${app.id}: sync graph is empty (entries: ${(app.entries ?? []).join(", ") || "none"}) — heavy deps judged conservatively`,
    });
  }
  heavySync.push(
    ...findHeavySyncImports(appImports, config.heavy, graphUsable ? {
      inSyncGraph: (item) => syncFiles.has(importSite({ root: appRoot, item })),
    } : {})
  );
}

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
const warnings = [...graphWarnings, ...result.warnings];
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
