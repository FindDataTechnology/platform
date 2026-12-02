// ── Harness catalog loader (openspec: unify-harness-capability-domain, D1) ──
//
// One record per harness id (lib/harness-catalog.json). Consumers that cannot
// import JSON directly use these helpers; the web app and the CLI pin their own
// tables to the same file by test (scripts/test-facet-docs-facts.mjs).
//
// Server, gateway and agent-runner are plain ESM: read + parse here rather than
// relying on JSON import attributes at every call site.

import { readFileSync } from "node:fs";

export const HARNESS_CATALOG_PATH = new URL("./harness-catalog.json", import.meta.url);
export const HARNESS_CATALOG = JSON.parse(readFileSync(HARNESS_CATALOG_PATH, "utf8"));
export const HARNESSES = HARNESS_CATALOG.harnesses;

const BY_ID = new Map(HARNESSES.map((h) => [h.id, h]));
const BY_NAME = new Map();
for (const h of HARNESSES) {
  BY_NAME.set(h.id, h.id);
  for (const alias of h.aliases ?? []) BY_NAME.set(alias, h.id);
  for (const name of h.execute?.names ?? []) BY_NAME.set(name, h.id);
}

/** Canonical id for an id or any declared alias/runner name, else null. */
export function canonicalHarnessId(name) {
  return BY_NAME.get(String(name ?? "")) ?? null;
}

export function getHarness(name) {
  const id = canonicalHarnessId(name);
  return id ? BY_ID.get(id) ?? null : null;
}

/** Records carrying the requested facet ("install" | "execute"). */
export function harnessesWithFacet(facet) {
  return HARNESSES.filter((h) => Boolean(h[facet]));
}

export function installHarnessIds() {
  return harnessesWithFacet("install").map((h) => h.id);
}

export function executeHarnessIds() {
  return harnessesWithFacet("execute").map((h) => h.id);
}

/** Validate catalog invariants without throwing; returns a list of problems. */
export function validateHarnessCatalog(catalog = HARNESS_CATALOG) {
  const errors = [];
  const seenIds = new Set();
  const seenNames = new Map();
  for (const h of catalog.harnesses ?? []) {
    if (!h.id || typeof h.id !== "string") {
      errors.push("a record has no id");
      continue;
    }
    if (seenIds.has(h.id)) errors.push(`duplicate id '${h.id}'`);
    seenIds.add(h.id);
    if (!h.install && !h.execute) errors.push(`'${h.id}' has neither an install nor an execute facet`);
    for (const name of [h.id, ...(h.aliases ?? []), ...(h.execute?.names ?? [])]) {
      const owner = seenNames.get(name);
      if (owner && owner !== h.id) errors.push(`name '${name}' is claimed by both '${owner}' and '${h.id}'`);
      seenNames.set(name, h.id);
    }
    if (h.install) {
      for (const key of ["skillsDir", "mcpFile"]) {
        if (typeof h.install[key] !== "string" || !h.install[key]) errors.push(`'${h.id}'.install.${key} must be a non-empty string`);
      }
      if (!["json", "toml", "yaml"].includes(h.install.mcpShape?.format)) errors.push(`'${h.id}'.install.mcpShape.format must be json|toml|yaml`);
    }
    if (h.execute && !["dsh", "acp", "cursor-agent", "cli"].includes(h.execute.adapter)) errors.push(`'${h.id}'.execute.adapter must be dsh|acp|cursor-agent|cli`);
  }
  return errors;
}
