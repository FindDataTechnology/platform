#!/usr/bin/env node
/**
 * Surface budget logic — measure what actually ships, not what the source looks
 * like. Two independent checks, both cheap enough to run on every commit:
 *
 *   1. heavy dependencies must be behind `import()`: any static import of the
 *      heavy list is a failure (HEAVY_DEP_SYNC_IMPORT);
 *   2. each surface's built gzip must fit its budget (BUDGET_EXCEEDED).
 *
 * A missing build is reported as NO_BUILD, never silently treated as "fits".
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

export const CODES = {
  budget: "BUDGET_EXCEEDED",
  heavy: "HEAVY_DEP_SYNC_IMPORT",
  noBuild: "NO_BUILD",
};

const DEFAULT_HEAVY = [
  "echarts",
  "@xyflow/react",
  "codemirror",
  "@codemirror/view",
  "@codemirror/state",
  "@xterm/xterm",
  "@assistant-ui/react",
  "monaco-editor",
];

/**
 * Static (non-dynamic, non-type) imports of a heavy package.
 *
 * `options.inSyncGraph` (optional) answers "is this import site downloaded before
 * the surface paints?". Without it every static import counts, which made the rule
 * cry about canvases that already sit behind `lazy(() => import())` — noise that
 * gets switched off instead of acted on. Callers that can build the graph pass it;
 * callers that cannot keep the strict, conservative reading.
 */
export function findHeavySyncImports(imports, heavy = DEFAULT_HEAVY, options = {}) {
  const set = new Set(heavy);
  const inSyncGraph = typeof options.inSyncGraph === "function" ? options.inSyncGraph : null;
  const seen = new Set();
  const hits = [];
  for (const item of imports) {
    if (item.typeOnly || item.dynamic || !set.has(item.pkg)) continue;
    if (inSyncGraph && !inSyncGraph(item)) continue;
    const key = `${item.file}|${item.pkg}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ file: item.file, package: item.pkg, specifier: item.specifier });
  }
  return hits;
}

function walkJs(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) walkJs(path, out);
    else if (entry.endsWith(".js") && !entry.endsWith(".map")) out.push(path);
  }
  return out;
}

const gzip = (file) => gzipSync(readFileSync(file), { level: 9 }).length / 1024;

/**
 * Measure one app's shipped JS.
 * With a vite manifest: sum gzip of every chunk referenced by the entry, which is
 * what the first paint actually downloads. Without one: sum all chunks and say so.
 */
export function measureApp({ root, manifest }) {
  const manifestPath = manifest ? join(root, manifest) : null;
  if (manifestPath && existsSync(manifestPath)) {
    const doc = JSON.parse(readFileSync(manifestPath, "utf8"));
    // Manifest paths are relative to the build output dir (`dist/`), not the app
    // root: joining them onto `root` silently measured 0KB for every app.
    const outDir = dirname(dirname(manifestPath));
    const seen = new Set();
    let total = 0;
    const visit = (key) => {
      const item = doc[key];
      if (!item || seen.has(key)) return;
      seen.add(key);
      const file = join(outDir, item.file);
      if (existsSync(file)) total += gzip(file);
      for (const imported of item.imports ?? []) visit(imported);
    };
    for (const [key, item] of Object.entries(doc)) {
      if (item.isEntry) visit(key);
    }
    return { mode: "manifest", gzipKB: round(total), chunks: seen.size };
  }
  const assets = join(root, "dist");
  if (!existsSync(assets)) return null;
  const files = walkJs(assets);
  if (files.length === 0) return null;
  const total = files.reduce((sum, file) => sum + gzip(file), 0);
  return { mode: "all-chunks", gzipKB: round(total), chunks: files.length };
}

/**
 * `strict` promotes the heavy-sync ratchet to an error. A default run records it
 * as a warning so the gate can be adopted before every legacy call site is fixed;
 * a release run passes `--strict` and refuses to ship them.
 */
export function evaluateBudgets({ apps, surfaces, measurements, heavySync, strict = false }) {
  const errors = [];
  const warnings = [];
  for (const hit of heavySync) {
    (strict ? errors : warnings).push({
      code: CODES.heavy,
      message: `${hit.file}: static import of "${hit.package}" — load it with import() from the surface that needs it`,
    });
  }
  for (const app of apps) {
    const measured = measurements[app.id];
    const budget = surfaces[app.surface]?.budget;
    if (!measured) {
      warnings.push({
        code: CODES.noBuild,
        message: `${app.id}: no build output under ${app.root}/dist — budget not measured (run the app build first)`,
        app: app.id,
      });
      continue;
    }
    if (typeof budget === "number" && measured.gzipKB > budget) {
      errors.push({
        code: CODES.budget,
        app: app.id,
        surface: app.surface,
        message: `${app.id}: ${measured.gzipKB.toFixed(1)}KB gzip > ${budget}KB budget (${measured.mode})`,
      });
    }
  }
  return { errors, warnings, measurements };
}

function round(value) {
  return Math.round(value * 10) / 10;
}
