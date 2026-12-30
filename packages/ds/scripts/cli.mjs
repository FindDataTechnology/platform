#!/usr/bin/env node
/**
 * `ds` — design-system CLI.
 *
 *   ds workbench check <spec.json ...> [--json] [--no-catalog] [--abilities <domains.json>]
 *   ds verify --full
 *   ds lint [--contract] [--surface <name>] [--json] <files...>
 *   ds lint:imports [--json] [--roots dir ...] [files...]
 *   ds contract [--json]
 */
import { checkWorkbenchSpec, findRepoRoot, loadCatalogAbilities, runWorkbenchCheck } from "./workbench-check.mjs";
import { runSurfaceLint, validateContract, loadContract } from "./lint-ast.mjs";
import { runImportLint } from "./lint-imports.mjs";
import { runContract } from "./contract.mjs";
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
  const contract = loadContract(path.join(root, "packages/ds"));
  const contractErrors = validateContract(contract);
  if (contractErrors.length) {
    for (const error of contractErrors) console.log(`✗ contract: ${error.code} ${error.message}`);
  } else {
    console.log(`✓ surface contract · surfaces=${Object.keys(contract.surfaces).join(", ")}`);
  }
  console.log(results.length === 0 ? "ds verify --full: no example specs found" : `ds verify --full: ${results.length - failed.length}/${results.length} specs valid`);
  return failed.length === 0 && results.length > 0 && contractErrors.length === 0 ? 0 : 1;
}

if (argv[0] === "workbench" && argv[1] === "check") {
  const { exitCode, output } = runWorkbenchCheck(argv.slice(2));
  console.log(output);
  process.exit(exitCode);
} else if (argv[0] === "verify" && argv.includes("--full")) {
  process.exit(verifyFull());
} else if (argv[0] === "lint:imports") {
  const { exitCode, output } = runImportLint(argv.slice(1));
  console.log(output);
  process.exit(exitCode);
} else if (argv[0] === "lint") {
  const { exitCode, output } = runSurfaceLint(argv.slice(1));
  if (output) console.log(output);
  process.exit(exitCode);
} else if (argv[0] === "contract") {
  const { exitCode, output } = runContract(argv.slice(1));
  console.log(output);
  process.exit(exitCode);
} else {
  console.log(
    "usage: ds workbench check <spec.json ...> [--json] [--no-catalog] [--abilities <domains.json>]\n" +
      "       ds verify --full\n" +
      "       ds lint [--contract] [--surface <name>] [--json] <files...>\n" +
      "       ds lint:imports [--json] [--roots dir ...] [files...]\n" +
      "       ds contract [--json]"
  );
  process.exit(argv.length ? 2 : 0);
}
