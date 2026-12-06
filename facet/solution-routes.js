// Solution projection API (read-only domain details + install state + evidence placeholder).
//
// Reads domain data from the SPA build artifact at WEB_DIST/domains.json.
// Install state queries the facet's packs.db for active subscriptions.

import path from "node:path";
import fs from "node:fs";
import { Router } from "express";
import Database from "better-sqlite3";

function loadDomains(dataRoot) {
  const file = path.join(dataRoot, "web", "dist", "domains.json");
  if (!fs.existsSync(file)) return [];
  try {
    const raw = fs.readFileSync(file, "utf8");
    const data = JSON.parse(raw);
    return Array.isArray(data?.domains) ? data.domains : [];
  } catch {
    return [];
  }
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
 * @param {string} opts.dataRoot  FACET_DATA_ROOT (packs.db lives here, web/dist/ here)
 */
export function registerSolutionRoutes(app, { resolveUser, dataRoot }) {
  const router = Router();

  // Load domains once at startup (static build artifact, no hot reload needed)
  const domains = loadDomains(dataRoot);

  const packsDbPath = path.join(dataRoot, "packs.db");
  let packsDb = null;
  if (fs.existsSync(packsDbPath)) {
    packsDb = new Database(packsDbPath);
    packsDb.pragma("journal_mode = WAL");
  }

  // ── GET /api/solutions/:id ──────────────────────────────────────────────────
  // Anonymous read: returns domain detail by id from domains.json.
  router.get("/:id", (req, res) => {
    const domain = findDomain(domains, req.params.id);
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

    const domain = findDomain(domains, req.params.id);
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