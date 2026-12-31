#!/usr/bin/env node
// ── Mini-program main-package size gate (WeChat hard limit) ──────────────────
//
// WeChat caps EACH package at 2 MB. The main package holds the core pages; every
// business page set lives in its own `pages/<surface>` subpackage so its bytes do
// NOT count against the main budget (openspec: ship-miniprogram-inside-wechat-limit
// 1.1, 2.1). A gate that only measured dist/ total would pass a 2MB-over budget as
// long as subpackages existed, so this measures the MAIN package specifically:
// every emitted file in `dist/` EXCEPT files under a subpackage root declared in
// `dist/app.json` (subPackages[]/subpackages[].root). Over 2 MB ⇒ red, and it names
// the largest contributing files so the fix is obvious.
//
//   node scripts/verify-miniapp-size.mjs            # build first, then measure
//   node scripts/verify-miniapp-size.mjs --no-build # reuse an existing dist/
//   node scripts/verify-miniapp-size.mjs --dist <dir> --no-build   # fixture
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MINIAPP = path.join(ROOT, "miniapp");
const LIMIT = 2 * 1024 * 1024; // WeChat hard limit per package

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const dist = path.resolve(arg("dist", path.join(MINIAPP, "dist")));
if (!process.argv.includes("--no-build")) {
  console.log("[size] building the mini program (npm run build:weapp)…");
  execFileSync("npm", ["run", "build:weapp"], { cwd: MINIAPP, stdio: "inherit" });
}
if (!existsSync(path.join(dist, "app.json"))) {
  console.error(`[size] no build artifact at ${dist}/app.json — run the build first (or drop --no-build)`);
  process.exit(2);
}

const appJson = JSON.parse(readFileSync(path.join(dist, "app.json"), "utf8"));
// Subpackage roots whose bytes are exempt from the main-package budget.
const subRoots = (appJson.subPackages ?? appJson.subpackages ?? [])
  .map((sp) => String(sp.root ?? "").replace(/\/+$/, ""))
  .filter(Boolean);
const inSubpackage = (rel) => subRoots.some((r) => rel === r || rel.startsWith(`${r}/`));

function walk(dir, rel = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(full, nextRel));
    else out.push({ rel: nextRel, bytes: statSync(full).size });
  }
  return out;
}

const files = walk(dist);
const mainFiles = files.filter((f) => !inSubpackage(f.rel));
const mainBytes = mainFiles.reduce((s, f) => s + f.bytes, 0);
const totalBytes = files.reduce((s, f) => s + f.bytes, 0);
const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;

console.log(`[size] main package: ${mb(mainBytes)} / 2 MB limit (${mainFiles.length} files)`);
console.log(`[size] total dist:   ${mb(totalBytes)} (${files.length} files), subpackages: [${subRoots.join(", ") || "none"}]`);

if (mainBytes > LIMIT) {
  const top = mainFiles.sort((a, b) => b.bytes - a.bytes).slice(0, 10);
  console.error(`\n✖ main package exceeds the 2 MB WeChat limit by ${mb(mainBytes - LIMIT)}`);
  console.error("  largest main-package contributors:");
  for (const f of top) console.error(`    ${mb(f.bytes).padStart(8)}  ${f.rel}`);
  console.error("  fix: move a page set's bytes into its pages/<surface> subpackage (app.config.ts), or slim the above.");
  process.exit(1);
}
console.log("[size] ✓ main package within the 2 MB limit");
