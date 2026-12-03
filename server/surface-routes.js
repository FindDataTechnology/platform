// ── Surface candidate REST face (flexible-surface-composition 3.2) ──────────
//
// Auth semantics mirror skill-evolution-routes.js: auth-on reads the
// forward-auth/logto user, auth-off the machine owner. Propose is reachable by
// the in-cell MCP child (an @internal stamp); accept/lock/fork are OWNER-ONLY
// gestures — an @internal caller gets 403. The MCP tool face exposes only
// /propose and cannot reach any decision path (route-level narrowness).

import { Router } from "express";
import * as dbModule from "../db.js";
import { surfaceCandidateStore } from "./surface-candidates.js";
import { resolveEffectiveSurface } from "../lib/surface-spec.js";

export function createSurfaceRoutes(app, ctx = null) {
  const store = surfaceCandidateStore();
  const resolveUser = (req) =>
    req.user ?? (ctx?.authEnabled ? null : { email: ctx?.cellUserEmail || "owner@local", groups: [] });
  const requireUser = (req, res) => {
    const user = resolveUser(req);
    if (!user) { res.status(401).json({ error: "Authentication required" }); return null; }
    return user;
  };
  // The cell's MCP child proposes under an internal stamp. That stamp is
  // explicitly NOT an owner — the double key (AI evidence, human signature)
  // is structural, not prompted.
  const requireOwner = (req, res) => {
    const user = requireUser(req, res);
    if (!user) return null;
    if (String(user.email ?? "").endsWith("@internal")) {
      res.status(403).json({ error: "accept/lock/fork are owner-only gestures", code: "OWNER_ONLY" });
      return null;
    }
    return user;
  };

  const router = Router();

  router.get("/candidates", (req, res) => {
    if (!requireUser(req, res)) return;
    res.json({ candidates: store.listCandidates({ packId: req.query.packId ?? null, status: req.query.status ?? null }) });
  });

  router.get("/candidates/:id", (req, res) => {
    if (!requireUser(req, res)) return;
    const cand = store.getCandidate(req.params.id);
    if (!cand) return res.status(404).json({ error: "Candidate not found" });
    res.json({ candidate: cand });
  });

  // The MCP child's ONLY write.
  router.post("/propose", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const { packId, surfaceSpec, evidence } = req.body ?? {};
    const out = store.propose({ packId, surfaceSpec, evidence, proposedBy: user.email });
    if (out.error) return res.status(400).json({ error: out.error, code: out.code, fields: out.fields });
    res.status(201).json({ candidate: out.candidate });
  });

  // Owner gestures. No other route on this router accepts/locks/forks.
  router.post("/candidates/:id/accept", (req, res) => {
    const user = requireOwner(req, res);
    if (!user) return;
    const out = store.accept(req.params.id, { by: user.email });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json({ ok: true, accepted: out.accepted });
  });

  router.post("/candidates/:id/lock", (req, res) => {
    const user = requireOwner(req, res);
    if (!user) return;
    const out = store.lock(req.params.id, { by: user.email });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json({ ok: true, locked: out.locked });
  });

  router.post("/candidates/:id/fork", (req, res) => {
    const user = requireOwner(req, res);
    if (!user) return;
    const out = store.fork(req.params.id, { by: user.email });
    if (out.error) return res.status(409).json({ error: out.error });
    res.json({ ok: true, forked: out.forked, from: out.from });
  });

  // Read face: default console surface or the accepted/locked override, with
  // an explicit state marker. No override ⇒ deriveDashboard output unchanged.
  router.get("/active", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const packId = String(req.query.packId ?? "").trim();
    const surfaceId = String(req.query.surfaceId ?? "").trim();
    if (!packId || !surfaceId) return res.status(400).json({ error: "packId and surfaceId are required" });
    const installed = dbModule.getInstalledPack(packId);
    const manifest = installed?.manifest ?? null;
    if (!manifest) return res.status(404).json({ error: "pack not installed" });
    const override = store.activeOverride(packId, surfaceId);
    res.json(resolveEffectiveSurface(manifest, override?.surfaceSpec ?? null));
  });

  app.use("/api/surface-candidates", router);
}
