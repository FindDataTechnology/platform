#!/usr/bin/env node
/**
 * `ds` — design-system CLI.
 *
 *   ds workbench check <spec.json ...> [--json] [--no-catalog] [--abilities <domains.json>]
 *   ds verify --full
 *
 * `workbench check` exits 0 only when every spec validates against workbench-spec/1
 * (and, unless --no-catalog, every declared ability exists in the catalog).
 */
import { checkWorkbenchSpec, findRepoRoot, loadCatalogAbilities, runWorkbenchCheck } from "./workbench-check.mjs";
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);

function verifyFull() {
  const root = findRepoRoot(process.cwd());
  const examplesDir = path.join(root, "packages/facet-components/spec/examples");
  const abilities = loadCatalogAbilities(path.join(root, "facet/web/public/domains.json"));
  const files = fs.existsSync(examplesDir) ? fs.readdirSync(examplesDir).filter((name) => name.endsWith(".json")).map((name) => path.join(examplesDir, name)) : [];
  const results = files.map((file) => checkWorkbenchSpec(file, { abilities }));
  const failed = results.filter((result) => !result.ok);
  for (const result of results) {
    console.log(result.ok ? `✓ ${path.basename(result.file)} · widgets=${result.widgets} · digest=${result.digest}` : `✗ ${path.basename(result.file)}: ${result.errors.map((e) => e.code).join(",")}`);
  }
  console.log(results.length === 0 ? "ds verify --full: no example specs found" : `ds verify --full: ${results.length - failed.length}/${results.length} specs valid`);
  return failed.length === 0 && results.length > 0 ? 0 : 1;
}

if (argv[0] === "workbench" && argv[1] === "check") {
  const { exitCode, output } = runWorkbenchCheck(argv.slice(2));
  console.log(output);
  process.exit(exitCode);
} else if (argv[0] === "verify") {
  process.exit(verifyFull());
} else {
  console.log("usage: ds workbench check <spec.json ...> [--json] [--no-catalog] [--abilities <domains.json>]\n       ds verify --full");
  process.exit(argv.length ? 2 : 0);
}
