// builtin-capabilities.js — single source of truth for platform builtin capabilities
// (change: unify-builtin-capability-inventory). Reads lib/builtin-capabilities.json
// and exports derived lists for the five consumers (core, shared, bundled, annotated,
// scripts). Alias resolution: stable name + aliases all resolve to the same entry.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DATA = JSON.parse(readFileSync(join(__dirname, "builtin-capabilities.json"), "utf8"));

const byName = new Map();
const byAnyName = new Map();
for (const e of DATA.entries) {
  byName.set(e.name, e);
  byAnyName.set(e.name, e);
  for (const alias of e.aliases ?? []) {
    byAnyName.set(alias, e);
  }
}

export const BUILTIN_CAPABILITIES = DATA.entries;

/** Lookup by stable name or any alias; returns the entry or null. */
export function builtinByAnyName(name) {
  return byAnyName.get(name) ?? null;
}

/** Derive MCP_STARTUP_CORE_NAMES (stable names only). */
export function startupCoreNames() {
  return DATA.entries
    .filter((e) => e.faces?.includes("core"))
    .map((e) => e.name);
}

/** Derive SHARED_SATELLITE_SERVERS (stable names only). */
export function sharedSatelliteNames() {
  return DATA.entries
    .filter((e) => e.faces?.includes("shared"))
    .map((e) => e.name);
}

/** Derive bundled seed names (stable names only; aliases not seeded). */
export function bundledSeedNames() {
  return DATA.entries
    .filter((e) => e.faces?.includes("bundled"))
    .map((e) => e.name);
}

/** Derive annotated names (stable names only). */
export function annotatedNames() {
  return DATA.entries
    .filter((e) => e.faces?.includes("annotated"))
    .map((e) => e.name);
}

/** All stable names that have a server script (impl !== "N/A"). */
export function scriptedNames() {
  return DATA.entries
    .filter((e) => e.impl && e.impl !== "N/A")
    .map((e) => e.name);
}

/** All platform-only names (not portable to third-party harness). */
export function platformOnlyNames() {
  return DATA.entries
    .filter((e) => e.hosting === "platform-only")
    .map((e) => e.name);
}

/** All portable names. */
export function portableNames() {
  return DATA.entries
    .filter((e) => e.hosting === "portable")
    .map((e) => e.name);
}

/** Check script existence for all entries; return missing array. */
export function checkScriptsExist() {
  const missing = [];
  for (const e of DATA.entries) {
    if (e.impl && e.impl !== "N/A") {
      try {
        readFileSync(join(__dirname, "..", e.impl), "utf8");
      } catch {
        missing.push(e.name);
      }
    }
  }
  return missing;
}

/** Validate coverage: every face is in the inventory. */
export function checkCoverage() {
  const faces = ["core", "shared", "bundled", "annotated"];
  const errors = [];
  for (const face of faces) {
    const derived = DATA.entries.filter((e) => e.faces?.includes(face)).map((e) => e.name);
    // Nothing to compare against here; this is the source.
    if (derived.length === 0) errors.push(`face ${face} has zero entries`);
  }
  return errors;
}