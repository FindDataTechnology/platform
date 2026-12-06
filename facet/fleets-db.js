// Facet-owned fleet organization store (facet-owns-its-fleets D1).
//
// Same pattern as facet/studio.js → studio-docs.db: the facet keeps its own
// SQLite file with the ORGANIZATION subset of the platform's fleet schema. The
// platform's fleets-db.js is 3191 lines (delegation, precedents, domain maps,
// run ledgers) — none of that is copied. What lives here is what the read face
// and the management actions actually use:
//
//   fleets        the team itself (+ origin: who is authoritative)
//   fleet_members the posts (title/parent/cadence/KPI slots/harness declaration)
//   fleet_edges   declared orchestration edges
//   decision_items owner approval queue (answer recording only — no dispatch)
//
// `origin` is the writability gate (D2): 'platform' rows are a read-only mirror
// of a team that lives elsewhere; the route layer answers 409 for their writes.
// `harness` is a DECLARATION string (D4) — the facet never imports, starts or
// validates an executor; any harness name is accepted verbatim.
//
// WAL, snake_case columns, camelCase API — identical to the other sqlite stores.

import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export const FLEET_STATES = ["active", "paused", "archived"];
export const FLEET_ORIGINS = ["facet"];

// Pure drift comparison (facet-fleet-source-tracking D1): does the source pack
// have a newer version than the one the fleet was landed from? Returns null
// when there is nothing to say — either side unknown (old rows, unreadable
// latest), equal, or the fleet is not behind. Pure so it is unit-tested
// without a db. `latest <= fleetPackVersion` (fleet ahead / equal) is NOT
// stale — a fleet can only lag its source, never lead it via a normal cast.
export function staleSourceOf({ fleetPackVersion, latestPackVersion } = {}) {
  if (!Number.isFinite(fleetPackVersion) || !Number.isFinite(latestPackVersion)) return null;
  if (latestPackVersion > fleetPackVersion) return { fleetPackVersion, latestPackVersion };
  return null;
}

// Pure cycle check (facet-fleet-integrity D2): would setting `memberId`'s parent
// to `proposedParentId` create a parent cycle? Walks up from the proposed parent
// through the current members' parentId chain; if it reaches `memberId` (or a
// visited node), it's a cycle. No db, no IO — unit-tested directly.
export function parentChainHasCycle({ members = [], memberId, proposedParentId } = {}) {
  if (!proposedParentId) return false;
  if (proposedParentId === memberId) return true; // self-parent
  const byId = new Map(members.map((m) => [m.id, m]));
  const seen = new Set();
  let cursor = proposedParentId;
  while (cursor && !seen.has(cursor)) {
    if (cursor === memberId) return true;
    seen.add(cursor);
    const node = byId.get(cursor);
    cursor = node ? node.parentId ?? null : null;
  }
  return false;
}
//   - ref in both  -> KEEP the owner's edits (cadence/kpiSlots/harness/title),
//                     adopt the new sortKey/ref; not flagged removed.
//   - ref only new -> added.
//   - ref only old -> kept with sourceRemoved:true (never silently deleted).
// Old rows with no ref (pre-ref fleets) are treated as "anchorless, keep as-is"
// — conservative: never dropped, never matched (can't safely align them).
// Edges align by (kind, fromRef, toRef): kept when both endpoints still exist
// (a sourceRemoved post still exists), else dropped; new ones added.
// Members/edges are plain objects; returns fresh arrays + a diff for the
// dry-run preview. No db, no IO.
export function mergeStructure({ oldMembers = [], oldEdges = [], newMembers = [], newEdges = [] } = {}) {  const oldByRef = new Map();
  const anchorless = [];
  const ownerPosts = []; // origin==='owner': local instance posts, never merged against source
  for (const m of oldMembers) {
    if (m?.origin === "owner") ownerPosts.push(m);
    else if (m?.ref) oldByRef.set(m.ref, m);
    else anchorless.push(m);
  }
  const kept = [];
  const keptEdits = [];
  const added = [];
  const liveRefs = new Set(); // refs present in the merged result (incl. sourceRemoved)

  for (const [i, nm] of newMembers.entries()) {
    const ref = nm?.ref;
    const old = ref ? oldByRef.get(ref) : null;
    if (old) {
      // Keep the owner's declared edits; take the new structure's ordering/ref.
      const merged = {
        id: old.id, // stable identity — updates the existing row, not a new one
        ref,
        title: old.title ?? nm.title, // owner may have renamed; keep theirs
        parentId: old.parentId ?? null,
        cadence: old.cadence ?? null,
        kpiSlots: old.kpiSlots ?? [],
        harness: old.harness ?? null,
        sortKey: i,
        sourceRemoved: false,
      };
      const edited = (nm.cadence != null && JSON.stringify(old.cadence) !== JSON.stringify(nm.cadence)) ||
        (nm.kpiSlots != null && JSON.stringify(old.kpiSlots ?? []) !== JSON.stringify(nm.kpiSlots)) ||
        (nm.harness != null && old.harness !== nm.harness) ||
        (nm.title != null && old.title !== nm.title);
      if (edited) keptEdits.push(ref);
      kept.push(merged);
      liveRefs.add(ref);
    } else {
      added.push(ref ?? null);
      kept.push({
        id: null, // caller assigns a fresh id
        ref: ref ?? null,
        title: nm.title,
        parentId: null,
        cadence: nm.cadence ?? null,
        kpiSlots: nm.kpiSlots ?? [],
        harness: nm.harness ?? null,
        sortKey: i,
        sourceRemoved: false,
      });
      if (ref) liveRefs.add(ref);
    }
  }
  // Old posts not referenced by the new version: keep, flag sourceRemoved.
  const removed = [];
  for (const om of oldByRef.values()) {
    if (liveRefs.has(om.ref)) continue;
    removed.push(om.ref);
    kept.push({
      id: om.id,
      ref: om.ref,
      title: om.title,
      parentId: om.parentId ?? null,
      cadence: om.cadence ?? null,
      kpiSlots: om.kpiSlots ?? [],
      harness: om.harness ?? null,
      sortKey: kept.length,
      sourceRemoved: true,
    });
  }
  // Anchorless old rows: keep untouched (conservative).
  for (const am of anchorless) {
    kept.push({ ...am, sourceRemoved: false, sortKey: kept.length });
  }
  // Owner posts: always kept verbatim (origin='owner'), never merged against
  // source, never flagged removed. They are the owner's local staffing.
  for (const op of ownerPosts) {
    kept.push({ ...op, sourceRemoved: false, origin: "owner", sortKey: kept.length });
  }

  // Edges: key by (kind, fromRef, toRef); keep when both endpoints live.
  const edgeKey = (e) => `${e.kind}\u0000${e.from}\u0000${e.to}`;
  const oldEdgeByKey = new Map(oldEdges.map((e) => [edgeKey(e), e]));
  const edges = [];
  for (const [i, ne] of newEdges.entries()) {
    const old = oldEdgeByKey.get(edgeKey(ne));
    if (old) {
      edges.push({ id: old.id, kind: ne.kind, from: ne.from, to: ne.to, sortKey: i });
    } else if (liveRefs.has(ne.from) && liveRefs.has(ne.to)) {
      edges.push({ id: null, kind: ne.kind, from: ne.from, to: ne.to, sortKey: i });
    }
  }
  // Old edges not in the new version are dropped (they reference a structure
  // the new source no longer declares) — this is the one thing merge prunes,
  // and only edges, never posts.
  return {
    members: kept,
    edges,
    diff: { added, removed, keptEdits },
  };
}

export function createFleetDatabase({ file } = {}) {
  if (!file) throw new Error("createFleetDatabase needs { file }");
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new Database(file);
  db.pragma("journal_mode = WAL");

  db.exec(`CREATE TABLE IF NOT EXISTS fleets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_email TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'active',
    origin TEXT NOT NULL DEFAULT 'facet',
    console_slug TEXT,
    console_published_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_fleets_console_slug ON fleets(console_slug)`);
  // Source-pack anchor (facet-fleet-from-cast D3): a fleet landed from a
  // published team pack records that pack id, so from-pack is idempotent by
  // (owner, packId) instead of guessing by name. Existing rows keep null.
  // Added idempotently — CREATE TABLE IF NOT EXISTS won't add it to an old db.
  if (!db.prepare("PRAGMA table_info(fleets)").all().some((c) => c.name === "source_pack_id")) {
    db.exec("ALTER TABLE fleets ADD COLUMN source_pack_id TEXT");
  }
  // Source-pack VERSION (facet-fleet-source-tracking D3): the cast version the
  // fleet was landed from, so a re-cast (which appends a new version to the
  // SAME packId) is detectable instead of silently deduped. Nullable — old
  // rows have no version and are treated as "unknown", never as stale/latest.
  if (!db.prepare("PRAGMA table_info(fleets)").all().some((c) => c.name === "source_pack_version")) {
    db.exec("ALTER TABLE fleets ADD COLUMN source_pack_version INTEGER");
  }
  // Shared workspace (openspec: shared-agent-workspace 4.1): a fleet MAY declare
  // one workspace { root, members } its posts share. JSON text; absent => no
  // shared workspace (byte-identical to legacy fleets).
  if (!db.prepare("PRAGMA table_info(fleets)").all().some((c) => c.name === "workspace")) {
    db.exec("ALTER TABLE fleets ADD COLUMN workspace TEXT");
  }

  db.exec(`CREATE TABLE IF NOT EXISTS fleet_members (
    id TEXT PRIMARY KEY,
    fleet_id TEXT NOT NULL,
    title TEXT NOT NULL,
    parent_id TEXT,
    cadence TEXT,
    kpi_slots TEXT NOT NULL DEFAULT '[]',
    harness TEXT,
    sort_key INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_fleet_members_fleet ON fleet_members(fleet_id, sort_key)`);
  // Merge anchors (facet-fleet-iteration-depth D1/D4): `ref` is the template
  // member's stable ref — the key a re-cast merge aligns old↔new posts by
  // (facet never stored it before, only a generated id). `source_removed` marks
  // a post the NEW source version dropped: kept (with the owner's edits) and
  // shown as "removed from source", never silently deleted. Both nullable/0 on
  // old rows. Idempotent — CREATE TABLE won't add them to an existing db.
  for (const [col, ddl] of [["ref", "ALTER TABLE fleet_members ADD COLUMN ref TEXT"], ["source_removed", "ALTER TABLE fleet_members ADD COLUMN source_removed INTEGER DEFAULT 0"], ["origin", "ALTER TABLE fleet_members ADD COLUMN origin TEXT DEFAULT 'source'"], ["target_kind", "ALTER TABLE fleet_members ADD COLUMN target_kind TEXT"], ["target_id", "ALTER TABLE fleet_members ADD COLUMN target_id TEXT"]]) {
    if (!db.prepare("PRAGMA table_info(fleet_members)").all().some((c) => c.name === col)) db.exec(ddl);
  }

  db.exec(`CREATE TABLE IF NOT EXISTS fleet_edges (
    id TEXT PRIMARY KEY,
    fleet_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    from_ref TEXT,
    to_ref TEXT,
    sort_key INTEGER NOT NULL DEFAULT 0
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_fleet_edges_fleet ON fleet_edges(fleet_id, sort_key)`);

  db.exec(`CREATE TABLE IF NOT EXISTS decision_items (
    id TEXT PRIMARY KEY,
    fleet_id TEXT NOT NULL,
    member_id TEXT,
    question TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    severity TEXT NOT NULL DEFAULT 'normal',
    state TEXT NOT NULL DEFAULT 'open',
    resolution TEXT,
    submitted_at INTEGER NOT NULL,
    resolved_at INTEGER
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_facet_decision_items_fleet ON decision_items(fleet_id, state)`);

  const json = (v, fallback) => {
    if (v == null) return fallback;
    try {
      return JSON.parse(v);
    } catch {
      return fallback;
    }
  };

  const toFleet = (row) =>
    row && {
      id: row.id,
      name: row.name,
      ownerEmail: row.owner_email,
      state: row.state,
      // A legacy 'platform' row was read-only with no writer (the dimension is
      // retired); reading it as a facet fleet is the migration — never a
      // platform-only fleet again.
      origin: FLEET_ORIGINS.includes(row.origin) ? row.origin : "facet",
      consoleSlug: row.console_slug,
      consolePublishedAt: row.console_published_at,
      sourcePackId: row.source_pack_id ?? null,
      sourcePackVersion: row.source_pack_version ?? null,
      workspace: json(row.workspace, null),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

  const toMember = (row) =>
    row && {
      id: row.id,
      fleetId: row.fleet_id,
      title: row.title,
      parentId: row.parent_id,
      cadence: json(row.cadence, null),
      kpiSlots: json(row.kpi_slots, []),
      harness: row.harness,
      sortKey: row.sort_key,
      ref: row.ref ?? null,
      sourceRemoved: !!row.source_removed,
      // 'source' (from the pack template) vs 'owner' (added by the owner in
      // facet). Owner posts are local instance edits — merge never removes them.
      origin: row.origin ?? "source",
      // Declared target (facet-agui-run-and-review 5.1): lets an external A2A
      // member be identified in the console.
      targetKind: row.target_kind ?? null,
      targetId: row.target_id ?? null,
      updatedAt: row.updated_at ?? null,
    };

  const toEdge = (row) =>
    row && { id: row.id, fleetId: row.fleet_id, kind: row.kind, from: row.from_ref, to: row.to_ref };

  const toDecision = (row) =>
    row && {
      id: row.id,
      fleetId: row.fleet_id,
      memberId: row.member_id,
      question: row.question,
      options: json(row.options, []),
      severity: row.severity,
      state: row.state,
      resolution: json(row.resolution, null),
      submittedAt: row.submitted_at,
      resolvedAt: row.resolved_at,
    };

  // ── fleets ────────────────────────────────────────────────────────────────
  function createFleet(fleet) {
    const now = Date.now();
    const origin = FLEET_ORIGINS.includes(fleet.origin) ? fleet.origin : "facet";
    db.prepare(`
      INSERT INTO fleets (id, name, owner_email, state, origin, console_slug, source_pack_id, source_pack_version, workspace, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      fleet.id,
      String(fleet.name),
      String(fleet.ownerEmail ?? ""),
      FLEET_STATES.includes(fleet.state) ? fleet.state : "active",
      origin,
      fleet.consoleSlug ?? null,
      fleet.sourcePackId ?? null,
      Number.isFinite(fleet.sourcePackVersion) ? fleet.sourcePackVersion : null,
      fleet.workspace ? JSON.stringify(fleet.workspace) : null,
      now,
      now,
    );
    return getFleet(fleet.id);
  }

  function getFleet(id) {
    return toFleet(db.prepare("SELECT * FROM fleets WHERE id = ?").get(id));
  }

  function getFleetByConsoleSlug(slug) {
    if (!slug) return null;
    return toFleet(db.prepare("SELECT * FROM fleets WHERE console_slug = ?").get(slug));
  }

  // from-pack idempotency anchor (facet-fleet-from-cast D3): the same owner
  // re-landing the same pack returns the existing fleet, not a twin. Deleted
  // fleets leave no row, so deletion frees the pack to be re-landed.
  function getFleetBySourcePack({ ownerEmail, packId } = {}) {
    if (!ownerEmail || !packId) return null;
    return (
      toFleet(
        db.prepare("SELECT * FROM fleets WHERE owner_email = ? AND source_pack_id = ? ORDER BY created_at DESC LIMIT 1").get(
          ownerEmail,
          packId,
        ),
      ) ?? null
    );
  }

  // All fleets one owner landed from a pack (facet-fleet-iteration-depth D5:
  // the source document's reverse lookup — "which teams did I deploy from this
  // document"). Multiple rows are possible across re-lands/resets.
  function listFleetsBySourcePack({ ownerEmail, packId } = {}) {
    if (!ownerEmail || !packId) return [];
    return db
      .prepare("SELECT * FROM fleets WHERE owner_email = ? AND source_pack_id = ? ORDER BY created_at DESC")
      .all(ownerEmail, packId)
      .map(toFleet);
  }

  function listFleets({ ownerEmail = null } = {}) {
    const rows = ownerEmail
      ? db.prepare("SELECT * FROM fleets WHERE owner_email = ? ORDER BY created_at DESC").all(ownerEmail)
      : db.prepare("SELECT * FROM fleets ORDER BY created_at DESC").all();
    return rows.map(toFleet);
  }

  function updateFleet(id, updates = {}) {
    const COLUMNS = {
      name: "name",
      state: "state",
      consoleSlug: "console_slug",
      consolePublishedAt: "console_published_at",
      workspace: "workspace",
    };
    const setParts = [];
    const values = [];
    for (const [key, col] of Object.entries(COLUMNS)) {
      if (!Object.hasOwn(updates, key)) continue;
      if (key === "state" && !FLEET_STATES.includes(updates.state)) continue;
      setParts.push(`${col} = ?`);
      values.push(key === "workspace" ? (updates.workspace ? JSON.stringify(updates.workspace) : null) : updates[key] ?? null);
    }
    if (!setParts.length) return getFleet(id);
    setParts.push("updated_at = ?");
    values.push(Date.now(), id);
    db.prepare(`UPDATE fleets SET ${setParts.join(", ")} WHERE id = ?`).run(...values);
    return getFleet(id);
  }

  function deleteFleet(id) {
    const tx = db.transaction(() => {
      db.prepare("DELETE FROM decision_items WHERE fleet_id = ?").run(id);
      db.prepare("DELETE FROM fleet_edges WHERE fleet_id = ?").run(id);
      db.prepare("DELETE FROM fleet_members WHERE fleet_id = ?").run(id);
      return db.prepare("DELETE FROM fleets WHERE id = ?").run(id);
    });
    return { ok: true, deleted: tx().changes };
  }

  // Replace a fleet's members + edges wholesale (facet-fleet-source-tracking D2:
  // "rebuild from the new pack version"). One transaction — either the whole
  // new structure lands or nothing changes. Fleet identity (id/state/slug) is
  // untouched; the caller lands members/edges with the SAME shapes createMember/
  // createEdge write. Decision items are kept (they reference posts by id and
  // are the owner's queue, not the structure).
  function replaceStructure(fleetId, { members = [], edges = [], sourcePackVersion = undefined } = {}) {
    const now = Date.now();
    const tx = db.transaction(() => {
      db.prepare("DELETE FROM fleet_edges WHERE fleet_id = ?").run(fleetId);
      db.prepare("DELETE FROM fleet_members WHERE fleet_id = ?").run(fleetId);
      for (const m of members) {
        db.prepare(`
          INSERT INTO fleet_members (id, fleet_id, title, parent_id, cadence, kpi_slots, harness, ref, source_removed, origin, sort_key, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          m.id,
          fleetId,
          String(m.title),
          m.parentId ?? null,
          m.cadence ? JSON.stringify(m.cadence) : null,
          JSON.stringify(m.kpiSlots ?? []),
          m.harness ?? null,
          m.ref ?? null,
          m.sourceRemoved ? 1 : 0,
          m.origin === "owner" ? "owner" : "source",
          Number.isFinite(m.sortKey) ? m.sortKey : now,
          now,
          now,
        );
      }
      for (const e of edges) {
        db.prepare(`INSERT INTO fleet_edges (id, fleet_id, kind, from_ref, to_ref, sort_key) VALUES (?, ?, ?, ?, ?, ?)`).run(
          e.id,
          fleetId,
          String(e.kind),
          e.from ?? null,
          e.to ?? null,
          Number.isFinite(e.sortKey) ? e.sortKey : now,
        );
      }
      if (Number.isFinite(sourcePackVersion)) {
        db.prepare("UPDATE fleets SET source_pack_version = ?, updated_at = ? WHERE id = ?").run(sourcePackVersion, now, fleetId);
      }
    });
    tx();
    return getFleet(fleetId);
  }

  // ── members (posts) ───────────────────────────────────────────────────────
  function createMember(member) {
    const now = Date.now();
    db.prepare(`
      INSERT INTO fleet_members (id, fleet_id, title, parent_id, cadence, kpi_slots, harness, ref, source_removed, origin, target_kind, target_id, sort_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      member.id,
      member.fleetId,
      String(member.title),
      member.parentId ?? null,
      member.cadence ? JSON.stringify(member.cadence) : null,
      JSON.stringify(member.kpiSlots ?? []),
      member.harness ?? null,
      member.ref ?? null,
      member.sourceRemoved ? 1 : 0,
      member.origin === "owner" ? "owner" : "source",
      member.targetKind ?? null,
      member.targetId ?? null,
      Number.isFinite(member.sortKey) ? member.sortKey : now,
      now,
      now,
    );
    return getMember(member.id);
  }

  function getMember(id) {
    return toMember(db.prepare("SELECT * FROM fleet_members WHERE id = ?").get(id));
  }

  function listMembers(fleetId) {
    return db
      .prepare("SELECT * FROM fleet_members WHERE fleet_id = ? ORDER BY sort_key, created_at")
      .all(fleetId)
      .map(toMember);
  }

  function updateMember(id, updates = {}) {
    const PLAIN = { title: "title", parentId: "parent_id", harness: "harness" };
    const JSON_COLUMNS = { cadence: "cadence", kpiSlots: "kpi_slots" };
    const setParts = [];
    const values = [];
    for (const [key, col] of Object.entries(PLAIN)) {
      if (!Object.hasOwn(updates, key)) continue;
      setParts.push(`${col} = ?`);
      values.push(updates[key] ?? null);
    }
    for (const [key, col] of Object.entries(JSON_COLUMNS)) {
      if (!Object.hasOwn(updates, key)) continue;
      setParts.push(`${col} = ?`);
      values.push(JSON.stringify(updates[key] ?? null));
    }
    if (!setParts.length) return getMember(id);
    setParts.push("updated_at = ?");
    values.push(Date.now(), id);
    db.prepare(`UPDATE fleet_members SET ${setParts.join(", ")} WHERE id = ?`).run(...values);
    return getMember(id);
  }

  // ── edges (declared orchestration) ────────────────────────────────────────
  function createEdge(edge) {
    db.prepare(`INSERT INTO fleet_edges (id, fleet_id, kind, from_ref, to_ref, sort_key) VALUES (?, ?, ?, ?, ?, ?)`).run(
      edge.id,
      edge.fleetId,
      String(edge.kind),
      edge.from ?? null,
      edge.to ?? null,
      Number.isFinite(edge.sortKey) ? edge.sortKey : Date.now(),
    );
    return toEdge(db.prepare("SELECT * FROM fleet_edges WHERE id = ?").get(edge.id));
  }

  // Delete a post and every edge that references it (facet-fleet-staffing D3):
  // deleting a post must not leave dangling edges. One transaction.
  function deleteMember(id) {
    const member = getMember(id);
    if (!member) return { ok: false, changes: 0 };
    const tx = db.transaction(() => {
      const edgeChanges = db.prepare("DELETE FROM fleet_edges WHERE fleet_id = ? AND (from_ref = ? OR to_ref = ?)").run(member.fleetId, id, id).changes;
      // Re-parent children to root (facet-fleet-integrity D1): a deleted post's
      // reports must not keep a dangling parentId — they become roots, not lost.
      const childrenReparented = db.prepare("UPDATE fleet_members SET parent_id = NULL WHERE fleet_id = ? AND parent_id = ?").run(member.fleetId, id).changes;
      const memberChanges = db.prepare("DELETE FROM fleet_members WHERE id = ?").run(id).changes;
      return { ok: true, changes: memberChanges, edgesRemoved: edgeChanges, childrenReparented };
    });
    return tx();
  }

  function deleteEdge(id) {
    return { ok: true, changes: db.prepare("DELETE FROM fleet_edges WHERE id = ?").run(id).changes };
  }

  function listEdges(fleetId) {
    return db
      .prepare("SELECT * FROM fleet_edges WHERE fleet_id = ? ORDER BY sort_key")
      .all(fleetId)
      .map(toEdge);
  }

  // ── decisions (answer recording only — nothing here dispatches) ───────────
  function createDecision(item) {
    db.prepare(`
      INSERT INTO decision_items (id, fleet_id, member_id, question, options, severity, state, submitted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.id,
      item.fleetId,
      item.memberId ?? null,
      String(item.question),
      JSON.stringify(item.options ?? []),
      item.severity ?? "normal",
      item.state ?? "open",
      Number.isFinite(item.submittedAt) ? item.submittedAt : Date.now(),
    );
    return getDecision(item.id);
  }

  function getDecision(id) {
    return toDecision(db.prepare("SELECT * FROM decision_items WHERE id = ?").get(id));
  }

  function listDecisions({ fleetId, state = null } = {}) {
    const rows = state
      ? db.prepare("SELECT * FROM decision_items WHERE fleet_id = ? AND state = ? ORDER BY submitted_at").all(fleetId, state)
      : db.prepare("SELECT * FROM decision_items WHERE fleet_id = ? ORDER BY submitted_at").all(fleetId);
    return rows.map(toDecision);
  }

  // Records the owner's answer. Open-only (a second answer is a 409 upstream —
  // first resolution wins, same discipline as the platform's queue).
  function answerDecision(id, { choice, note = null, by = null } = {}) {
    const item = getDecision(id);
    if (!item) return null;
    if (item.state !== "open") return null;
    const now = Date.now();
    const resolution = JSON.stringify({ kind: "answer", choice, note, by, at: now });
    db.prepare("UPDATE decision_items SET state = ?, resolution = ?, resolved_at = ? WHERE id = ? AND state = 'open'").run(
      "resolved",
      resolution,
      now,
      id,
    );
    return getDecision(id);
  }

  function close() {
    db.close();
  }

  return {
    db,
    createFleet,
    getFleet,
    getFleetByConsoleSlug,
    getFleetBySourcePack,
    listFleetsBySourcePack,
    listFleets,
    updateFleet,
    deleteFleet,
    replaceStructure,
    createMember,
    getMember,
    listMembers,
    updateMember,
    deleteMember,
    createEdge,
    deleteEdge,
    listEdges,
    createDecision,
    getDecision,
    listDecisions,
    answerDecision,
    close,
  };
}
