// Runtime domain catalog loader — a mounted `domains.json` (+ optional
// `ability-catalog.json` companion) serves both the platform and FACET SPAs
// without rebuilding their images.
//
// Resolution order:
//   1. DOMAINS_CATALOG_FILE (a runtime-mounted file, e.g. Kubernetes ConfigMap
//      volume at /etc/domains-catalog/domains.json; updated in place, no image
//      rebuild and no restart needed because we read on every request)
//   2. the bundled <web-dist>/domains.json fallback (local dev / offline)
//
// The canonical ability catalog is large enough that keeping it in the same
// ConfigMap would cross ArgoCD's 256KiB last-applied annotation ceiling. The
// runtime mount therefore splits it into a companion file
// (ABILITY_CATALOG_FILE, default: `ability-catalog.json` next to the mounted
// domains.json) and this loader merges it back into one payload before
// parsing/serving. Both shapes remain accepted: a legacy single file that
// already carries `abilityCatalog` + `domainBindings` needs no companion.
//
// Both files are parsed and validated as a domains payload; an unreadable or
// malformed candidate is skipped so a broken mount cannot dark the page when a
// valid bundled fallback exists.

import fs from "node:fs";
import path from "node:path";

export const DOMAINS_CATALOG_ENV = "DOMAINS_CATALOG_FILE";
export const ABILITY_CATALOG_ENV = "ABILITY_CATALOG_FILE";

export function resolveDomainsCatalogCandidates({ env = process.env, fallbackFile } = {}) {
  const configured = String(env?.[DOMAINS_CATALOG_ENV] ?? "").trim();
  const out = [];
  if (configured) out.push(configured);
  if (fallbackFile) out.push(fallbackFile);
  return [...new Set(out)];
}

/**
 * Companion ability-catalog candidates for a chosen base catalog file.
 * Explicit `ABILITY_CATALOG_FILE` wins; otherwise the file `ability-catalog.json`
 * next to the base file is tried (so a directory mount works out of the box).
 */
export function resolveAbilityCatalogCandidates({ env = process.env, baseFile } = {}) {
  const out = [];
  const configured = String(env?.[ABILITY_CATALOG_ENV] ?? "").trim();
  if (configured) out.push(configured);
  if (baseFile) out.push(path.join(path.dirname(baseFile), "ability-catalog.json"));
  return [...new Set(out)];
}

function hasCanonicalAbilityFields(data) {
  return Array.isArray(data?.abilityCatalog) && Array.isArray(data?.domainBindings);
}

function readCompanionAbilityCatalog({ env, baseFile }) {
  for (const file of resolveAbilityCatalogCandidates({ env, baseFile })) {
    try {
      const raw = fs.readFileSync(file, "utf8");
      const data = JSON.parse(raw);
      if (hasCanonicalAbilityFields(data)) {
        return { file, data };
      }
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

// Read-through memo keyed by file path and validated by (size, mtime).
// Every request used to re-read and re-parse the ~630KB dist catalog (plus the
// companion ability catalog) — on a cold or loaded machine that alone cost
// hundreds of ms per request and dozens of requests saturated the event loop.
// The stamp keeps "edit the mounted file, no restart needed" intact: any write
// changes mtime, the stamp stops matching, and the next call re-reads.
const CATALOG_MEMO = new Map();
const CATALOG_MEMO_LIMIT = 8;

function fileStamp(file) {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    return null;
  }
}

function readCachedEntry(file) {
  const hit = CATALOG_MEMO.get(file);
  if (!hit) return null;
  if (fileStamp(file) !== hit.stamp) {
    CATALOG_MEMO.delete(file);
    return null;
  }
  if (hit.companionFile && fileStamp(hit.companionFile) !== hit.companionStamp) {
    CATALOG_MEMO.delete(file);
    return null;
  }
  return hit.value;
}

function writeCachedEntry(file, value) {
  CATALOG_MEMO.set(file, {
    stamp: fileStamp(file),
    companionFile: value?.companionFile ?? null,
    companionStamp: value?.companionFile ? fileStamp(value.companionFile) : null,
    value,
  });
  if (CATALOG_MEMO.size > CATALOG_MEMO_LIMIT) {
    const oldest = CATALOG_MEMO.keys().next().value;
    if (oldest !== undefined) CATALOG_MEMO.delete(oldest);
  }
  return value;
}

/** Test hook: drop the memoized catalog reads. */
export function resetDomainsCatalogMemo() {
  CATALOG_MEMO.clear();
}

export function readDomainsCatalogText({ env = process.env, fallbackFile } = {}) {
  for (const file of resolveDomainsCatalogCandidates({ env, fallbackFile })) {
    const cached = readCachedEntry(file);
    if (cached) return cached;
    try {
      const raw = fs.readFileSync(file, "utf8");
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object" || !Array.isArray(data.domains)) continue;
      if (hasCanonicalAbilityFields(data)) {
        return writeCachedEntry(file, { raw, data, file, companionFile: null });
      }
      const companion = readCompanionAbilityCatalog({ env, baseFile: file });
      if (companion) {
        const merged = {
          ...data,
          abilityCatalog: companion.data.abilityCatalog,
          domainBindings: companion.data.domainBindings,
          ...(Array.isArray(companion.data.capabilities) ? { capabilities: companion.data.capabilities } : {}),
          ...(companion.data.schema ? { abilityCatalogSchema: companion.data.schema } : {}),
          ...(companion.data.generatedAt ? { abilityCatalogGeneratedAt: companion.data.generatedAt } : {}),
        };
        return writeCachedEntry(file, {
          raw: JSON.stringify(merged),
          data: merged,
          file,
          companionFile: companion.file,
        });
      }
      return writeCachedEntry(file, { raw, data, file, companionFile: null });
    } catch {
      // Try the next candidate; the caller decides whether anything was found.
    }
  }
  return null;
}

// Express handler shared by platform (/domains.json) and FACET (/domains.json).
export function sendDomainsCatalog(res, opts = {}) {
  const catalog = readDomainsCatalogText(opts);
  if (!catalog) {
    res.status(404).json({ error: "domains catalog unavailable" });
    return false;
  }
  res.setHeader("Cache-Control", "no-cache");
  res.type("application/json").send(catalog.raw);
  return true;
}
