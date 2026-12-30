#!/usr/bin/env node
/**
 * Component-supply governance — pure logic, no I/O beyond reading files handed to it.
 *
 * Contract enforced here (one place, machine-checked):
 *   1. every governed capability that is imported exists in registry/supply.json
 *   2. a banned package is never imported
 *   3. one replacesGroup has one active runtime; importing two is an error,
 *      importing a deprecated one next to its successor is a ratchet warning
 *   4. every entry carries the fields the registry contract requires
 *
 * Nothing here knows about React, bundlers or the network: it reads source text,
 * so it runs in a bare checkout and inside CI alike.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REQUIRED_FIELDS = [
  "id",
  "layer",
  "package",
  "version",
  "license",
  "status",
  "replacesGroup",
  "wrapper",
  "owner",
  "gzipKB",
  "measuredAt",
];
const LAYERS = new Set(["L0", "L1", "L2", "L3"]);
const STATUSES = new Set(["active", "planned", "candidate", "deprecated", "banned"]);
const SOURCE_EXT = /\.(ts|tsx|js|mjs|cjs|jsx)$/;

/** Package name of an import specifier: `@scope/name/sub` → `@scope/name`. */
export function packageName(specifier) {
  if (!specifier || specifier.startsWith(".") || specifier.startsWith("/")) return null;
  if (specifier.startsWith("node:")) return null;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

const IMPORT_RE =
  /(?:^|[\s;}])(?:import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/g;
const REQUIRE_RE = /\brequire\(\s*["']([^"']+)["']\s*\)/g;
const DYNAMIC_RE = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** Extract imports from one source string. `typeOnly` imports never ship code. */
export function parseImports(source, file = "<memory>") {
  const found = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    if (!match[2]) continue;
    const pkg = packageName(match[2]);
    if (!pkg) continue;
    found.push({ file, specifier: match[2], pkg, dynamic: false, typeOnly: Boolean(match[1]) });
  }
  for (const pattern of [REQUIRE_RE, DYNAMIC_RE]) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const pkg = packageName(match[1]);
      if (!pkg) continue;
      found.push({
        file,
        specifier: match[1],
        pkg,
        dynamic: pattern === DYNAMIC_RE,
        typeOnly: false,
      });
    }
  }
  return found;
}

/** Walk a directory tree and collect imports from every source file. */
export function scanImports(root, dirs = ["src"], options = {}) {
  const skip = new Set(["node_modules", "dist", ".git", ...(options.skip ?? [])]);
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skip.has(entry)) continue;
      const path = join(dir, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) walk(path);
      else if (SOURCE_EXT.test(entry) && !entry.endsWith(".d.ts")) {
        out.push(...parseImports(readFileSync(path, "utf8"), relative(root, path)));
      }
    }
  };
  for (const dir of dirs) walk(join(root, dir));
  return out;
}

/**
 * Structural validation of the registry document itself.
 *
 * `options.imported` is the set of package names the sources actually import. When it
 * is supplied, an active entry that nothing imports is *not* UNMEASURED: a candidate
 * sitting in the registry costs the bundle nothing, so demanding its gzip before it has
 * been adopted only produces noise and hides the entries that really do ship.
 */
export function validateRegistry(registry, options = {}) {
  const imported = options.imported instanceof Set ? options.imported : null;
  const errors = [];
  const warnings = [];
  const entries = registry?.entries ?? [];
  if (!Array.isArray(entries) || entries.length === 0) {
    errors.push({ code: "REGISTRY_EMPTY", message: "registry entries is empty" });
    return { errors, warnings };
  }
  const seen = new Set();
  for (const entry of entries) {
    const label = entry?.id ?? "<no id>";
    for (const field of REQUIRED_FIELDS) {
      if (!(field in (entry ?? {}))) {
        errors.push({
          code: "MISSING_REGISTRY_FIELD",
          entry: label,
          message: `${label}: missing field "${field}"`,
        });
      }
    }
    if (entry?.id && seen.has(entry.id)) {
      errors.push({ code: "MISSING_REGISTRY_FIELD", entry: entry.id, message: `duplicate id "${entry.id}"` });
    }
    if (entry?.id) seen.add(entry.id);
    if (entry?.layer && !LAYERS.has(entry.layer)) {
      errors.push({ code: "LAYER_INVALID", entry: label, message: `${label}: unknown layer "${entry.layer}"` });
    }
    if (entry?.status && !STATUSES.has(entry.status)) {
      errors.push({ code: "STATUS_INVALID", entry: label, message: `${label}: unknown status "${entry.status}"` });
    }
    const measuredNull = entry?.gzipKB === null || entry?.gzipKB === undefined || entry?.measuredAt === null;
    const shipped = !imported || (entry?.package ? imported.has(entry.package) : imported.has(entry?.id));
    if (measuredNull && entry?.status === "active" && shipped) {
      warnings.push({
        code: "UNMEASURED",
        entry: label,
        message: `${label}: active but gzipKB/measuredAt is null — measure it before the next release`,
      });
    }
  }
  return { errors, warnings };
}

/**
 * Cross-check imports against the registry.
 * `strict` promotes ratchet warnings (deprecated still in use) to errors.
 */
export function governanceReport({ registry, imports, strict = false }) {
  const importedPackages = new Set((imports ?? []).filter((item) => !item.typeOnly).map((item) => item.pkg));
  const { errors, warnings } = validateRegistry(registry, { imported: importedPackages });
  const entries = registry?.entries ?? [];
  const byPackage = new Map();
  for (const entry of entries) {
    if (entry.package && entry.package !== "self") byPackage.set(entry.package, entry);
  }
  const watched = (registry?.watched ?? []).map((pattern) => new RegExp(pattern));

  const governed = imports.filter((item) => !item.typeOnly);
  const usedByPackage = new Map();
  for (const item of governed) {
    if (!usedByPackage.has(item.pkg)) usedByPackage.set(item.pkg, []);
    usedByPackage.get(item.pkg).push(item);
  }

  for (const [pkg, uses] of usedByPackage) {
    const entry = byPackage.get(pkg);
    const watchedHit = watched.some((rule) => rule.test(pkg));
    if (!entry) {
      if (watchedHit) {
        for (const use of uses) {
          errors.push({
            code: "UNREGISTERED_DEPENDENCY",
            file: use.file,
            package: pkg,
            message: `${use.file}: "${pkg}" is a governed capability but has no registry entry — register it or use an active alternative`,
          });
        }
      }
      continue;
    }
    if (entry.status === "banned") {
      for (const use of uses) {
        errors.push({
          code: "BANNED_DEPENDENCY",
          file: use.file,
          package: pkg,
          message: `${use.file}: "${pkg}" is banned (${entry.note ?? "see registry"})`,
        });
      }
    }
    if (entry.status === "deprecated") {
      const target = strict ? errors : warnings;
      for (const file of new Set(uses.map((use) => use.file))) {
        target.push({
          code: "DEPRECATED_IN_USE",
          file,
          package: pkg,
          message: `${file}: "${pkg}" is deprecated — migrate to ${entry.replacedBy ?? "its successor"}`,
        });
      }
    }
    if (entry.status === "planned" || entry.status === "candidate") {
      warnings.push({
        code: "NOT_YET_ACTIVE",
        file: uses[0]?.file,
        package: pkg,
        message: `${pkg} is ${entry.status} in the registry but is already imported`,
      });
    }
  }

  // One replacesGroup, one runtime: two imported actives is an error; an active
  // plus its deprecated predecessor is the ratchet case handled above.
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.replacesGroup) continue;
    if (!groups.has(entry.replacesGroup)) groups.set(entry.replacesGroup, []);
    groups.get(entry.replacesGroup).push(entry);
  }
  for (const [group, members] of groups) {
    const importedActives = members.filter(
      (entry) => entry.status === "active" && usedByPackage.has(entry.package)
    );
    if (importedActives.length > 1) {
      errors.push({
        code: "DUPLICATE_RUNTIME",
        group,
        message: `${group}: two active runtimes are imported (${importedActives
          .map((entry) => entry.package)
          .join(", ")}) — keep one, retire the other`,
      });
    }
  }

  return { errors, warnings };
}

/** Convenience: the human summary printed by the CLI. */
export function summarize(result) {
  const counts = {};
  for (const item of [...result.errors, ...result.warnings]) {
    counts[item.code] = (counts[item.code] ?? 0) + 1;
  }
  return counts;
}
