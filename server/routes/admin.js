// Admin dashboard for Agent Cluster Platform

import { getClusterDatabase } from "./clusters-db.js";
import { createHash } from "node:crypto";
import * as db from "../../db.js";
import { benchStoreView } from "../../lib/bench-store.js";
import { publicError } from "../../lib/error-redaction.js";
import { accountPackInstall } from "./extensions.js";

const clusterDb = getClusterDatabase();

export function createAdminRoutes(app) {
  // GET /api/admin/clusters - List all clusters (admin only)
  app.get("/api/admin/clusters", (req, res) => {
    try {
      const user = req.user;
      if (!user || !user.isAdmin) {
        return res.status(403).json({ error: "Admin access required" });
      }
      
      const clusters = [];
      for (const cluster of clusterDb.listAll()) {
        clusters.push({
          id: cluster.id,
          name: cluster.name,
          status: cluster.status,
          agentCount: cluster.agents.length,
          totalExecutions: cluster.totalExecutions,
          totalTokensUsed: cluster.totalTokensUsed,
          lastUsedAt: cluster.lastUsedAt,
          createdAt: cluster.createdAt,
          owner: cluster.ownerEmail || "unknown",
        });
      }
      
      res.json({ clusters, count: clusters.length });
    
    } catch (err) {
      console.error("[cluster] handler error:", err);
      if (!res.headersSent) res.status(500).json(publicError(err));
    }
  });
  
  // POST /api/admin/clusters/:id/terminate - Force terminate cluster
  app.post("/api/admin/clusters/:id/terminate", (req, res) => {
    try {
      const user = req.user;
      if (!user || !user.isAdmin) {
        return res.status(403).json({ error: "Admin access required" });
      }
      
      const clusterId = req.params.id;
      const cluster = clusterDb.get(clusterId);
      
      if (!cluster) {
        return res.status(404).json({ error: "Cluster not found" });
      }
      
      clusterDb.update(clusterId, { status: "terminated" });
      
      res.json({ 
        success: true, 
        message: `Cluster ${clusterId} terminated by admin` 
      });
    
    } catch (err) {
      console.error("[cluster] handler error:", err);
      if (!res.headersSent) res.status(500).json(publicError(err));
    }
  });
  
  // GET /api/admin/users - List users with cluster usage
  app.get("/api/admin/users", (req, res) => {
    try {
      const user = req.user;
      if (!user || !user.isAdmin) {
        return res.status(403).json({ error: "Admin access required" });
      }
      
      // In production, query user database
      res.json({
        users: [
          { email: "user1@example.com", clusterCount: 5, totalExecutions: 1234 },
          { email: "user2@example.com", clusterCount: 3, totalExecutions: 567 },
        ],
        totalUsers: 2,
      });
    
    } catch (err) {
      console.error("[cluster] handler error:", err);
      if (!res.headersSent) res.status(500).json(publicError(err));
    }
  });
  
  // POST /api/admin/bulk-terminate - Terminate multiple clusters
  app.post("/api/admin/bulk-terminate", (req, res) => {
    try {
      const user = req.user;
      if (!user || !user.isAdmin) {
        return res.status(403).json({ error: "Admin access required" });
      }
      
      const { clusterIds } = req.body;
      if (!Array.isArray(clusterIds)) {
        return res.status(400).json({ error: "clusterIds array required" });
      }
      
      let terminated = 0;
      for (const id of clusterIds) {
        if (clusterDb.get(id)) {
          clusterDb.update(id, { status: "terminated" });
          terminated++;
        }
      }
      
      res.json({ 
        success: true, 
        terminated,
        message: `${terminated} clusters terminated` 
      });
    
    } catch (err) {
      console.error("[cluster] handler error:", err);
      if (!res.headersSent) res.status(500).json(publicError(err));
    }
  });

  // ── bench stores (add-pack-bench-ability) ────────────────────────────────
  // Operator-owned bindings; the pack only ever names `platform` / `customer`.
  // The read face returns a 4-char token hint, never the token.
  app.get("/api/admin/bench-stores", (req, res) => {
    if (!req.user?.isAdmin) return res.status(403).json({ error: "Admin access required" });
    try {
      const stores = db.listBenchStores().map((row) => benchStoreView(row));
      res.json({ stores, count: stores.length });
    } catch (err) {
      if (!res.headersSent) res.status(500).json(publicError(err));
    }
  });

  app.post("/api/admin/bench-stores", (req, res) => {
    if (!req.user?.isAdmin) return res.status(403).json({ error: "Admin access required" });
    try {
      const { id, home, baseUrl, tokenEnvRef, adapterSystem, conformanceStatus } = req.body ?? {};
      if (!["platform", "customer"].includes(home)) {
        return res.status(400).json({ error: "home must be 'platform' or 'customer'" });
      }
      if (typeof baseUrl !== "string" || !/^https?:\/\//.test(baseUrl)) {
        return res.status(400).json({ error: "baseUrl must be an http(s) URL" });
      }
      if (typeof tokenEnvRef !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(tokenEnvRef)) {
        return res.status(400).json({ error: "tokenEnvRef must be an ENV_VAR name" });
      }
      const store = db.upsertBenchStore({
        id: id || `${home}-store`,
        home,
        baseUrl: baseUrl.replace(/\/+$/, ""),
        tokenEnvRef,
        adapterSystem: adapterSystem ?? null,
        conformanceStatus: conformanceStatus ?? null,
        createdBy: req.user.email ?? null,
      });
      res.json(benchStoreView(store));
    } catch (err) {
      if (!res.headersSent) res.status(400).json({ error: err.message || "invalid store" });
    }
  });

  app.delete("/api/admin/bench-stores/:id", (req, res) => {
    if (!req.user?.isAdmin) return res.status(403).json({ error: "Admin access required" });
    const removed = db.deleteBenchStore(req.params.id);
    res.status(removed ? 200 : 404).json({ removed });
  });

  // ── Surrogate pack install (account-scoped-pack-install 2.1) ──────────────
  //
  // An operator installing a pack FOR an account: the write lands in that
  // account's owner layer through the same rule the self-serve face uses
  // (accountPackInstall), and the surrogate act is audited — an install the
  // user did not perform themselves must be attributable to who did. The
  // audit row is the action ledger's shape: args digest only, never args.
  app.post("/api/admin/pack-installs", (req, res) => {
    if (!req.user?.isAdmin) return res.status(403).json({ error: "Admin access required" });
    try {
      const { ownerEmail, packId, version, manifest, force } = req.body ?? {};
      const owner = db.normalizeIdentityEmail(ownerEmail);
      if (!owner) return res.status(400).json({ error: "ownerEmail is required" });
      if (!packId || !manifest || version === undefined || version === null) {
        return res.status(400).json({ error: "packId, version and manifest are required" });
      }
      const { installed, report } = accountPackInstall({ db, packId, ownerId: owner, version, manifest, force: force === true });
      const now = db.nowIso();
      try {
        db.getDb()
          .prepare(
            `INSERT INTO action_audit (line, action_id, args_digest, risk, target, impact_text, executor_info, result_summary, created_at)
             VALUES ('platform', 'pack.install.surrogate', ?, 'write', ?, ?, ?, ?, ?)`,
          )
          .run(
            createHash("sha256").update(JSON.stringify({ owner, packId, version: installed.version })).digest("hex"),
            owner,
            `surrogate pack install: ${packId} v${installed.version} for ${owner}`,
            JSON.stringify({ operator: req.user.email ?? null }),
            `installed ${packId} v${installed.version} for ${owner}`,
            now,
          );
      } catch (err) {
        // The audit write must not fake success: the install landed, so the
        // response says so and names the missing audit rather than rolling it back.
        return res.status(500).json({ error: `install landed but the audit write failed: ${err.message}`, installed });
      }
      res.json({ installed, report });
    } catch (err) {
      if (!res.headersSent) res.status(err?.status || 400).json({ error: err.message || "invalid pack install" });
    }
  });
}
