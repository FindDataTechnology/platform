// ── Tide progress read face (user 2026-12-10: "tide 的看板看不到进度") ─────
//
// The local board's fleet routes read DATA_ROOT/fleets.db, but every tide wave
// and task lands in the TIDE ledger (~/.facet/tide.db) — two different files,
// so the board showed nothing. This module serves a STRICTLY read-only
// projection of the tide ledger so `facet dashboard` can show wave progress.
//
// Local mode only (mounted next to registerBoardRoutes): the tide ledger is
// this machine's operator data, never a hosted surface.

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);

const WAVE_LIMIT = 50;

export function tideDbPath({ env = process.env } = {}) {
  return env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");
}

/** Project the ledger rows into the overview the panel renders. Pure. */
export function buildTideOverview({ waves = [], tasks = [], now = Date.now(), dbFile = null, empty = null } = {}) {
  const byWave = new Map();
  for (const t of tasks) {
    if (!byWave.has(t.wave_id)) byWave.set(t.wave_id, []);
    byWave.get(t.wave_id).push(t);
  }
  const rows = waves.map((w) => {
    const ts = byWave.get(w.wave_id) ?? [];
    const counts = {};
    for (const t of ts) counts[t.status] = (counts[t.status] ?? 0) + 1;
    return {
      waveId: w.wave_id,
      fleetId: w.fleet_id ?? null,
      status: w.status,
      startedAt: w.started_at ?? null,
      closedAt: w.closed_at ?? null,
      ageMs: w.started_at ? now - w.started_at : null,
      tasks: ts.map((t) => ({
        taskId: t.task_id,
        changeId: t.change_id ?? null,
        status: t.status,
        gateVerdict: gateVerdictOf(t.evidence_ref),
        updatedAt: t.updated_at ?? null,
      })),
      counts,
    };
  });
  return { ok: true, db: dbFile, sampledAt: now, waves: rows, empty };
}

function gateVerdictOf(evidenceRef) {
  if (!evidenceRef) return null;
  try {
    const e = JSON.parse(evidenceRef);
    return e?.gateVerdict ?? e?.verdict ?? null;
  } catch {
    return null;
  }
}

export function registerTideOverviewRoutes(app, { resolveUser, dbFile = null } = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerTideOverviewRoutes requires resolveUser(req)");
  const file = dbFile || tideDbPath();

  app.get("/api/tide/overview", (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    if (!existsSync(file)) {
      // "No ledger yet" is a legitimate state, distinct from unreadable.
      res.json(buildTideOverview({ dbFile: file, empty: { reason: "tide_db_missing", path: file } }));
      return;
    }
    let db = null;
    try {
      // Lazy require: the board tree may serve without better-sqlite3 linked.
      // createRequire returns the constructor itself (no .default wrapper).
      const Database = require("better-sqlite3");
      db = new Database(file, { readonly: true, fileMustExist: true });
      const waves = db.prepare("SELECT wave_id, fleet_id, status, capacity, started_at, closed_at FROM wave_ledger ORDER BY started_at DESC LIMIT ?").all(WAVE_LIMIT);
      const tasks = db.prepare("SELECT task_id, wave_id, change_id, status, evidence_ref, updated_at FROM task_ledger").all();
      res.json(buildTideOverview({ waves, tasks, dbFile: file }));
    } catch (err) {
      // Loud while this face is new: a silent empty panel reads as "no waves".
      console.error("[tide-overview] read failed:", err?.message ?? err);
      res.json(buildTideOverview({ dbFile: file, empty: { reason: "tide_db_unreadable", detail: String(err?.message ?? err).slice(0, 200) } }));
    } finally {
      try { db?.close(); } catch { /* read-only */ }
    }
  });
}
