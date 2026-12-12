// ── Surface candidate store (flexible-surface-composition 3.1) ──────────────
//
// The candidate/override layer for surfaces. AI writes CANDIDATES only; accept,
// lock and fork are owner-only gestures exposed by server/surface-routes.js.
// Candidates NEVER touch the installed manifest — the default surface remains
// `manifest.console` via deriveDashboard, and an accepted override is resolved
// at read time by resolveEffectiveSurface().

import * as dbModule from "../db.js";
import { assertSurfaceSpec } from "../lib/surface-spec.js";
import { redactDetail } from "../lib/error-redaction.js";

const D = () => dbModule.getDb();
const ROW = "id, pack_id, surface_id, surface_spec, evidence, status, proposed_by, created_at, decided_at, decided_by, lineage";
const EVIDENCE_FIELDS = ["source", "fixed", "boundary"];

function deserialize(r) {
  if (!r) return null;
  return {
    ...r,
    surfaceSpec: JSON.parse(r.surface_spec),
    evidence: JSON.parse(r.evidence),
    lineage: r.lineage ? JSON.parse(r.lineage) : null,
    proposedBy: r.proposed_by ?? null,
    packId: r.pack_id,
    surfaceId: r.surface_id,
  };
}

/** Structured evidence check — a candidate without the triple is refused. */
export function checkEvidence(evidence) {
  const missing = EVIDENCE_FIELDS.filter((k) => typeof evidence?.[k] !== "string" || !evidence[k].trim());
  return missing.length
    ? { ok: false, code: "EVIDENCE_REQUIRED", fields: missing, error: `evidence is missing: ${missing.join(", ")}` }
    : { ok: true };
}

export function surfaceCandidateStore() {
  return {
    propose({ packId, surfaceSpec, evidence, proposedBy = "agent" }) {
      if (typeof packId !== "string" || !packId.trim()) return { error: "packId is required" };
      let spec;
      try {
        spec = assertSurfaceSpec(surfaceSpec);
      } catch (err) {
        return { error: redactDetail(err.message), code: "INVALID_SURFACE", fields: err.errors?.map((e) => e.entry) ?? [] };
      }
      const checked = checkEvidence(evidence);
      if (!checked.ok) return { ...checked };
      const id = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      D().prepare(
        `INSERT INTO surface_candidates
           (id, pack_id, surface_id, surface_spec, evidence, status, proposed_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'candidate', ?, ?)`,
      ).run(id, packId, spec.id, JSON.stringify(spec), JSON.stringify(evidence), proposedBy, dbModule.nowIso());
      return { candidate: this.getCandidate(id) };
    },

    getCandidate(id) {
      return deserialize(D().prepare(`SELECT ${ROW} FROM surface_candidates WHERE id = ?`).get(String(id)));
    },

    listCandidates({ packId = null, status = null } = {}) {
      const clauses = [];
      const args = [];
      if (packId) { clauses.push("pack_id = ?"); args.push(packId); }
      if (status) { clauses.push("status = ?"); args.push(status); }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      return D().prepare(`SELECT ${ROW} FROM surface_candidates ${where} ORDER BY created_at DESC`).all(...args).map(deserialize);
    },

    /** The active override for a surface, if an owner accepted or locked one. */
    activeOverride(packId, surfaceId) {
      const row = D().prepare(
        `SELECT ${ROW} FROM surface_candidates
          WHERE pack_id = ? AND surface_id = ? AND status IN ('accepted','locked')
          ORDER BY decided_at DESC, created_at DESC LIMIT 1`,
      ).get(packId, surfaceId);
      return deserialize(row);
    },

    /** Default console surface id — the manifest.console view of a pack. */
    activeConsoleSection(packId) {
      const c = this.activeOverride(packId, "console");
      if (!c) return null;
      return { blocks: c.surfaceSpec.layout, state: "overridden", surfaceId: c.surface_id };
    },

    // ── owner-only gestures (the routes gate identity; the store checks state) ─
    accept(id, { by } = {}) {
      const cand = this.getCandidate(id);
      if (!cand) return { error: "Candidate not found" };
      if (cand.status !== "candidate") return { error: `candidate is '${cand.status}'` };
      const now = dbModule.nowIso();
      const tx = D().transaction(() => {
        D().prepare(
          `UPDATE surface_candidates SET status = 'superseded'
            WHERE pack_id = ? AND surface_id = ? AND status IN ('accepted','locked')`,
        ).run(cand.pack_id, cand.surface_id);
        D().prepare(
          `UPDATE surface_candidates SET status = 'accepted', decided_at = ?, decided_by = ? WHERE id = ?`,
        ).run(now, by ?? "owner", cand.id);
      });
      tx();
      return { accepted: this.getCandidate(id) };
    },

    lock(id, { by } = {}) {
      const cand = this.getCandidate(id);
      if (!cand) return { error: "Candidate not found" };
      if (!["candidate", "accepted"].includes(cand.status)) return { error: `candidate is '${cand.status}'` };
      D().prepare(
        `UPDATE surface_candidates SET status = 'locked', decided_at = ?, decided_by = ? WHERE id = ?`,
      ).run(dbModule.nowIso(), by ?? "owner", cand.id);
      return { locked: this.getCandidate(id) };
    },

    fork(id, { by } = {}) {
      const cand = this.getCandidate(id);
      if (!cand) return { error: "Candidate not found" };
      const spec = { ...cand.surfaceSpec, id: cand.surfaceSpec.id, version: cand.surfaceSpec.version + 1 };
      const out = this.propose({
        packId: cand.pack_id,
        surfaceSpec: spec,
        evidence: cand.evidence,
        proposedBy: by ?? "owner",
      });
      if (out.error) return out;
      D().prepare(`UPDATE surface_candidates SET status = 'forked', lineage = ? WHERE id = ?`).run(
        JSON.stringify({ forkedBy: by ?? "owner", forkId: out.candidate.id, at: dbModule.nowIso() }), cand.id,
      );
      return { forked: out.candidate, from: cand.id };
    },
  };
}
