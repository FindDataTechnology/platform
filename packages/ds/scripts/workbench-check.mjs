#!/usr/bin/env node
/**
 * `ds workbench check <spec.json ...>` — validate workbench-spec/1 specs.
 *
 * Reads the same pure validator `<Workbench>` uses (`facet-components/src/workbench/spec.mjs`),
 * so a spec that passes here is the spec the renderer accepts. When an ability catalog is
 * available (default: `facet/web/public/domains.json` at the repo root), widget abilities are
 * checked against it; pass `--no-catalog` to skip.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { workbenchSpecDigest, workbenchWidgets, validateWorkbenchSpec } from "../../facet-components/src/workbench/spec.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../../..");

export function findRepoRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    if (fs.existsSync(path.join(dir, "facet/web/public/domains.json")) && fs.existsSync(path.join(dir, "packages/facet-components"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return REPO_ROOT;
}

export function loadCatalogAbilities(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(raw?.abilityCatalog) ? raw.abilityCatalog : [];
    return list.map((entry) => String(entry?.id ?? "").trim()).filter(Boolean);
  } catch {
    return null;
  }
}

/** Validate one spec object or file. Never throws for a bad spec — returns errors. */
export function checkWorkbenchSpec(input, options = {}) {
  const file = typeof input === "string" ? path.resolve(input) : null;
  let spec = input;
  if (file) {
    try {
      spec = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      return {
        ok: false,
        file,
        errors: [{ code: "SPEC_UNREADABLE", path: "", message: `cannot read spec: ${error.message}` }],
        warnings: [],
      };
    }
  }
  const result = validateWorkbenchSpec(spec, options.abilities ? { abilities: options.abilities } : {});
  return {
    ok: result.ok,
    file,
    id: spec?.id ?? null,
    schema: spec?.schema ?? null,
    surface: spec?.surface ?? "dashboard",
    digest: result.ok ? workbenchSpecDigest(spec) : null,
    groups: Array.isArray(spec?.groups) ? spec.groups.length : Array.isArray(spec?.widgets) ? 1 : 0,
    widgets: workbenchWidgets(spec).length,
    errors: result.errors,
    warnings: result.warnings,
  };
}

export function formatCheck(result) {
  const lines = [];
  if (result.ok) {
    lines.push(`✓ ${result.file ?? result.id} · surface=${result.surface} · groups=${result.groups} · widgets=${result.widgets} · digest=${result.digest}`);
    for (const warning of result.warnings ?? []) {
      lines.push(`  warn  ${warning.code} ${warning.path}: ${warning.message}`);
    }
  } else {
    lines.push(`✗ ${result.file ?? "(spec)"}`);
    for (const error of result.errors ?? []) {
      lines.push(`  ${error.code} ${error.path}${error.path ? ": " : ""}${error.message}`);
    }
  }
  return lines.join("\n");
}

/** CLI entry: `workbench check <files...> [--json] [--no-catalog] [--abilities <domains.json>]`. */
export function runWorkbenchCheck(argv = []) {
  const args = argv.filter((arg) => arg !== "check");
  const json = args.includes("--json");
  const noCatalog = args.includes("--no-catalog");
  const abilitiesFlag = args.indexOf("--abilities");
  const skip = new Set();
  if (abilitiesFlag !== -1) skip.add(abilitiesFlag + 1);
  const targets = args.filter((arg, index) => !arg.startsWith("--") && !skip.has(index));
  if (targets.length === 0) {
    return { exitCode: 2, output: "usage: ds workbench check <spec.json ...> [--json] [--no-catalog] [--abilities <domains.json>]" };
  }
  let abilities = null;
  if (!noCatalog) {
    const catalogFile =
      abilitiesFlag !== -1
        ? path.resolve(args[abilitiesFlag + 1])
        : path.join(findRepoRoot(path.dirname(path.resolve(targets[0]))), "facet/web/public/domains.json");
    abilities = loadCatalogAbilities(catalogFile);
  }
  const results = targets.map((file) => checkWorkbenchSpec(file, { abilities }));
  const failed = results.filter((r) => !r.ok);
  if (json) {
    return { exitCode: failed.length ? 1 : 0, output: JSON.stringify({ ok: failed.length === 0, results }, null, 2) };
  }
  const output = results.map(formatCheck).join("\n");
  return { exitCode: failed.length ? 1 : 0, output };
}

export { validateWorkbenchSpec };
