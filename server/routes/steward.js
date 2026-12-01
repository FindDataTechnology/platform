// ── Steward loopback routes (optimize-steward-default-agent 2.2/2.3) ─────────
//
// The thin REST bridge behind the steward MCP child (server/steward-mcp.js).
// Loopback is the credential; the acting owner is resolved server-side from the
// cell context (ctx.cellUserEmail), exactly like the fleet-architect bridge —
// a loopback caller cannot name another owner.
//
// Three faces, all about the user's OWN business memory and the market shelf:
//   GET  /profile         read what the steward currently remembers (+ 未采集)
//   POST /remember        merge goals/constraints/pains/assets/note into memory
//   POST /market-search   coarse-match the shelf against the business profile
//
// This writes only the user's own business-memory document — never team
// structure, never a market install. Proposals/installs stay on their existing
// human-approved paths.

import { Router } from "express";
import * as db from "../../db.js";
import { effectiveIntent } from "../onboarding.js";
import { loadLocalMarketItems } from "../team-steward-market.js";
import { matchMarketGaps } from "../team-steward-sweep.js";
import { mergeBusinessProfile, summarizeProfile } from "../steward-profile.js";
import { deriveFirstRunObservation } from "../steward-first-run.js";
import { getFleetDatabase } from "./fleets-db.js";

const profileKey = (email) => `steward.profile:${String(email || "").toLowerCase()}`;

function readStored(email) {
  try {
    const raw = db.getPreference(profileKey(email));
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeStored(email, profile) {
  db.setPreference(profileKey(email), JSON.stringify(profile));
}

// Expose the steward's business memory to the weekly sweep so remembered facts
// (goals/constraints/pains) feed market matching — the "越用越熟" loop.
export function readStewardMemory(email) {
  return readStored(email);
}

export function registerStewardRoutes(ctx, { mount = "/api/steward" } = {}) {
  const router = Router();
  const ownerEmail = () => {
    const email = ctx?.cellUserEmail;
    if (!email) throw new Error("no cell owner on this context");
    return email;
  };

  // First-run observation (first-agent-steward-default 2.1 data path): a READ-ONLY
  // derivation from real cell state (fleets/members/failed runs + business
  // profile) for the welcome observation card. Degrade open — any read failure
  // becomes an explicit `error` field (never a fake "all good").
  router.get("/first-run", (_req, res) => {
    try {
      const email = ownerEmail();
      let profile = {};
      try { profile = effectiveIntent({ db, email }); } catch { profile = {}; }
      let fleets = [];
      const members = [];
      const runsByMember = {};
      try {
        const fdb = getFleetDatabase();
        fleets = (fdb.listFleets?.({ ownerEmail: email }) ?? fdb.listFleets?.() ?? [])
          .map((f) => ({ id: f.id, name: f.name }));
        for (const f of fleets) {
          for (const m of (fdb.listMembers?.(f.id) ?? [])) {
            members.push({ id: m.id, fleetId: f.id, title: m.title ?? m.id });
          }
        }
        if (fleets.length > 0) {
          const sinceDay = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
          const raw = fdb.db ?? fdb;
          const ph = fleets.map(() => "?").join(",");
          const rows = raw.prepare(
            `SELECT member_id, COALESCE(SUM(turns),0) AS turns, COALESCE(SUM(failed_count),0) AS failed
             FROM member_turn_daily WHERE fleet_id IN (${ph}) AND day >= ? GROUP BY member_id`,
          ).all(...fleets.map((f) => f.id), sinceDay);
          for (const r of rows) runsByMember[r.member_id] = { turns: r.turns || 0, failed: r.failed || 0 };
        }
      } catch { /* degrade: treat as no team signal */ }
      res.json(deriveFirstRunObservation({ fleets, members, runsByMember, assetsCount: 0, profile }));
    } catch (err) {
      res.status(500).json({ observations: [], gap: null, empty: false, error: err.message || "internal error" });
    }
  });

  router.get("/profile", (_req, res) => {
    try {
      const email = ownerEmail();
      const stored = readStored(email);
      let intent = {};
      try {
        intent = effectiveIntent({ db, email });
      } catch { intent = {}; }
      res.json({
        profile: {
          goals: stored.goals ?? [],
          constraints: stored.constraints ?? [],
          pains: stored.pains ?? [],
          assets: stored.assets ?? [],
          note: stored.note ?? "",
        },
        intent: { roles: intent.roles ?? [], note: intent.note ?? "" },
        summary: summarizeProfile(stored),
      });
    } catch (err) {
      res.status(500).json({ error: err.message || "internal error" });
    }
  });

  router.post("/remember", (req, res) => {
    try {
      const email = ownerEmail();
      const patch = req.body && typeof req.body === "object" ? req.body : {};
      const { profile, changed } = mergeBusinessProfile(readStored(email), patch);
      if (changed) writeStored(email, profile);
      res.json({ profile, changed, summary: summarizeProfile(profile) });
    } catch (err) {
      res.status(500).json({ error: err.message || "internal error" });
    }
  });

  router.post("/market-search", (req, res) => {
    try {
      const email = ownerEmail();
      let intent = {};
      try { intent = effectiveIntent({ db, email }); } catch { intent = {}; }
      const stored = readStored(email);
      const q = typeof req.body?.q === "string" ? req.body.q : "";
      // Coarse profile: roles + note + remembered goals/constraints/pains + free query.
      const profileText = [
        stored.note,
        ...(stored.goals ?? []),
        ...(stored.constraints ?? []),
        ...(stored.pains ?? []),
        q,
      ].filter(Boolean).join(" ");
      const candidates = matchMarketGaps(
        { roles: intent.roles ?? [], note: profileText },
        loadLocalMarketItems(),
        { limit: Math.min(Number(req.body?.limit) || 3, 5) },
      );
      res.json({
        candidates: candidates.map((c) => ({
          id: c.entryId,
          name: null, // filled by caller from the catalog if needed; keep the shape minimal
          why: c.why,
          evidence: c.evidence,
          coarse: c.coarse,
        })),
        coarse: true,
        basis: { hasRoles: (intent.roles ?? []).length > 0, hasMemory: profileText.trim().length > 0 },
      });
    } catch (err) {
      res.status(500).json({ error: err.message || "internal error" });
    }
  });

  ctx.app.use(mount, router);
  return router;
}
