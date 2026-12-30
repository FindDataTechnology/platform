#!/usr/bin/env node
/**
 * Measure the gzip footprint of every ACTIVE supply entry that has no measurement.
 *
 * One method for all of them (the same one the shipped numbers were taken with):
 * esbuild-bundle the entry, React / react-dom / @base-ui stay external (they are
 * peers, not part of any component's own weight), minify, then gzip -9 the output.
 * CSS-only entries are gzipped as the file itself.
 *
 * Writes `gzipKB` (one decimal) and `measuredAt` back into registry/supply.json so
 * the registry proves "measured" instead of "planned to be measured".
 *
 *   node scripts/measure-supply.mjs           # fill in what is missing
 *   node scripts/measure-supply.mjs --force   # re-measure every active entry
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireFromWeb = createRequire(path.join(ROOT, "web/node_modules/"));
const esbuild = requireFromWeb("esbuild");

const SUPPLY = path.join(ROOT, "packages/facet-components/registry/supply.json");
const force = process.argv.includes("--force");
const PKG = path.join(ROOT, "packages/facet-components");
const today = new Date().toISOString().slice(0, 10);

const EXTERNAL = ["react", "react-dom", "react/jsx-runtime", "react-dom/client", "@base-ui/*"];

function resolveEntry(entry) {
  const wrapper = String(entry.wrapper ?? "").trim();
  if (!wrapper) return null;
  if (/\.css$/.test(wrapper)) return { kind: "css", file: path.join(PKG, wrapper) };
  const dir = path.join(PKG, wrapper);
  for (const name of ["index.tsx", "index.ts", "index.mjs"]) {
    const file = path.join(dir, name);
    if (existsSync(file)) return { kind: "js", file, dir };
  }
  if (existsSync(dir) && statSync(dir).isFile()) return { kind: "js", file: dir, dir: path.dirname(dir) };
  return null;
}

async function measureJs({ file, dir }) {
  const out = await esbuild.build({
    entryPoints: [file],
    absWorkingDir: dir,
    bundle: true,
    write: false,
    minify: true,
    format: "esm",
    jsx: "automatic",
    loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" },
    external: EXTERNAL,
    logLevel: "silent",
  });
  // esbuild's write:false output carries a synthetic path (`<stdout>`), so filter
  // by "not css" rather than by extension — filtering by .js silently summed to 0.
  const bytes = out.outputFiles
    .filter((f) => !/\.css$/.test(f.path))
    .reduce((sum, f) => sum + gzipSync(f.contents, { level: 9 }).length, 0);
  return bytes / 1024;
}

function measureCss(file) {
  return gzipSync(readFileSync(file), { level: 9 }).length / 1024;
}

const supply = JSON.parse(readFileSync(SUPPLY, "utf8"));
const rows = [];
let changed = 0;

for (const entry of supply.entries) {
  if (entry.status !== "active") continue;
  // A 0 is treated as "not measured": the earlier filter bug wrote 0.0 into eight
  // entries, and a zero footprint is never a real answer for a rendered surface.
  if (!force && typeof entry.gzipKB === "number" && entry.gzipKB > 0) continue;
  const resolved = resolveEntry(entry);
  if (!resolved) {
    rows.push({ id: entry.id, status: "NO_ENTRY", kb: null });
    continue;
  }
  try {
    const kb = resolved.kind === "css" ? measureCss(resolved.file) : await measureJs(resolved);
    entry.gzipKB = Math.round(kb * 10) / 10;
    entry.measuredAt = today;
    changed += 1;
    rows.push({ id: entry.id, status: "measured", kb: entry.gzipKB });
  } catch (error) {
    rows.push({ id: entry.id, status: `FAILED: ${error?.message ?? error}`, kb: null });
  }
}

if (changed > 0) {
  writeFileSync(SUPPLY, `${JSON.stringify(supply, null, 2)}\n`);
}

for (const row of rows) {
  const kb = row.kb === null ? "—" : `${row.kb.toFixed(1)}KB`;
  console.log(`  ${row.status.padEnd(10)} ${row.id.padEnd(22)} ${kb}`);
}
console.log(`${changed > 0 ? "✓ measured" : "· nothing to measure"} (${changed} entr${changed === 1 ? "y" : "ies"} written, method: esbuild bundle + gzip -9, peers external)`);
process.exit(rows.some((r) => r.status.startsWith("FAILED")) ? 1 : 0);
