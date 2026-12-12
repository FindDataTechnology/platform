#!/usr/bin/env node
/**
 * Zero runtime dependency guard.
 *
 * The contract is "peer React only". This script proves it from the shipped
 * output when `dist/` exists, and from source otherwise, so it can fail fast in
 * a bare checkout. Anything that is not React, a React subpath, or a relative
 * module is a violation.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entryDir = existsSync(join(root, "dist")) ? join(root, "dist") : join(root, "src");
const scannedFrom = relative(root, entryDir);

const ALLOWED = [/^react$/, /^react\//, /^react-dom$/, /^react-dom\//, /^react\/jsx-runtime$/];
const IMPORT_RE = /(?:^|[\s;}])(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/g;
const REQUIRE_RE = /\brequire\(\s*["']([^"']+)["']\s*\)/g;
const DYNAMIC_RE = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(js|mjs|cjs|ts|tsx|jsx)$/.test(entry) && !entry.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

const files = walk(entryDir);
const violations = [];
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const pattern of [IMPORT_RE, REQUIRE_RE, DYNAMIC_RE]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier) continue;
      if (specifier.startsWith(".") || specifier.startsWith("node:") || specifier.startsWith("/")) continue;
      if (ALLOWED.some((rule) => rule.test(specifier))) continue;
      violations.push(`${relative(root, file)}: ${specifier}`);
    }
  }
}

const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const runtimeDeps = Object.keys(manifest.dependencies ?? {});
const peerDeps = Object.keys(manifest.peerDependencies ?? {});
const undeclaredPeers = peerDeps.filter((name) => !/^react(-dom)?$/.test(name));

if (runtimeDeps.length > 0) violations.push(`package.json declares runtime dependencies: ${runtimeDeps.join(", ")}`);
if (undeclaredPeers.length > 0) violations.push(`package.json peers beyond React: ${undeclaredPeers.join(", ")}`);

if (violations.length > 0) {
  console.error(`✗ zero-dependency check failed (scanned ${scannedFrom}, ${files.length} files)`);
  for (const violation of violations) console.error(`  - ${violation}`);
  process.exit(1);
}

console.log(`✓ zero runtime dependencies (scanned ${scannedFrom}, ${files.length} files, peers: ${peerDeps.join(", ") || "none"})`);
