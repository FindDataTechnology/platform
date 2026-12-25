#!/usr/bin/env node
/**
 * Agent contract vs implementation drift gate.
 *
 * Every key an agent may write into a component config must exist as a prop on
 * the implementing component. The schemas used to advertise fetch endpoints
 * (`dataEndpoint`, `createEndpoint`, …) the components never implemented —
 * agents following the contract produced configs the components silently
 * ignored. This gate fails when a schema's `properties` key has no matching
 * field on the source component's Props.
 *
 * Deliberately lenient: it unions every `*Props` interface in the mapped src
 * dirs (extending/Omit/intersection included — inherited names appear on the
 * base interface, which is also scanned), and it skips
 *  - `data-hooks.schema.json` (the hooks are functions, not Props components);
 *  - `kind` (schema discriminator, not a prop);
 *  - shared `$defs` (they live in definitions.json, a separate contract).
 * False negatives are acceptable; false positives are not.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schemasDir = join(root, "schemas");
const srcDir = join(root, "src");

// schema file → src component dirs whose Props it must agree with.
const CONTRACTS = {
  "data-table.schema.json": ["data-table"],
  "filter-bar.schema.json": ["filter-bar"],
  "form-dialog.schema.json": ["form-dialog"],
  "master-detail.schema.json": ["master-detail", "data-table"], // list is a DataTable config
  "dashboard-grid.schema.json": ["dashboard-grid"],
  "ui-states.schema.json": ["ui-states"],
  // data-hooks.schema.json intentionally absent — see header.
};

const DISCRIMINATORS = new Set(["kind"]);
// Schema config keys that map to a differently-named prop (component naming, not drift).
const ALIASES = { list: "listConfig" };
// Sub-objects that are a component config of their own (children checked against the union);
// simple value configs (`emptyState`, `pagination`, …) are types, not props — do not descend.
const NESTED_CONFIGS = new Set(["list"]);

/** Every field name declared by `interface/type XxxProps` in a src dir. */
function propsOf(dir) {
  const fields = new Set();
  const files = readdirSync(join(srcDir, dir), { recursive: true });
  for (const file of files) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    const text = readFileSync(join(srcDir, dir, file), "utf8");
    // `[^{]*?` spans the generic params (`<TRow = unknown>`) to the body brace.
    for (const match of text.matchAll(/\b(?:interface|type)\s+\w*Props\b[^{]*?\{([\s\S]*?)\n\}/g)) {
      for (const field of match[1].matchAll(/^\s{2}([A-Za-z_$][\w$]*)\s*\??\s*:/gm)) {
        fields.add(field[1]);
      }
    }
  }
  return fields;
}

function checkProps(node, path, keys, errors, schemaName) {
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    const propKey = ALIASES[key] ?? key;
    if (NESTED_CONFIGS.has(key) && child && typeof child === "object" && child.properties) {
      checkProps(child, `${path}.${key}`, keys, errors, schemaName);
      continue;
    }
    if (!keys.has(propKey) && !DISCRIMINATORS.has(key)) {
      errors.push(`${schemaName}: property "${key}" (at ${path}.${key}) has no matching prop in src/${dirsLabel(schemaName)}`);
    }
  }
}

const CONTRACT_DIRS = Object.fromEntries(Object.entries(CONTRACTS).map(([name, dirs]) => [name, dirs.join("|src/")]));

function dirsLabel(schemaName) {
  return CONTRACT_DIRS[schemaName] ?? "src";
}

const errors = [];
const skipped = [];

if (!("data-hooks.schema.json" in CONTRACTS)) {
  skipped.push("data-hooks.schema.json — hooks are functions, no Props surface to check");
}

for (const [schemaName, dirs] of Object.entries(CONTRACTS)) {
  const schemaPath = join(schemasDir, schemaName);
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const keys = new Set();
  for (const dir of dirs) for (const field of propsOf(dir)) keys.add(field);
  checkProps(schema, schemaName, keys, errors, schemaName);
}

/* ── contract versions: capability index, guides and shipped skill ─────── */
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const capabilityIndex = JSON.parse(readFileSync(join(schemasDir, "capability-index.json"), "utf8"));
if (capabilityIndex.version !== pkg.version) {
  errors.push(`capability-index version ${capabilityIndex.version} != package version ${pkg.version}`);
}
for (const entry of capabilityIndex.components ?? []) {
  if (entry.version !== pkg.version) {
    errors.push(`${entry.id}: capability index version ${entry.version} != ${pkg.version}`);
  }
  const guidePath = join(root, entry.guidePath);
  const guide = readFileSync(guidePath, "utf8");
  const version = guide.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1].match(/^version:\s*([^\s#]+)\s*$/m)?.[1];
  if (!version) errors.push(`${entry.guidePath}: frontmatter is missing version`);
  else if (version !== pkg.version) errors.push(`${entry.guidePath}: version ${version} != ${pkg.version}`);
}
const skillText = readFileSync(join(root, "skills/facet-components/SKILL.md"), "utf8");
const skillVersion = skillText
  .match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1]
  .match(/^metadata:\s*\n(?:[ \t]+.*\n)*?[ \t]+version:\s*([^\s#]+)\s*$/m)?.[1];
if (!skillVersion) errors.push("skills/facet-components/SKILL.md: metadata.version is missing");
else if (skillVersion !== pkg.version) errors.push(`skills/facet-components/SKILL.md: metadata.version ${skillVersion} != ${pkg.version}`);

if (errors.length > 0) {
  console.error(`✗ agent contract drift (${errors.length}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log(`✓ agent contract agrees: ${Object.keys(CONTRACTS).length} schemas, props + versions verified against package ${pkg.version}`);
for (const note of skipped) console.log(`  - ${note}`);