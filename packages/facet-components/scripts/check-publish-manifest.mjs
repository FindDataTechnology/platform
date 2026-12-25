#!/usr/bin/env node
/**
 * Publish manifest gate.
 *
 * `npm pack --dry-run` is the only truth about what a consumer actually gets;
 * this script fails when the tarball would ship an incomplete artifact:
 *   1. package version is a release >= 1.1.0 (the Base UI + registry release);
 *   2. package.json `files` names dist, schemas, docs, skills, registry,
 *      presets and llms.txt;
 *   3. the pack listing contains dist entry points, every capability guide,
 *      every schema, the agent skill, registry/preset/llms files;
 *   4. no source or test file leaks into the tarball.
 *
 * Uses `--ignore-scripts` so a read-only check never triggers a build; `npm run
 * ci` runs the build before this gate, and a standalone caller sees a clear
 * failure if dist is missing.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const index = JSON.parse(readFileSync(resolve(root, "schemas/capability-index.json"), "utf8"));
const registryIndex = JSON.parse(readFileSync(resolve(root, "registry/index.json"), "utf8"));
const errors = [];

function semverAtLeast(version, min) {
  const parse = (v) => v.split("-")[0].split(".").map(Number);
  const a = parse(version);
  const b = parse(min);
  if (a.some(Number.isNaN) || a.length !== 3) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return true;
}

if (!semverAtLeast(String(pkg.version), "1.1.0")) {
  errors.push(`version ${pkg.version} is below the 1.1.0 publish floor`);
}

const REQUIRED_FILES_FIELDS = ["dist", "schemas", "docs", "skills", "registry", "presets", "llms.txt"];
for (const field of REQUIRED_FILES_FIELDS) {
  if (!Array.isArray(pkg.files) || !pkg.files.includes(field)) {
    errors.push(`package.json files[] is missing "${field}"`);
  }
}

let packed;
try {
  const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  packed = JSON.parse(out)[0];
} catch (error) {
  console.error(`✗ check-publish-manifest: npm pack --dry-run failed\n${error.message}`);
  process.exit(1);
}

const paths = new Set((packed?.files ?? []).map((file) => file.path));
const has = (path) => paths.has(path);
const count = (prefix) => [...paths].filter((path) => path.startsWith(prefix)).length;

const REQUIRED_PATHS = [
  "dist/index.js",
  "dist/index.d.ts",
  "dist/styles.css",
  "schemas/capability-index.json",
  "schemas/definitions.json",
  "skills/facet-components/SKILL.md",
  "registry/index.json",
  "registry/data-table.json",
  "presets/finddata.json",
  "llms.txt",
];
for (const path of REQUIRED_PATHS) {
  if (!has(path)) errors.push(`tarball is missing ${path}`);
}

for (const component of index.components ?? []) {
  if (!has(component.schemaPath)) errors.push(`tarball is missing schema ${component.schemaPath}`);
  if (!has(component.guidePath)) errors.push(`tarball is missing guide ${component.guidePath}`);
  const item = (registryIndex.items ?? []).find((entry) => (entry.capabilityIds ?? []).includes(component.id));
  if (!item) {
    errors.push(`registry/index.json has no item covering capability "${component.id}"`);
  } else if (!has(`registry/${item.name}.json`)) {
    errors.push(`tarball is missing registry item registry/${item.name}.json`);
  }
}
const presetPath = index.registry?.preset?.path;
if (presetPath && !has(presetPath)) errors.push(`tarball is missing preset ${presetPath}`);

if (count("dist/") < 15) errors.push(`dist/ looks truncated (${count("dist/")} files)`);
if (count("docs/for-agents/") < 7) errors.push(`docs/for-agents/ looks truncated (${count("docs/for-agents/")} files)`);
if (count("registry/") < 10) errors.push(`registry/ looks truncated (${count("registry/")} files)`);

const leaked = [...paths].filter((path) => /^(src|test)\//.test(path) || path.endsWith(".tsbuildinfo"));
if (leaked.length > 0) errors.push(`tarball leaks source/test files: ${leaked.slice(0, 5).join(", ")}`);

if (errors.length > 0) {
  console.error(`✗ check-publish-manifest failed (${errors.length}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `✓ publish manifest ok: @${pkg.name.replace(/^@/, "")}@${packed.version} — ${paths.size} files, ` +
    `dist ${count("dist/")}, schemas ${count("schemas/")}, guides ${count("docs/for-agents/")}, ` +
    `registry ${count("registry/")}, presets ${count("presets/")}, llms.txt present`
);