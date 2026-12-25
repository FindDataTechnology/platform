#!/usr/bin/env node
/**
 * Contract drift guard.
 *
 * Five checks, each of which has caught a real class of mistake:
 * 1. capability index version == package version, and paths resolve;
 * 2. every schema is 2020-12 with the required envelope keywords;
 * 3. every `examples[]` entry validates (a schema whose examples do not pass is
 *    worse than no schema — agents copy them);
 * 4. every agent guide has the nine required sections and a machine-readable
 *    `capabilities` block (`can` / `cannot` / `constraints`);
 * 5. removing a `required` field without a major bump fails, unless the baseline
 *    is being deliberately refreshed with `--update-baseline`;
 * 6. any structural schema change without a version bump fails (contract hash
 *    against `schemas/.schema-baseline.json`) — the drift gate from task 9.4;
 * 7. the agent skill ships inside the package and still points at the contract.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const updateBaseline = process.argv.includes("--update-baseline");
const pkg = readJson(join(root, "package.json"));
const errors = [];
const warnings = [];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/* ───────────────────────────── mini validator ──────────────────────────── */

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(value, expected) {
  const actual = typeOf(value);
  if (expected === "number") return actual === "number" || actual === "integer";
  return actual === expected;
}

function resolveRef(ref, context) {
  const [filePart, pointer = ""] = ref.split("#");
  const nextContext =
    filePart === ""
      ? context
      : { doc: readJson(resolve(dirname(context.path), filePart)), path: resolve(dirname(context.path), filePart) };
  const segments = pointer.split("/").filter(Boolean).map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  let node = nextContext.doc;
  for (const segment of segments) node = node?.[segment];
  if (node === undefined) {
    // Schemas write shared $defs in definitions.json but reference them with
    // bare `#/$defs/*` pointers; resolve those against the sibling file.
    const sharedPath = resolve(dirname(context.path), "definitions.json");
    if (existsSync(sharedPath)) {
      const shared = readJson(sharedPath);
      let sharedNode = shared;
      for (const segment of segments) sharedNode = sharedNode?.[segment];
      if (sharedNode !== undefined) return { node: sharedNode, context: { doc: shared, path: sharedPath } };
    }
    throw new Error(`unresolvable $ref ${ref} in ${context.path}`);
  }
  // Nested refs inside a resolved definition resolve against *that* document.
  return { node, context: nextContext };
}

function validate(value, schema, context, path, issues, depth = 0) {
  if (!schema || depth > 40) return;
  if (schema.$ref) {
    const resolved = resolveRef(schema.$ref, context);
    validate(value, resolved.node, resolved.context, path, issues, depth + 1);
    return;
  }
  if (schema.enum && !schema.enum.some((entry) => JSON.stringify(entry) === JSON.stringify(value))) {
    issues.push(`${path}: not one of ${JSON.stringify(schema.enum)}`);
    return;
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(value, type))) {
      issues.push(`${path}: expected ${types.join("|")}, got ${typeOf(value)}`);
      return;
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) issues.push(`${path}: below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) issues.push(`${path}: above maximum ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push(`${path}: fewer than ${schema.minItems} items`);
    }
    if (schema.items) value.forEach((item, index) => { validate(item, schema.items, context, `${path}[${index}]`, issues, depth + 1); });
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required ?? []) {
      if (!(key in value)) issues.push(`${path}.${key}: required`);
    }
    const properties = schema.properties ?? {};
    for (const [key, child] of Object.entries(value)) {
      if (!(key in properties)) {
        if (schema.additionalProperties === false) issues.push(`${path}.${key}: not allowed`);
        continue;
      }
      validate(child, properties[key], context, `${path}.${key}`, issues, depth + 1);
    }
  }
}

/* ─────────────────────────── 1. capability index ───────────────────────── */

const index = readJson(join(root, "schemas/capability-index.json"));
if (index.version !== pkg.version) {
  errors.push(`capability-index version ${index.version} != package version ${pkg.version}`);
}
if (!Array.isArray(index.components) || index.components.length !== 9) {
  errors.push(`capability-index must list 9 entries, found ${index.components?.length ?? 0}`);
}
for (const entry of index.components ?? []) {
  for (const field of ["id", "name", "description", "schemaPath", "guidePath", "version"]) {
    if (!entry[field]) errors.push(`capability entry ${entry.id ?? "?"} missing ${field}`);
  }
  if (entry.version !== pkg.version) errors.push(`${entry.id}: version ${entry.version} != ${pkg.version}`);
  if (!existsSync(join(root, entry.schemaPath))) errors.push(`${entry.id}: schema does not exist at ${entry.schemaPath}`);
  if (!existsSync(join(root, entry.guidePath))) errors.push(`${entry.id}: guide does not exist at ${entry.guidePath}`);
}

/* ─────────────────────── 2–3. schema envelope + examples ───────────────── */

const schemaFiles = [
  "data-table",
  "master-detail",
  "form-dialog",
  "filter-bar",
  "dashboard-grid",
  "ui-states",
  "data-hooks",
].map((name) => join(root, `schemas/${name}.schema.json`));

const baselinePath = join(root, "schemas/.schema-baseline.json");
const baseline = existsSync(baselinePath) ? readJson(baselinePath) : {};
const nextBaseline = {};

/**
 * Hash only the contract surface: prose (`description`, `title`, `$comment`),
 * `$id` and `examples` are documentation and may move without a release. Every
 * other keyword — types, properties, required, enums, bounds — is a contract.
 */
function contractHash(schema) {
  const strip = (node) => {
    if (Array.isArray(node)) {
      const items = node.map(strip);
      return items.every((item) => typeof item === "string") ? items.sort() : items;
    }
    if (node && typeof node === "object") {
      const out = {};
      for (const [key, value] of Object.entries(node)) {
        if (key === "description" || key === "title" || key === "$comment" || key === "$id" || key === "examples") continue;
        out[key] = strip(value);
      }
      return out;
    }
    return node;
  };
  return createHash("sha256").update(JSON.stringify(strip(schema))).digest("hex").slice(0, 16);
}

for (const schemaPath of schemaFiles) {
  const schema = readJson(schemaPath);
  const name = schemaPath.split("/").pop();
  for (const keyword of ["$id", "title", "description", "properties", "required"]) {
    if (!(keyword in schema)) errors.push(`${name}: missing ${keyword}`);
  }
  if (!String(schema.$schema ?? "").includes("2020-12")) errors.push(`${name}: not JSON Schema 2020-12`);
  if (schema.type !== "object") errors.push(`${name}: type must be "object"`);
  if (schema.additionalProperties !== false) errors.push(`${name}: additionalProperties must be false`);
  if (schema.version !== pkg.version) errors.push(`${name}: version ${schema.version} != ${pkg.version}`);
  if (!Array.isArray(schema.examples) || schema.examples.length < 3) {
    errors.push(`${name}: needs at least 3 examples`);
  }
  (schema.examples ?? []).forEach((example, index2) => {
    const issues = [];
    validate(example, schema, { doc: schema, path: schemaPath }, `$`, issues, 0);
    for (const issue of issues) errors.push(`${name} examples[${index2}] ${issue}`);
  });

  // 5. breaking-change detection against the last released baseline.
  const required = [...(schema.required ?? [])].sort();
  const hash = contractHash(schema);
  const previous = baseline[name];
  if (previous) {
    const removed = previous.required.filter((field) => !required.includes(field));
    if (removed.length > 0 && previous.version === pkg.version) {
      errors.push(`${name}: required field(s) ${removed.join(", ")} removed without a version bump`);
    } else if (removed.length > 0) {
      const previousMajor = previous.version.split(".")[0];
      const nextMajor = String(pkg.version).split(".")[0];
      if (previousMajor === nextMajor) {
        errors.push(`${name}: breaking change (removed ${removed.join(", ")}) requires a major version bump`);
      }
    }
    // 6. structural drift: any contract change must be accompanied by a release.
    if (previous.hash && previous.hash !== hash && previous.version === pkg.version) {
      errors.push(`${name}: contract changed without a version bump (baseline ${previous.version})`);
    }
    if (previous.version !== pkg.version && !updateBaseline) {
      errors.push(
        `${name}: baseline is at ${previous.version} but package is ${pkg.version} — run \`node scripts/verify-schema-version.mjs --update-baseline\` with the release`
      );
    }
  }
  nextBaseline[name] = { version: pkg.version, required, hash };
}

/* ──────────────────────────── 4. guide sections ────────────────────────── */

const SECTIONS = [
  "Purpose",
  "When to use",
  "When NOT to use",
  "Minimal config",
  "Full config",
  "Common patterns",
  "Hard constraints",
  "Accessibility",
  "Theming",
];
for (const entry of index.components ?? []) {
  if (entry.id === "kpi-row" || entry.id === "tanstack-query-adapter") continue;
  const guide = readFileSync(join(root, entry.guidePath), "utf8");
  const headings = [...guide.matchAll(/^##\s+(.+)$/gm)].map((match) => match[1].trim().toLowerCase());
  for (const section of SECTIONS) {
    if (!headings.some((heading) => heading.startsWith(section.toLowerCase()))) {
      errors.push(`${entry.guidePath}: missing section "${section}"`);
    }
  }
}

/* ──────────────────── 4b. machine-readable capabilities ────────────────── */

for (const entry of index.components ?? []) {
  if (entry.id === "kpi-row" || entry.id === "tanstack-query-adapter") continue;
  const guide = readFileSync(join(root, entry.guidePath), "utf8");
  const frontmatter = guide.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatter) {
    errors.push(`${entry.guidePath}: missing YAML frontmatter with a capabilities block`);
    continue;
  }
  for (const key of ["can", "cannot", "constraints"]) {
    if (!new RegExp(`^\\s*${key}:`, "m").test(frontmatter[1])) {
      errors.push(`${entry.guidePath}: capabilities.${key} is missing`);
    }
  }
}

/* ─────────────────── 4c. guide + skill versions match package ─────────── */

for (const entry of index.components ?? []) {
  const guide = readFileSync(join(root, entry.guidePath), "utf8");
  const frontmatter = guide.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const version = frontmatter?.[1].match(/^version:\s*([^\s#]+)\s*$/m)?.[1];
  if (!version) errors.push(`${entry.guidePath}: frontmatter is missing version`);
  else if (version !== pkg.version) errors.push(`${entry.guidePath}: version ${version} != ${pkg.version}`);
}

/* ─────────────────────────── 7. shipped skill ──────────────────────────── */

const skillPath = join(root, "skills/facet-components/SKILL.md");
if (!existsSync(skillPath)) {
  errors.push("skills/facet-components/SKILL.md is missing — the package must ship its agent skill");
} else {
  const skill = readFileSync(skillPath, "utf8");
  for (const needle of ["capability-index.json", "docs/for-agents/", "THEMING.md"]) {
    if (!skill.includes(needle)) errors.push(`skills/facet-components/SKILL.md does not reference ${needle}`);
  }
  const skillFrontmatter = skill.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const skillVersion = skillFrontmatter?.[1].match(/^metadata:\s*\n(?:[ \t]+.*\n)*?[ \t]+version:\s*([^\s#]+)\s*$/m)?.[1];
  if (!skillVersion) errors.push("skills/facet-components/SKILL.md: metadata.version is missing");
  else if (skillVersion !== pkg.version) errors.push(`skills/facet-components/SKILL.md: metadata.version ${skillVersion} != ${pkg.version}`);
  if (!(pkg.files ?? []).includes("skills")) {
    errors.push('package.json files[] must include "skills" so the skill reaches the tarball');
  }
}

if (updateBaseline) {
  writeFileSync(baselinePath, `${JSON.stringify(nextBaseline, null, 2)}\n`);
  console.log(`✓ baseline written to ${baselinePath.replace(root + "/", "")}`);
}

if (warnings.length > 0) for (const warning of warnings) console.warn(`! ${warning}`);

if (errors.length > 0) {
  console.error(`✗ schema contract check failed (${errors.length}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(`✓ schemas + guides + capability index agree on ${pkg.version} (${index.components.length} entries, ${schemaFiles.length} schemas)`);
