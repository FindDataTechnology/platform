// Runtime domain catalog loader — one mounted `domains.json` serves both the
// platform and FACET SPAs without rebuilding their images.
//
// Resolution order:
//   1. DOMAINS_CATALOG_FILE (a runtime-mounted file, e.g. Kubernetes ConfigMap
//      volume at /etc/domains-catalog/domains.json; updated in place, no image
//      rebuild and no restart needed because we read on every request)
//   2. the bundled <web-dist>/domains.json fallback (local dev / offline)
//
// Both files are parsed and validated as a domains payload; an unreadable or
// malformed candidate is skipped so a broken mount cannot dark the page when a
// valid bundled fallback exists.

import fs from "node:fs";

export const DOMAINS_CATALOG_ENV = "DOMAINS_CATALOG_FILE";

export function resolveDomainsCatalogCandidates({ env = process.env, fallbackFile } = {}) {
  const configured = String(env?.[DOMAINS_CATALOG_ENV] ?? "").trim();
  const out = [];
  if (configured) out.push(configured);
  if (fallbackFile) out.push(fallbackFile);
  return [...new Set(out)];
}

export function readDomainsCatalogText({ env = process.env, fallbackFile } = {}) {
  for (const file of resolveDomainsCatalogCandidates({ env, fallbackFile })) {
    try {
      const raw = fs.readFileSync(file, "utf8");
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object" || !Array.isArray(data.domains)) continue;
      return { raw, data, file };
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