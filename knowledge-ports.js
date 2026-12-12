// ── Knowledge storage ports (openspec: knowledge-product-extraction) ────────────
//
// The knowledge core MUST NOT import db.js directly. All persistence goes through
// a storage port. This module defines the port shape and provides two
// implementations:
//   - betterSqlitePort: wraps the existing db.js (better-sqlite3)
//   - nodeSqlitePort: uses Node's built-in node:sqlite (zero external deps)
//
// Port shape = the 15 functions knowledge-store.js actually uses from db.js.
// One adjustment per design D1: replaceKnowledgeIndex is split into
// replaceKnowledgeIndex (full atomic replace) and upsertKnowledgePages/
// upsertKnowledgeLinks (incremental read/write), but for zero-regression we
// keep the original replaceKnowledgeIndex and add the incremental pair as
// optional extensions.

import * as db from "./db.js";

/**
 * @typedef {Object} KnowledgePort
 * @property {function(pages: Array<Object>, links: Array<Object>): number} replaceKnowledgeIndex
 * @property {function(id: string): Object|null} getKnowledgePageRow
 * @property {function(): Array<Object>} listKnowledgePageRows
 * @property {function(): Array<Object>} listKnowledgeLinks
 * @property {function(id: string): Array<Object>} getKnowledgeBacklinks
 * @property {function(matchExpr: string, opts?: {limit?: number}): Array<Object>} searchKnowledgeFts
 * @property {function(matchExpr: string, opts?: {limit?: number}): Array<Object>} searchKnowledgeFtsTrigram
 * @property {function(likeExpr: string, opts?: {limit?: number}): Array<Object>} likeKnowledgePages
 * @property {function(opts: {ranAt: string, ok: boolean, delivered?: boolean, summary?: Object}): number|null} recordKnowledgeDigest
 * @property {function(): Object|null} lastSuccessfulKnowledgeDigest
 * @property {function(limit?: number): Array<Object>} listKnowledgeDigests
 * @property {function(opts: {conceptId: string, computation?: string, digest?: string, verdict: string, reason?: string, computedAt: string}): number|null} recordKnowledgeAttestation
 * @property {function(conceptId: string): Object|null} latestKnowledgeAttestation
 * @property {function(conceptId: string, limit?: number): Array<Object>} listKnowledgeAttestations
 * @property {function(opts: {query: string, conceptHits: number, at: string}): number|null} recordKnowledgeSearch
 * @property {function(): Object} knowledgeSearchStats
 * @property {function(): Object} knowledgeAttestationStats
 * @property {function(citations: Array<Object>): number} recordKnowledgeCitations
 * @property {function(opts: {conceptId?: string, since?: string, until?: string, via?: string, limit?: number}): Array<Object>} listKnowledgeCitations
 * @property {function(opts: {since?: string, until?: string}): Array<Object>} aggregateKnowledgeCitations
 * @property {function(opts: {since?: string, until?: string}): Object} citationDistributionReport
 * @property {function(opts: {id: string, ownerScope: string, label: string, slice: Object, expiresAt?: string}): Object} createKnowledgeFeed
 * @property {function(id: string): Object|null} getKnowledgeFeed
 * @property {function(opts?: {ownerScope?: string}): Array<Object>} listKnowledgeFeeds
 * @property {function(id: string, patch: Object): Object} updateKnowledgeFeed
 * @property {function(id: string): Object} rotateKnowledgeFeedKey
 * @property {function(id: string): boolean} deleteKnowledgeFeed
 * @property {function(id: string): Object|null} recordKnowledgeFeedRead
 * @property {function(pages: Array<Object>): number} upsertKnowledgePages
 * @property {function(links: Array<Object>): number} upsertKnowledgeLinks
 * @property {function(): void} close
 */

// ── better-sqlite3 implementation (wraps existing db.js) ────────────────────────

export const betterSqlitePort = {
  replaceKnowledgeIndex: db.replaceKnowledgeIndex,
  getKnowledgePageRow: db.getKnowledgePageRow,
  listKnowledgePageRows: db.listKnowledgePageRows,
  listKnowledgeLinks: db.listKnowledgeLinks,
  getKnowledgeBacklinks: db.getKnowledgeBacklinks,
  searchKnowledgeFts: db.searchKnowledgeFts,
  searchKnowledgeFtsTrigram: db.searchKnowledgeFtsTrigram,
  likeKnowledgePages: db.likeKnowledgePages,
  recordKnowledgeDigest: db.recordKnowledgeDigest,
  lastSuccessfulKnowledgeDigest: db.lastSuccessfulKnowledgeDigest,
  listKnowledgeDigests: db.listKnowledgeDigests,
  recordKnowledgeAttestation: db.recordKnowledgeAttestation,
  latestKnowledgeAttestation: db.latestKnowledgeAttestation,
  listKnowledgeAttestations: db.listKnowledgeAttestations,
  recordKnowledgeSearch: db.recordKnowledgeSearch,
  knowledgeSearchStats: db.knowledgeSearchStats,
  knowledgeAttestationStats: db.knowledgeAttestationStats,
  recordKnowledgeCitations: db.recordKnowledgeCitations,
  listKnowledgeCitations: db.listKnowledgeCitations,
  aggregateKnowledgeCitations: db.aggregateKnowledgeCitations,
  citationDistributionReport: db.citationDistributionReport,
  createKnowledgeFeed: db.createKnowledgeFeed,
  getKnowledgeFeed: db.getKnowledgeFeed,
  listKnowledgeFeeds: db.listKnowledgeFeeds,
  updateKnowledgeFeed: db.updateKnowledgeFeed,
  rotateKnowledgeFeedKey: db.rotateKnowledgeFeedKey,
  deleteKnowledgeFeed: db.deleteKnowledgeFeed,
  recordKnowledgeFeedRead: db.recordKnowledgeFeedRead,

  // Incremental read/write (optional extensions; no-op for better-sqlite3 since
  // replaceKnowledgeIndex is already atomic)
  upsertKnowledgePages(pages) {
    if (!pages?.length) return 0;
    // For better-sqlite3, we don't support incremental; caller should use
    // replaceKnowledgeIndex. This exists for API compatibility with nodeSqlitePort.
    throw new Error("upsertKnowledgePages not supported on betterSqlitePort; use replaceKnowledgeIndex");
  },
  upsertKnowledgeLinks(links) {
    if (!links?.length) return 0;
    throw new Error("upsertKnowledgeLinks not supported on betterSqlitePort; use replaceKnowledgeIndex");
  },
  close() {
    // db.js manages its own connection lifecycle
  },
};

// ── Node built-in sqlite implementation (node:sqlite) ───────────────────────────
//
// Uses Node's built-in SQLite (available since Node 22.5.0). Requires FTS5 and
// trigram tokenizer. This is a zero-dependency alternative to better-sqlite3.

let nodeSqlitePort = null;

export async function createNodeSqlitePort(dbPath) {
  // Lazy load to avoid requiring node:sqlite at module load time
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");

  // Initialize knowledge schema (from db.js migrations)
  db.exec(`
    CREATE TABLE IF NOT EXISTS knowledge_pages (
      id TEXT PRIMARY KEY,
      rel TEXT NOT NULL,
      type TEXT,
      title TEXT,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'stable',
      trust TEXT NOT NULL DEFAULT 'unverified',
      stale INTEGER NOT NULL DEFAULT 0,
      generated_by TEXT,
      generated_at TEXT,
      verified_by TEXT,
      verified_at TEXT,
      superseded_by TEXT,
      body TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_pages_type ON knowledge_pages(type);
    CREATE INDEX IF NOT EXISTS idx_knowledge_pages_status ON knowledge_pages(status);
    CREATE INDEX IF NOT EXISTS idx_knowledge_pages_trust ON knowledge_pages(trust);
    CREATE TABLE IF NOT EXISTS knowledge_links (
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (from_id, to_id)
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_links_to ON knowledge_links(to_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
      text,
      id UNINDEXED,
      title UNINDEXED
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts_v2 USING fts5(
      text,
      id UNINDEXED,
      title UNINDEXED,
      tokenize = 'trigram'
    );
    CREATE TABLE IF NOT EXISTS knowledge_vectors (
      id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      vector BLOB NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS knowledge_digests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ran_at TEXT NOT NULL,
      ok INTEGER NOT NULL DEFAULT 0,
      delivered INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_digests_ok ON knowledge_digests(ok, ran_at);
    CREATE TABLE IF NOT EXISTS knowledge_attestations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      concept_id TEXT NOT NULL,
      computation TEXT,
      digest TEXT,
      verdict TEXT NOT NULL,
      reason TEXT,
      computed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_attestations_concept
      ON knowledge_attestations(concept_id, computed_at DESC);
    CREATE TABLE IF NOT EXISTS knowledge_search_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      concept_hits INTEGER NOT NULL DEFAULT 0,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_knowledge_search_events_at
      ON knowledge_search_events(at);
  `);

  // Check for trigram tokenizer (available in SQLite 3.44+)
  let hasTrigram = false;
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS _trigram_test USING fts5(x, tokenize='trigram')");
    db.exec("DROP TABLE _trigram_test");
    hasTrigram = true;
  } catch {
    hasTrigram = false;
    // Drop the trigram table if it was created during the test but tokenizer unavailable
    try { db.exec("DROP TABLE IF EXISTS knowledge_fts_v2"); } catch {}
  }

  const KNOWLEDGE_PAGE_COLUMNS =
    "id, rel, type, title, description, status, trust, stale, generated_by, " +
    "generated_at, verified_by, verified_at, superseded_by, body, updated_at";

  const insertPage = db.prepare(
    `INSERT INTO knowledge_pages (${KNOWLEDGE_PAGE_COLUMNS})
     VALUES (@id, @rel, @type, @title, @description, @status, @trust, @stale,
             @generatedBy, @generatedAt, @verifiedBy, @verifiedAt, @supersededBy, @body, @updatedAt)`,
  );
  const insertFts = db.prepare("INSERT INTO knowledge_fts (text, id, title) VALUES (?, ?, ?)");
  const insertFtsV2 = hasTrigram
    ? db.prepare("INSERT INTO knowledge_fts_v2 (text, id, title) VALUES (?, ?, ?)")
    : null;
  const insertLink = db.prepare(
    "INSERT OR REPLACE INTO knowledge_links (from_id, to_id, resolved) VALUES (?, ?, ?)",
  );

  const selectPage = db.prepare(`SELECT ${KNOWLEDGE_PAGE_COLUMNS} FROM knowledge_pages WHERE id = ?`);
  const selectAllPages = db.prepare(`SELECT ${KNOWLEDGE_PAGE_COLUMNS} FROM knowledge_pages ORDER BY id`);
  const selectLinks = db.prepare("SELECT from_id AS fromId, to_id AS toId, resolved FROM knowledge_links ORDER BY from_id, to_id");
  const selectBacklinks = db.prepare(
    `SELECT l.from_id AS fromId, p.title AS title
       FROM knowledge_links l LEFT JOIN knowledge_pages p ON p.id = l.from_id
      WHERE l.to_id = ? ORDER BY l.from_id`,
  );

  const searchFts = db.prepare(
    `SELECT id, title,
            snippet(knowledge_fts, 0, '<mark>', '</mark>', ' … ', 24) AS snippet
       FROM knowledge_fts
      WHERE knowledge_fts MATCH ?
      ORDER BY bm25(knowledge_fts)
      LIMIT ?`,
  );
  const searchFtsV2 = hasTrigram
    ? db.prepare(
        `SELECT id, title,
                snippet(knowledge_fts_v2, 0, '<mark>', '</mark>', ' … ', 24) AS snippet
           FROM knowledge_fts_v2
          WHERE knowledge_fts_v2 MATCH ?
          ORDER BY bm25(knowledge_fts_v2)
          LIMIT ?`,
      )
    : null;
  const likePages = db.prepare(
    `SELECT id, title, substr(body, 1, 220) AS snippet
       FROM knowledge_pages
      WHERE body LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\'
      LIMIT ?`,
  );

  const insertDigest = db.prepare(
    "INSERT INTO knowledge_digests (ran_at, ok, delivered, summary_json) VALUES (?, ?, ?, ?)",
  );
  const selectLastDigest = db.prepare(
    "SELECT ran_at AS ranAt, delivered, summary_json AS summaryJson FROM knowledge_digests WHERE ok = 1 ORDER BY ran_at DESC LIMIT 1",
  );
  const selectDigests = db.prepare(
    "SELECT ran_at AS ranAt, ok, delivered, summary_json AS summaryJson FROM knowledge_digests ORDER BY ran_at DESC LIMIT ?",
  );

  const insertAttestation = db.prepare(
    "INSERT INTO knowledge_attestations (concept_id, computation, digest, verdict, reason, computed_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const selectLatestAttestation = db.prepare(
    "SELECT concept_id AS conceptId, computation, digest, verdict, reason, computed_at AS computedAt FROM knowledge_attestations WHERE concept_id = ? ORDER BY computed_at DESC, id DESC LIMIT 1",
  );
  const selectAttestations = db.prepare(
    "SELECT concept_id AS conceptId, computation, digest, verdict, reason, computed_at AS computedAt FROM knowledge_attestations WHERE concept_id = ? ORDER BY computed_at DESC, id DESC LIMIT ?",
  );

  const insertSearch = db.prepare(
    "INSERT INTO knowledge_search_events (query, concept_hits, at) VALUES (?, ?, ?)",
  );
  const pruneSearch = db.prepare(
    "DELETE FROM knowledge_search_events WHERE id < (SELECT id FROM knowledge_search_events ORDER BY id DESC LIMIT 1 OFFSET ?)",
  );
  const KNOWLEDGE_SEARCH_LEDGER_CAP = 10000;

  const selectSearchStats = db.prepare(
    "SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN concept_hits > 0 THEN 1 ELSE 0 END), 0) AS withConceptHits FROM knowledge_search_events",
  );
  const selectAttestationStats = db.prepare(
    `SELECT verdict, COUNT(*) AS n FROM knowledge_attestations a
       WHERE a.id = (SELECT MAX(b.id) FROM knowledge_attestations b WHERE b.concept_id = a.concept_id)
       GROUP BY verdict`,
  );
  const selectFailedAttestations = db.prepare(
    "SELECT COUNT(*) AS n FROM knowledge_attestations WHERE verdict = 'failed'",
  );

  function round4(n) {
    return Math.round(n * 10000) / 10000;
  }

  nodeSqlitePort = {
    replaceKnowledgeIndex(pages = [], links = []) {
      const now = new Date().toISOString();
      db.exec("BEGIN");
      try {
        db.exec("DELETE FROM knowledge_pages");
        db.exec("DELETE FROM knowledge_links");
        db.exec("DELETE FROM knowledge_fts");
        if (hasTrigram) db.exec("DELETE FROM knowledge_fts_v2");
        for (const p of pages) {
          insertPage.run({
            id: p.id,
            rel: p.rel,
            type: p.type ?? null,
            title: p.title ?? null,
            description: p.description ?? null,
            status: p.status ?? "stable",
            trust: p.trust ?? "unverified",
            stale: p.stale ? 1 : 0,
            generatedBy: p.generatedBy ?? null,
            generatedAt: p.generatedAt ?? null,
            verifiedBy: p.verifiedBy ?? null,
            verifiedAt: p.verifiedAt ?? null,
            supersededBy: p.supersededBy ?? null,
            body: p.body ?? "",
            updatedAt: now,
          });
          const text = [p.title, p.description, p.body].filter(Boolean).join("\n");
          insertFts.run(text, p.id, p.title ?? "");
          if (hasTrigram && insertFtsV2) insertFtsV2.run(text, p.id, p.title ?? "");
        }
        for (const l of links) {
          insertLink.run(l.fromId, l.toId, l.resolved ? 1 : 0);
        }
        db.exec("COMMIT");
        return pages.length;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    getKnowledgePageRow(id) {
      if (!id) return null;
      try {
        return selectPage.get(String(id)) ?? null;
      } catch {
        return null;
      }
    },

    listKnowledgePageRows() {
      try {
        return selectAllPages.all();
      } catch {
        return [];
      }
    },

    listKnowledgeLinks() {
      try {
        return selectLinks.all();
      } catch {
        return [];
      }
    },

    getKnowledgeBacklinks(id) {
      if (!id) return [];
      try {
        return selectBacklinks.all(String(id));
      } catch {
        return [];
      }
    },

    searchKnowledgeFts(matchExpr, { limit = 10 } = {}) {
      if (!matchExpr) return [];
      try {
        return searchFts.all(matchExpr, limit);
      } catch {
        return [];
      }
    },

    searchKnowledgeFtsTrigram(matchExpr, { limit = 10 } = {}) {
      if (!matchExpr || !hasTrigram) return [];
      try {
        return searchFtsV2.all(matchExpr, limit);
      } catch {
        return [];
      }
    },

    likeKnowledgePages(likeExpr, { limit = 10 } = {}) {
      if (!likeExpr) return [];
      try {
        return likePages.all(likeExpr, likeExpr, limit);
      } catch {
        return [];
      }
    },

    recordKnowledgeDigest({ ranAt, ok, delivered = false, summary = null } = {}) {
      try {
        const info = insertDigest.run(String(ranAt), ok ? 1 : 0, delivered ? 1 : 0, summary ? JSON.stringify(summary) : null);
        return info.lastInsertRowid;
      } catch {
        return null;
      }
    },

    lastSuccessfulKnowledgeDigest() {
      try {
        return selectLastDigest.get() ?? null;
      } catch {
        return null;
      }
    },

    listKnowledgeDigests(limit = 10) {
      try {
        return selectDigests.all(limit);
      } catch {
        return [];
      }
    },

    recordKnowledgeAttestation({ conceptId, computation, digest, verdict, reason, computedAt } = {}) {
      if (!conceptId) return null;
      try {
        const info = insertAttestation.run(
          String(conceptId),
          computation ? String(computation) : null,
          digest ? String(digest) : null,
          String(verdict || "unknown"),
          reason ? String(reason) : null,
          String(computedAt || new Date().toISOString()),
        );
        return info.lastInsertRowid;
      } catch {
        return null;
      }
    },

    latestKnowledgeAttestation(conceptId) {
      if (!conceptId) return null;
      try {
        return selectLatestAttestation.get(String(conceptId)) ?? null;
      } catch {
        return null;
      }
    },

    listKnowledgeAttestations(conceptId, limit = 20) {
      if (!conceptId) return [];
      try {
        return selectAttestations.all(String(conceptId), limit);
      } catch {
        return [];
      }
    },

    recordKnowledgeSearch({ query, conceptHits = 0, at } = {}) {
      try {
        const info = insertSearch.run(
          String(query || "").slice(0, 500),
          Math.max(0, Number(conceptHits) || 0),
          String(at || new Date().toISOString()),
        );
        pruneSearch.run(KNOWLEDGE_SEARCH_LEDGER_CAP);
        return info.lastInsertRowid;
      } catch {
        return null;
      }
    },

    knowledgeSearchStats() {
      try {
        const row = selectSearchStats.get();
        const total = row?.total ?? 0;
        const withConceptHits = row?.withConceptHits ?? 0;
        return { total, withConceptHits, citationRate: total ? round4(withConceptHits / total) : null };
      } catch {
        return { total: 0, withConceptHits: 0, citationRate: null };
      }
    },

    knowledgeAttestationStats() {
      try {
        const latestByVerdict = Object.fromEntries(
          selectAttestationStats.all().map((r) => [r.verdict, r.n]),
        );
        const failedRuns = selectFailedAttestations.get()?.n ?? 0;
        return { latestByVerdict, failedRuns };
      } catch {
        return { latestByVerdict: {}, failedRuns: 0 };
      }
    },

    // Incremental read/write — supported on node:sqlite
    upsertKnowledgePages(pages) {
      if (!pages?.length) return 0;
      const now = new Date().toISOString();
      db.exec("BEGIN");
      try {
        for (const p of pages) {
          insertPage.run({
            id: p.id,
            rel: p.rel,
            type: p.type ?? null,
            title: p.title ?? null,
            description: p.description ?? null,
            status: p.status ?? "stable",
            trust: p.trust ?? "unverified",
            stale: p.stale ? 1 : 0,
            generatedBy: p.generatedBy ?? null,
            generatedAt: p.generatedAt ?? null,
            verifiedBy: p.verifiedBy ?? null,
            verifiedAt: p.verifiedAt ?? null,
            supersededBy: p.supersededBy ?? null,
            body: p.body ?? "",
            updatedAt: now,
          });
          const text = [p.title, p.description, p.body].filter(Boolean).join("\n");
          insertFts.run(text, p.id, p.title ?? "");
          if (hasTrigram && insertFtsV2) insertFtsV2.run(text, p.id, p.title ?? "");
        }
        db.exec("COMMIT");
        return pages.length;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    upsertKnowledgeLinks(links) {
      if (!links?.length) return 0;
      db.exec("BEGIN");
      try {
        for (const l of links) {
          insertLink.run(l.fromId, l.toId, l.resolved ? 1 : 0);
        }
        db.exec("COMMIT");
        return links.length;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    close() {
      db.close();
    },
  };

  return nodeSqlitePort;
}

// Helper to get or create the nodeSqlitePort
export function getNodeSqlitePort() {
  if (!nodeSqlitePort) {
    throw new Error("nodeSqlitePort not initialized; call createNodeSqlitePort first");
  }
  return nodeSqlitePort;
}
