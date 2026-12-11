#!/usr/bin/env node
// Per-route consumption audit (openspec: make-kernel-routes-host-consumed +
// converge-kernel-consumption-and-attribution): read the routes table in
// packages/facet-kernel/source-of-truth.json and judge the consumption FORM of
// every route.
//
// Duty split (converge-kernel-consumption task 2.2 — one judgement, one owner):
//   · coarse — scripts/check-substrate-kernel.mjs step "host consumption"
//     answers only "does at least one host module import the kernel at all?"
//     It has to keep working when the routes table is absent, so it never
//     judges per-route form.
//   · fine — this script owns the per-route verdict. A route MUST declare one
//     of the three forms the spec allows; the verdict comes from statically
//     parsing the declared consumer files' import specifiers (never from a
//     comment or a bare package-name mention). Where the two gates disagree,
//     this verdict wins; the coarse one is the table-absent fallback, not a
//     second opinion.
//
// Judges (spec: kernel-host-consumption «消费判据区分依赖、本地真源与自写»):
//   · form missing / outside {published, local-source, own-implementation} → red
//   · own-implementation                                  → red, names the impl
//   · local-source, no consumer imports the vendored copy → red
//   · published, package absent from the host dependency   → red
//     manifest, or no consumer imports the package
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
// The spec allows exactly these three forms; anything else cannot be judged
// and must not slip through as green.
const FORMS = new Set(["published", "local-source", "own-implementation"]);

// Static import/export/require specifiers in a file.
function importSpecifiers(text) {
  const re = /(?:from\s+|require\s*\(\s*)["']([^"']+)["']/g;
  const out = [];
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1]);
  return [...new Set(out)];
}

// Every declared consumer whose static imports satisfy `matches`.
function consumersImporting(route, matches) {
  const hits = [];
  for (const consumer of route.consumers || []) {
    const file = path.join(root, consumer);
    if (!fs.existsSync(file)) continue;
    const specs = importSpecifiers(fs.readFileSync(file, "utf8"));
    if (specs.some(matches)) hits.push(consumer);
  }
  return hits;
}

// `published` means "consume the npm package": the host manifest must declare
// it (a vendored copy declared as truth is `local-source`, not this).
const hostManifest = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    return { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return null;
  }
})();

let bad = 0;
const red = (msg) => {
  console.log(`✗ ${msg}`);
  bad = 1;
};

for (const route of routes) {
  const name = route.name ?? "<unnamed>";
  const form = route.form ?? "";
  const impl = route.impl ?? "";

  if (!FORMS.has(form)) {
    red(`${name}: form ${JSON.stringify(form)} is not one of published/local-source/own-implementation (impl=${impl || "?"})`);
    continue;
  }

  if (form === "own-implementation") {
    // Spec «第二份等价路由仍判红»: name BOTH files — the host-side duplicate
    // and the kernel original it duplicates — so the fix (re-export or delete)
    // is a one-line decision for the reader.
    const kernelImpl = `${KERNEL_SRC}${name}.js`;
    const kernelNote = fs.existsSync(path.join(root, kernelImpl)) ? `, kernel=${kernelImpl}` : "";
    red(`${name}: own-implementation (impl=${impl}${kernelNote}) — host implements the route itself, not the kernel`);
    continue;
  }

  if (form === "published") {
    if (!hostManifest || !Object.hasOwn(hostManifest, KERNEL_PKG)) {
      red(`${name}: published but package.json declares no dependency on ${KERNEL_PKG} (impl=${impl})`);
      continue;
    }
    const [who] = consumersImporting(route, (s) => s === KERNEL_PKG || s.startsWith(`${KERNEL_PKG}/`));
    if (who) console.log(`✓ ${name}: published (consumed via ${who})`);
    else red(`${name}: published but no consumer imports ${KERNEL_PKG} (impl=${impl})`);
    continue;
  }

  // local-source: the vendored copy is the declared truth, so a consumer must
  // import that copy (a relative/aliased specifier landing in it counts).
  const [who] = consumersImporting(route, (s) => s === KERNEL_SRC || s.includes(KERNEL_SRC));
  if (who) console.log(`✓ ${name}: local-source (consumed via ${who})`);
  else red(`${name}: local-source but no consumer imports the kernel (impl=${impl})`);
}

process.exit(bad);
