// Solution projection API (read-only domain details + install state + evidence placeholder).
//
// Reads domain data from the SPA build artifact at WEB_DIST/domains.json.
// Install state queries the facet's packs.db for active subscriptions.

import path from "node:path";
import { Router } from "express";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { readDomainsCatalogText } from "../lib/domains-catalog.js";

// Read per request: DOMAINS_CATALOG_FILE (runtime mount) overrides the bundled
// dist file, so catalog edits take effect without restarting FACET.
function loadDomains(fallbackFile) {
  const catalog = readDomainsCatalogText({ fallbackFile });
  return Array.isArray(catalog?.data?.domains) ? catalog.data.domains : [];
}

function findDomain(domains, id) {
  return domains.find((d) => d.id === id) ?? null;
}

/**
 * Mount `/api/solutions*` on an express app.
 *
 * @param {import("express").Express} app
 * @param {object} opts
 * @param {(req: any) => ({email: string, groups?: string[]} | null)} opts.resolveUser
 * @param {string} opts.dataRoot  FACET_DATA_ROOT (packs.db lives here)
 * @param {string} [opts.webDist] FACET_WEB_DIST (the built SPA dir holding domains.json)
 */
export function registerSolutionRoutes(app, { resolveUser, dataRoot, webDist }) {
  const router = Router();

  // Fallback is the bundled FACET SPA file; a DOMAINS_CATALOG_FILE runtime
  // mount (shared with platform) takes precedence and is re-read per request.
  const fallbackFile = path.join(webDist || path.join(dataRoot, "web", "dist"), "domains.json");
  const domains = loadDomains(fallbackFile);

  let packsDb = null;
  try {
    packsDb = openFacetDatabase({ file: path.join(dataRoot, "packs.db"), label: "packs" }).db;
  } catch {
    packsDb = null;
  }

  // ── GET /api/solutions/:id ──────────────────────────────────────────────────
  // Anonymous read: returns domain detail by id from domains.json.
  router.get("/:id", (req, res) => {
    const domain = findDomain(loadDomains(fallbackFile), req.params.id);
    if (!domain) {
      return res.status(404).json({ error: "domain not found" });
    }
    res.json(domain);
  });

  // ── GET /api/solutions/:id/install-state ───────────────────────────────────
  // Requires login. Returns subscription status for each packBinding.
  router.get("/:id/install-state", (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
    }

    const domain = findDomain(loadDomains(fallbackFile), req.params.id);
    if (!domain) {
      return res.status(404).json({ error: "domain not found" });
    }

    const bindings = domain.backing?.packBindings ?? [];
    if (!bindings.length) {
      return res.json({ domains: [] });
    }

    if (!packsDb) {
      // DB not available — return all unsubscribed
      return res.json({
        domains: bindings.map((b) => ({ packId: b.packId, subscribed: false })),
      });
    }

    const email = user.email;
    const stmt = packsDb.prepare(
      `SELECT pack_id FROM subscriptions WHERE email = ? AND unsubscribed_at IS NULL`
    );
    const rows = stmt.all(email);
    const subscribedPackIds = new Set(rows.map((r) => r.pack_id));

    res.json({
      domains: bindings.map((b) => ({
        packId: b.packId,
        subscribed: subscribedPackIds.has(b.packId),
      })),
    });
  });

  // ── GET /api/solutions/:id/evidence ────────────────────────────────────────
  // Placeholder until run-domain provides a stable run id.
  router.get("/:id/evidence", (_req, res) => {
    res.json({
      available: false,
      reason: "no stable run id provider yet",
    });
  });

  app.use("/api/solutions", router);
  return { domainsCount: domains.length };
}