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
import { describeSites, versionReport } from "../packages/facet-components/registry/lib/versions.mjs";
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

const imports = scanTargets.flatMap(([root, dirs]) =>
  scanImports(path.join(repoRoot, root), dirs).map((item) => ({ ...item, root }))
);
const result = governanceReport({ registry, imports, strict });
const counts = summarize(result);

// Same runtime in both products must also mean the *same release*: the gate reads
// each root's own lockfile entry and separates a major split (two incompatible
// runtimes, error) from minor/patch drift (printed, not fatal).
const versions = versionReport({ repoRoot, roots: scanTargets.map(([root]) => root), imports });
for (const conflict of versions.conflicts) {
  const message = `${conflict.pkg}: ${describeSites(conflict.sites)}`;
  if (conflict.level === "error") result.errors.push({ code: "DUPLICATE_VERSION", message });
  else result.warnings.push({ code: "VERSION_DRIFT", message });
}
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
        versions: { checked: versions.checked, conflicts: versions.conflicts.length, unresolved: versions.unknown.length },
        errors: result.errors,
        warnings: result.warnings,
      },
      null,
      2
    )
  );
} else {
  console.log(
    `component supply: ${registry.entries.length} entries, ${packageCount} runtime packages imported from ${scanTargets.length} roots, ${versions.checked} version-checked (${versions.unknown.length} unresolved)`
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
