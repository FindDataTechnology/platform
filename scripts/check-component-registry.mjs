#!/usr/bin/env node
/**
 * Component-supply gate.
 *
 *   node scripts/check-component-registry.mjs [--json] [--strict]
 *
 * Reads `packages/facet-components/registry/supply.json` and the import graph of
 * the three front-end sources, then fails on: an unregistered governed package,
 * a banned package, two active runtimes in one capability group, or a broken
 * registry entry. `--strict` also fails on deprecated-but-still-imported
 * (the migration ratchet). Warnings never fail a default run.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { governanceReport, scanImports, summarize } from "../packages/facet-components/registry/lib/gate.mjs";
import { readFileSync } from "node:fs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const strict = args.includes("--strict");

const registryPath = path.join(repoRoot, "packages/facet-components/registry/supply.json");
const registry = JSON.parse(readFileSync(registryPath, "utf8"));

const scanTargets = [
  ["packages/facet-components", ["src"]],
  ["web", ["src"]],
  ["facet/web", ["src"]],
];

const imports = scanTargets.flatMap(([root, dirs]) => scanImports(path.join(repoRoot, root), dirs));
const result = governanceReport({ registry, imports, strict });
const counts = summarize(result);
const packageCount = new Set(imports.filter((item) => !item.typeOnly).map((item) => item.pkg)).size;

if (asJson) {
  console.log(
    JSON.stringify(
      {
        ok: result.errors.length === 0,
        strict,
        entries: registry.entries.length,
        imports: imports.length,
        packages: packageCount,
        counts,
        errors: result.errors,
        warnings: result.warnings,
      },
      null,
      2
    )
  );
} else {
  console.log(
    `component supply: ${registry.entries.length} entries, ${packageCount} runtime packages imported from ${scanTargets.length} roots`
  );
  for (const warning of result.warnings) console.log(`  warn  ${warning.code}  ${warning.message}`);
  for (const error of result.errors) console.log(`  FAIL  ${error.code}  ${error.message}`);
  if (result.errors.length === 0) {
    console.log(`✓ component supply ok${strict ? " (strict)" : ""}`);
  } else {
    console.log(`✗ component supply: ${result.errors.length} violation(s)`);
  }
}

process.exit(result.errors.length === 0 ? 0 : 1);
