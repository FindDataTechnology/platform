// ── Ability domain owner registry (ability-domain-owners/1) ──────────────
//
// Accountability for an ability lives at the DOMAIN level by default: one
// accountable team owns every ability in its domain. A manifest `owner` field
// stays legal as an optional override, but an ability does not need to repeat
// the domain owner just to satisfy a completeness checklist.
//
// This module is pure file/data logic (no database, no runtime publication
// side effects) so inventory/CLI/report code shares the same resolution rule.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DOMAIN_OWNER_SCHEMA = "ability-domain-owners/1";
export const DEFAULT_DOMAIN_OWNER_REGISTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "abilities",
  "domain-owners.json",
);

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/** Validate + normalize an ability-domain-owners/1 document. */
export function normalizeDomainOwnerRegistry(doc) {
  const errors = [];
  const owners = {};
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, owners, errors: ["registry: must be an object"] };
  }
  if (doc.schema !== DOMAIN_OWNER_SCHEMA) {
    errors.push(`schema: must be '${DOMAIN_OWNER_SCHEMA}'`);
  }
  const domains = doc.domains;
  if (!domains || typeof domains !== "object" || Array.isArray(domains)) {
    errors.push("domains: required object");
    return { ok: false, owners, errors };
  }
  for (const [rawDomain, entry] of Object.entries(domains)) {
    const domain = String(rawDomain).trim();
    const owner = typeof entry === "string" ? entry : entry && typeof entry === "object" ? entry.owner : null;
    if (!domain) {
      errors.push("domains: empty domain key");
      continue;
    }
    if (!nonEmpty(owner)) {
      errors.push(`domains.${domain}: owner must be a non-empty string`);
      continue;
    }
    owners[domain] = owner.trim();
  }
  if (Object.keys(owners).length === 0 && errors.length === 0) {
    errors.push("domains: must declare at least one domain owner");
  }
  return { ok: errors.length === 0, owners, errors };
}

/** Load the domain owner registry from disk. */
export function loadDomainOwnerRegistry(filePath = DEFAULT_DOMAIN_OWNER_REGISTRY) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      owners: {},
      errors: [`registry unreadable: ${err?.message ?? err}`],
      file: filePath,
    };
  }
  return { ...normalizeDomainOwnerRegistry(doc), file: filePath };
}

/**
 * Resolve one ability's accountable owner.
 * manifest.owner (explicit override) > registry[manifest.domain] > null.
 */
export function resolveAbilityOwner(manifest, registry = {}) {
  const owners = registry?.owners && typeof registry.owners === "object" ? registry.owners : registry;
  const explicit = nonEmpty(manifest?.owner) ? manifest.owner.trim() : null;
  const domain = nonEmpty(manifest?.domain) ? manifest.domain.trim() : null;
  const domainOwner = domain && owners && nonEmpty(owners[domain]) ? String(owners[domain]).trim() : null;
  if (explicit) return { owner: explicit, source: "manifest", explicit: true, domainOwner };
  if (domainOwner) return { owner: domainOwner, source: "domain_registry", explicit: false, domainOwner };
  return { owner: null, source: null, explicit: false, domainOwner: null };
}

/** Domains present in `domains` with no registered accountable owner. */
export function unownedDomains(domains, registry = {}) {
  const owners = registry?.owners && typeof registry.owners === "object" ? registry.owners : registry;
  const unique = [...new Set((domains || []).map((d) => String(d ?? "").trim()).filter(Boolean))].sort();
  return unique.filter((domain) => !nonEmpty(owners?.[domain]));
}
