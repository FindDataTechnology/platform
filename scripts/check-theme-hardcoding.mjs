#!/usr/bin/env node
/**
 * Theme gate — fail on colour literals inside modules that drive an upstream theme.
 *
 *   node scripts/check-theme-hardcoding.mjs [--json]
 *
 * An upstream library (ECharts, React Flow, xterm, shiki, Prism) configured with
 * a hard-coded colour will never follow a colour-scheme switch and silently
 * diverges from the token sheet. Every such module must read its appearance
 * through `packages/facet-components/src/theme-bridge` (`echartsTheme` /
 * `xyflowTheme` / `shikiTheme` / `xtermTheme`) instead.
 *
 * The scan covers the business code of the three front-end roots plus the
 * component package itself (so an adapter cannot smuggle a literal in either).
 * Tests, declarations and generated output are skipped.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { lintThemeHardcoding } from "../packages/facet-components/src/theme-bridge/index.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const asJson = args.includes("--json");

const ROOTS = [
  "packages/facet-components/src",
  "web/src",
  "facet/web/src",
];
const SOURCE = /\.(ts|tsx|js|jsx|mjs|mts|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "__tests__", "test", "tests"]);

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) walk(full, out);
    else if (SOURCE.test(entry) && !entry.endsWith(".d.ts") && !/\.(test|spec)\./.test(entry)) out.push(full);
  }
  return out;
}

const files = ROOTS.flatMap((root) => walk(path.join(repoRoot, root))).map((file) => ({
  file: path.relative(repoRoot, file),
  source: readFileSync(file, "utf8"),
}));

const hits = lintThemeHardcoding(files);

if (asJson) {
  console.log(JSON.stringify({ ok: hits.length === 0, scanned: files.length, roots: ROOTS, hits }, null, 2));
} else {
  console.log(`theme gate: ${files.length} source files scanned across ${ROOTS.length} roots`);
  for (const hit of hits) console.log(`  FAIL  ${hit.code}  ${hit.message}`);
  if (hits.length === 0) console.log("✓ theme gate ok (no colour literals inside upstream-theme modules)");
  else console.log(`✗ theme gate: ${hits.length} violation(s)`);
}
process.exit(hits.length > 0 ? 1 : 0);
