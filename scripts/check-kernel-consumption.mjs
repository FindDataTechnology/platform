#!/usr/bin/env node
// Consumption audit (openspec: make-kernel-routes-host-consumed): read the
// routes table in packages/facet-kernel/source-of-truth.json and check each
// kernel route is actually consumed by the host. `own-implementation`
// (host wrote its own route instead of consuming the kernel) is red;
// local-source/published are green only when a consumer really imports the
// kernel source/package.
//
//   node scripts/check-kernel-consumption.mjs [repoRoot]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tablePath = path.join(root, "packages/facet-kernel/source-of-truth.json");

if (!fs.existsSync(tablePath)) {
  console.error(`✗ routes table missing: packages/facet-kernel/source-of-truth.json`);
  process.exit(1);
}

const table = JSON.parse(fs.readFileSync(tablePath, "utf8"));
const routes = Array.isArray(table.routes) ? table.routes : [];
if (routes.length === 0) {
  console.error(`✗ ${tablePath}: no "routes" section`);
  process.exit(1);
}

const KERNEL_SRC = "packages/facet-kernel/src/";
const KERNEL_PKG = "@finddatatechnology/facet-kernel";

// Static import/export/require specifiers in a file.
function importSpecifiers(text) {
  const re = /(?:from\s+|require\s*\(\s*)["']([^"']+)["']/g;
  const out = [];
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1]);
  return [...new Set(out)];
}

// The first consumer that actually imports the kernel, or null.
function consumesKernel(route, impl) {
  const want = impl.startsWith(KERNEL_SRC) ? KERNEL_SRC : KERNEL_PKG;
  for (const consumer of route.consumers || []) {
    const file = path.join(root, consumer);
    if (!fs.existsSync(file)) continue;
    const specs = importSpecifiers(fs.readFileSync(file, "utf8"));
    if (specs.some((s) => s === want || s.includes(want))) return consumer;
  }
  return null;
}

let bad = 0;
for (const route of routes) {
  const form = route.form ?? "";
  if (form === "own-implementation") {
    console.log(`✗ ${route.name}: own-implementation (impl=${route.impl}) — host implements the route itself, not the kernel`);
    bad = 1;
  } else {
    const who = consumesKernel(route, route.impl ?? "");
    if (who) {
      console.log(`✓ ${route.name}: ${form} (consumed via ${who})`);
    } else {
      console.log(`✗ ${route.name}: ${form} but no consumer imports the kernel (impl=${route.impl})`);
      bad = 1;
    }
  }
}

process.exit(bad);