#!/usr/bin/env node
/**
 * Chart adapter structural gate.
 *
 *   node scripts/check-chart-bundle.mjs [--json]
 *
 * Proves the properties that keep charts cheap and honest, without needing a
 * bundler or an installed `echarts`:
 *
 *   1. nothing imports the whole engine (`from "echarts"`), only `echarts/core`
 *      plus named modules;
 *   2. exactly one renderer is registered (Canvas) — a missing renderer fails at
 *      runtime, and both renderers doubles the bundle;
 *   3. the cheap set (line/bar/pie/scatter) lives in `register.ts`, the heavy set
 *      (heatmap + visualMap) lives in `register-heatmap.ts` and does not creep back
 *      into the default chunk — measured 191.7KB gzip core vs +18.5KB for heatmap;
 *   4. the wrapper reaches both registries through dynamic `import(...)`, so a page
 *      that draws no chart downloads no chart engine.
 */

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const asJson = process.argv.includes("--json");
const adapterDir = path.join(repoRoot, "packages/facet-components/src/adapters/echarts");

/** Chart classes that belong in the default (cheap) registration. */
const CORE_CLASS_BY_TYPE = {
  line: "LineChart",
  bar: "BarChart",
  pie: "PieChart",
  scatter: "ScatterChart",
};
/** Chart classes that cost real bytes and may only appear in the lazy module. */
const LAZY_CLASS_BY_TYPE = {
  heatmap: "HeatmapChart",
};

const errors = [];
const checks = [];

const { REGISTERED_CHARTS } = await import(path.join(adapterDir, "options.mjs"));

const read = (name) => readFileSync(path.join(adapterDir, name), "utf8");
/** Comments legitimately quote the forbidden form; judge code only. */
const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const requiredFiles = [
  "options.mjs",
  "register.ts",
  "register-heatmap.ts",
  "chart.tsx",
  "sparkline.tsx",
  "index.ts",
];
for (const required of requiredFiles) {
  if (!existsSync(path.join(adapterDir, required))) errors.push(`missing adapter file: ${required}`);
}
const register = existsSync(path.join(adapterDir, "register.ts")) ? stripComments(read("register.ts")) : "";
const lazyRegister = existsSync(path.join(adapterDir, "register-heatmap.ts"))
  ? stripComments(read("register-heatmap.ts"))
  : "";
const wrapper = existsSync(path.join(adapterDir, "chart.tsx")) ? stripComments(read("chart.tsx")) : "";

// 1. no full-engine import anywhere in the adapter
for (const file of requiredFiles) {
  if (!existsSync(path.join(adapterDir, file))) continue;
  const source = stripComments(read(file));
  if (/from\s+["']echarts["']/.test(source)) {
    errors.push(`${file}: imports the whole echarts package — use echarts/core plus named modules`);
  }
}
checks.push("no full-engine import");

// 2. echarts/core is the entry and exactly one renderer is registered
if (!/from\s+["']echarts\/core["']/.test(register)) {
  errors.push('register.ts: must import from "echarts/core"');
}
const renderers = ["CanvasRenderer", "SVGRenderer"].filter((name) => new RegExp(`\\b${name}\\b`).test(register));
if (renderers.length !== 1) {
  errors.push(`register.ts: expected exactly one renderer, found ${renderers.join(", ") || "none"}`);
}
checks.push(`renderer: ${renderers[0] ?? "none"}`);

// 3. registry ↔ registration parity, split by weight class
for (const type of REGISTERED_CHARTS) {
  const coreClass = CORE_CLASS_BY_TYPE[type];
  const lazyClass = LAZY_CLASS_BY_TYPE[type];
  if (!coreClass && !lazyClass) {
    errors.push(`REGISTERED_CHARTS has "${type}" with no chart class mapping — update the class maps`);
    continue;
  }
  if (coreClass && !new RegExp(`\\b${coreClass}\\b`).test(register)) {
    errors.push(`register.ts: "${type}" is allowed by options.mjs but ${coreClass} is not registered`);
  }
  if (lazyClass && !new RegExp(`\\b${lazyClass}\\b`).test(lazyRegister)) {
    errors.push(`register-heatmap.ts: "${type}" is allowed by options.mjs but ${lazyClass} is not registered`);
  }
}
const allowedCore = Object.values(CORE_CLASS_BY_TYPE);
const allowedLazy = Object.values(LAZY_CLASS_BY_TYPE);
for (const [type, className] of Object.entries({ ...CORE_CLASS_BY_TYPE, ...LAZY_CLASS_BY_TYPE })) {
  const inCore = new RegExp(`\\b${className}\\b`).test(register);
  const inLazy = new RegExp(`\\b${className}\\b`).test(lazyRegister);
  if (inCore && !allowedCore.includes(className)) {
    errors.push(`register.ts registers ${className} — heavy charts belong in register-heatmap.ts`);
  }
  if (inLazy && !allowedLazy.includes(className)) {
    errors.push(`register-heatmap.ts registers ${className} — only heavy charts belong there`);
  }
  if (!inCore && !inLazy && REGISTERED_CHARTS.includes(type)) {
    errors.push(`${className} ("${type}") is not registered in either module`);
  }
}
checks.push(`core types: ${Object.keys(CORE_CLASS_BY_TYPE).join(", ")}`);
checks.push(`lazy types: ${Object.keys(LAZY_CLASS_BY_TYPE).join(", ")}`);

// 4. the engine arrives through dynamic imports only
if (!/import\(\s*["']\.\/register["']\s*\)/.test(wrapper)) {
  errors.push('chart.tsx: must reach the engine via import("./register")');
}
if (!/import\(\s*["']\.\/register-heatmap["']\s*\)/.test(wrapper)) {
  errors.push('chart.tsx: heavy charts must be reached via import("./register-heatmap")');
}
if (/from\s+["']\.\/register(-heatmap)?["']/.test(wrapper)) {
  errors.push('chart.tsx: static import of the registry pulls the engine into every route');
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
