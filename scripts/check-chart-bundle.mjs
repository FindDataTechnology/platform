#!/usr/bin/env node
/**
 * Chart adapter structural gate.
 *
 *   node scripts/check-chart-bundle.mjs [--json]
 *
 * Proves the four properties that keep charts cheap and honest, without needing a
 * bundler or an installed `echarts`:
 *
 *   1. nothing imports the whole engine (`from "echarts"`), only `echarts/core`
 *      plus named modules;
 *   2. exactly one renderer is registered (Canvas) — a missing renderer fails at
 *      runtime, and both renderers doubles the bundle;
 *   3. every type in REGISTERED_CHARTS has its chart class registered, and no
 *      chart class is registered that the registry does not allow;
 *   4. the wrapper reaches the engine through `import("./register")`, so a page
 *      that draws no chart downloads no chart engine.
 */

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const asJson = process.argv.includes("--json");
const adapterDir = path.join(repoRoot, "packages/facet-components/src/adapters/echarts");

const CLASS_BY_TYPE = {
  line: "LineChart",
  bar: "BarChart",
  pie: "PieChart",
  scatter: "ScatterChart",
  heatmap: "HeatmapChart",
};

const errors = [];
const checks = [];

const { REGISTERED_CHARTS } = await import(
  path.join(adapterDir, "options.mjs")
);

const read = (name) => readFileSync(path.join(adapterDir, name), "utf8");
/** Comments legitimately quote the forbidden form; judge code only. */
const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
for (const required of ["options.mjs", "register.ts", "chart.tsx", "sparkline.tsx", "index.ts"]) {
  if (!existsSync(path.join(adapterDir, required))) errors.push(`missing adapter file: ${required}`);
}
const register = existsSync(path.join(adapterDir, "register.ts"))
  ? stripComments(read("register.ts"))
  : "";
const wrapper = existsSync(path.join(adapterDir, "chart.tsx"))
  ? stripComments(read("chart.tsx"))
  : "";

// 1. no full-engine import anywhere in the adapter
for (const file of ["options.mjs", "register.ts", "chart.tsx", "sparkline.tsx", "index.ts"]) {
  if (!existsSync(path.join(adapterDir, file))) continue;
  const source = stripComments(read(file));
  if (/from\s+["']echarts["']/.test(source)) {
    errors.push(`${file}: imports the whole echarts package — use echarts/core plus named modules`);
  }
}
checks.push("no full-engine import");

// 2. echarts/core is the entry and exactly one renderer is registered
if (!/from\s+["']echarts\/core["']/.test(register)) {
  errors.push("register.ts: must import from \"echarts/core\"");
}
const renderers = ["CanvasRenderer", "SVGRenderer"].filter((name) =>
  new RegExp(`\\b${name}\\b`).test(register)
);
if (renderers.length !== 1) {
  errors.push(`register.ts: expected exactly one renderer, found ${renderers.join(", ") || "none"}`);
}
checks.push(`renderer: ${renderers[0] ?? "none"}`);

// 3. registry ↔ registration parity
for (const type of REGISTERED_CHARTS) {
  const className = CLASS_BY_TYPE[type];
  if (!className) {
    errors.push(`REGISTERED_CHARTS has "${type}" with no chart class mapping — update CLASS_BY_TYPE`);
    continue;
  }
  if (!new RegExp(`\\b${className}\\b`).test(register)) {
    errors.push(`register.ts: "${type}" is registered in options.mjs but ${className} is not registered in echarts.use()`);
  }
}
const registeredCharts = Object.entries(CLASS_BY_TYPE)
  .filter(([, className]) => new RegExp(`\\b${className}\\b`).test(register))
  .map(([type]) => type);
for (const type of registeredCharts) {
  if (!REGISTERED_CHARTS.includes(type)) {
    errors.push(`register.ts registers "${type}" which options.mjs does not allow — add it to REGISTERED_CHARTS or drop it`);
  }
}
checks.push(`types: ${REGISTERED_CHARTS.join(", ")}`);

// 4. the engine arrives through a dynamic import
if (!/import\(\s*["']\.\/register["']\s*\)/.test(wrapper)) {
  errors.push('chart.tsx: must reach the engine via import("./register")');
}
if (/from\s+["']\.\/register["']/.test(wrapper)) {
  errors.push('chart.tsx: static import of "./register" pulls the engine into every route');
}
checks.push("engine loaded lazily");

if (asJson) {
  console.log(JSON.stringify({ ok: errors.length === 0, checks, errors }, null, 2));
} else {
  for (const check of checks) console.log(`  ok    ${check}`);
  for (const error of errors) console.log(`  FAIL  ${error}`);
  console.log(errors.length === 0 ? "✓ chart adapter ok" : `✗ chart adapter: ${errors.length} violation(s)`);
}
process.exit(errors.length === 0 ? 0 : 1);
