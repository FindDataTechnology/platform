#!/usr/bin/env node
/**
 * Runtime dependency whitelist guard.
 *
 * The contract is "peer React only, plus exactly one runtime dependency:
 * @base-ui/react". This script proves it from the shipped output when `dist/`
 * exists, and from source otherwise, so it can fail fast in a bare checkout.
 * Anything that is not React, @base-ui/react, or a relative module is a
 * violation. Pass `--src` to force scanning source even when `dist/` exists.
 *
 * One governed exception: a domain adapter listed in
 * `registry/kernel-boundary.json` may import its own optional peer, and only
 * inside its own directory. The kernel (everything else) stays untouched, and
 * an adapter that is not registered here cannot import anything extra.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcOnly = process.argv.includes("--src");
const entryDir = !srcOnly && existsSync(join(root, "dist")) ? join(root, "dist") : join(root, "src");
const scannedFrom = relative(root, entryDir);

const boundary = JSON.parse(readFileSync(join(root, "registry/kernel-boundary.json"), "utf8"));
const adapters = boundary.adapters ?? [];

const ALLOWED = [
  /^react$/,
  /^react\//,
  /^react-dom$/,
  /^react-dom\//,
  /^react\/jsx-runtime$/,
  /^@base-ui\/react$/,
  /^@base-ui\/react\//,
];
const ALLOWED_RUNTIME_DEPS = boundary.kernelRuntimeDeps ?? ["@base-ui/react"];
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

/** Comments quote example imports; only code counts. */
const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const files = walk(entryDir);
const violations = [];
for (const file of files) {
  const text = stripComments(readFileSync(file, "utf8"));
  for (const pattern of [IMPORT_RE, REQUIRE_RE, DYNAMIC_RE]) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier) continue;
      if (specifier.startsWith(".") || specifier.startsWith("node:") || specifier.startsWith("/")) continue;
      if (ALLOWED.some((rule) => rule.test(specifier))) continue;
      const owner = adapters.find((adapter) =>
        relative(root, file).startsWith(adapter.dir.replace(/^src\//, "src/"))
      );
      const peerAllowed = (owner?.optionalPeers ?? []).some(
        (name) => specifier === name || specifier.startsWith(`${name}/`)
      );
      if (peerAllowed) continue;
      violations.push(`${relative(root, file)}: ${specifier}`);
    }
  }
}

const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const runtimeDeps = Object.keys(manifest.dependencies ?? {});
const peerDeps = Object.keys(manifest.peerDependencies ?? {});
const adapterPeers = adapters.flatMap((adapter) => adapter.optionalPeers ?? []);
const optionalMeta = manifest.peerDependenciesMeta ?? {};
const undeclaredPeers = peerDeps.filter(
  (name) => !/^react(-dom)?$/.test(name) && !(adapterPeers.includes(name) && optionalMeta[name]?.optional)
);

const extraRuntimeDeps = runtimeDeps.filter((name) => !ALLOWED_RUNTIME_DEPS.includes(name));
if (runtimeDeps.length === 0)
  violations.push(`package.json declares no runtime dependencies; expected exactly ${ALLOWED_RUNTIME_DEPS.join(", ")}`);
if (extraRuntimeDeps.length > 0)
  violations.push(`package.json runtime dependencies beyond @base-ui/react: ${extraRuntimeDeps.join(", ")}`);
if (undeclaredPeers.length > 0) violations.push(`package.json peers beyond React: ${undeclaredPeers.join(", ")}`);

if (violations.length > 0) {
  console.error(`✗ dependency whitelist check failed (scanned ${scannedFrom}, ${files.length} files, adapters: ${adapters.length})`);
  for (const violation of violations) console.error(`  - ${violation}`);
  process.exit(1);
}

console.log(
  `✓ dependency whitelist ok (scanned ${scannedFrom}, ${files.length} files, runtime deps: ${runtimeDeps.join(", ") || "none"}, peers: ${peerDeps.join(", ") || "none"}, governed adapters: ${adapters.map((adapter) => adapter.id).join(", ") || "none"})`
);
