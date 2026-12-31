// ── Test Node built-in sqlite port (openspec: knowledge-product-extraction) ──
//
// This test verifies that the node:sqlite port implementation produces
// equivalent results to the better-sqlite3 port for the same inputs.

import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TEST_DIR_BETTER = path.join(__dirname, "../tmp/test-knowledge-better");
const TEST_DIR_NODE = path.join(__dirname, "../tmp/test-knowledge-node");

function cleanupDir(dir) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.mkdirSync(dir, { recursive: true });
}

function setupTestBundle(dir) {
  const kbDir = path.join(dir, "knowledge");
  fs.mkdirSync(kbDir, { recursive: true });
  // Create test concepts
  const concepts = [
    { rel: "notes/alpha.md", id: "notes/alpha", type: "Note", title: "Alpha Concept", body: "This is the alpha concept about testing." },
    { rel: "notes/beta.md", id: "notes/beta", type: "Note", title: "Beta Concept", body: "This is the beta concept that links to [[alpha]]." },
    { rel: "decisions/arch.md", id: "decisions/arch", type: "Decision", title: "Architecture Decision", body: "We decided to use node:sqlite for portability." },
    { rel: "howto/deploy.md", id: "howto/deploy", type: "Howto", title: "Deploy Guide", body: "Steps to deploy:\n1. Build\n2. Test\n3. Ship" },
    { rel: "moc/index.md", id: "moc/index", type: "MOC", title: "Index MOC", body: "- [[notes/alpha]]\n- [[notes/beta]]\n- [[decisions/arch]]" },
  ];
  for (const c of concepts) {
    const abs = path.join(kbDir, c.rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const fm = `---\ntype: ${c.type}\ntitle: ${c.title}\nstatus: stable\ntrust: unverified\n---\n${c.body}`;
    fs.writeFileSync(abs, fm, "utf8");
  }
  return kbDir;
}

function createBetterSqlitePort(dbPath) {
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");

  // Initialize knowledge schema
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

  const KNOWLEDGE_PAGE_COLUMNS =
    "id, rel, type, title, description, status, trust, stale, generated_by, " +
    "generated_at, verified_by, verified_at, superseded_by, body, updated_at";

  const insertPage = db.prepare(
    `INSERT INTO knowledge_pages (${KNOWLEDGE_PAGE_COLUMNS})
     VALUES (@id, @rel, @type, @title, @description, @status, @trust, @stale,
             @generatedBy, @generatedAt, @verifiedBy, @verifiedAt, @supersededBy, @body, @updatedAt)`,
  );
  const insertFts = db.prepare("INSERT INTO knowledge_fts (text, id, title) VALUES (?, ?, ?)");
  const insertFtsV2 = db.prepare("INSERT INTO knowledge_fts_v2 (text, id, title) VALUES (?, ?, ?)");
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
  const searchFtsV2 = db.prepare(
    `SELECT id, title,
            snippet(knowledge_fts_v2, 0, '<mark>', '</mark>', ' … ', 24) AS snippet
       FROM knowledge_fts_v2
      WHERE knowledge_fts_v2 MATCH ?
      ORDER BY bm25(knowledge_fts_v2)
      LIMIT ?`,
  );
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

  return {
    replaceKnowledgeIndex(pages = [], links = []) {
      const now = new Date().toISOString();
      const tx = db.transaction(() => {
        db.exec("DELETE FROM knowledge_pages");
        db.exec("DELETE FROM knowledge_links");
        db.exec("DELETE FROM knowledge_fts");
        db.exec("DELETE FROM knowledge_fts_v2");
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
          insertFtsV2.run(text, p.id, p.title ?? "");
        }
        for (const l of links) {
          insertLink.run(l.fromId, l.toId, l.resolved ? 1 : 0);
        }
        return pages.length;
      });
      return tx();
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
      if (!matchExpr) return [];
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

    // Not supported on better-sqlite3 (uses atomic replaceKnowledgeIndex)
    upsertKnowledgePages(pages) {
      if (!pages?.length) return 0;
      throw new Error("upsertKnowledgePages not supported on betterSqlitePort; use replaceKnowledgeIndex");
    },
    upsertKnowledgeLinks(links) {
      if (!links?.length) return 0;
      throw new Error("upsertKnowledgeLinks not supported on betterSqlitePort; use replaceKnowledgeIndex");
    },
    close() {
      db.close();
    },
  };
}

describe("Node sqlite port equivalence", () => {
  let betterPort;
  let nodePort;
  let betterKbDir;
  let nodeKbDir;

  before(async () => {
    cleanupDir(TEST_DIR_BETTER);
    cleanupDir(TEST_DIR_NODE);
    betterKbDir = setupTestBundle(TEST_DIR_BETTER);
    nodeKbDir = setupTestBundle(TEST_DIR_NODE);

    // Create better-sqlite3 port with test database
    const betterDbPath = path.join(TEST_DIR_BETTER, "test.db");
    betterPort = createBetterSqlitePort(betterDbPath);

    // Import knowledge module and set up with better-sqlite3 port
    const knowledgeModule = await import("../knowledge-store.js");
    process.env.KNOWLEDGE_DIR = betterKbDir;
    knowledgeModule.setStoragePort(betterPort);
    knowledgeModule.rebuildIndex();

    // Initialize node:sqlite port
    const { createNodeSqlitePort } = await import("../knowledge-ports.js");
    const nodeDbPath = path.join(nodeKbDir, "test.db");
    nodePort = await createNodeSqlitePort(nodeDbPath);
    process.env.KNOWLEDGE_DIR = nodeKbDir;
    knowledgeModule.setStoragePort(nodePort);
    knowledgeModule.rebuildIndex();

    // Store knowledge module for use in tests
    globalThis.testKnowledge = knowledgeModule;
  });

  after(() => {
    if (nodePort && typeof nodePort.close === "function") {
      nodePort.close();
    }
    if (betterPort && typeof betterPort.close === "function") {
      betterPort.close();
    }
    cleanupDir(TEST_DIR_BETTER);
    cleanupDir(TEST_DIR_NODE);
  });

  it("listKnowledgePageRows returns same concept ids", () => {
    const betterRows = betterPort.listKnowledgePageRows();
    const nodeRows = nodePort.listKnowledgePageRows();
    const betterIds = betterRows.map(r => r.id).sort();
    const nodeIds = nodeRows.map(r => r.id).sort();
    assert.deepStrictEqual(nodeIds, betterIds);
  });

  it("listKnowledgeLinks returns same links", () => {
    const betterLinks = betterPort.listKnowledgeLinks().filter(l => l.resolved);
    const nodeLinks = nodePort.listKnowledgeLinks().filter(l => l.resolved);
    const betterSorted = betterLinks.map(l => `${l.fromId}->${l.toId}`).sort();
    const nodeSorted = nodeLinks.map(l => `${l.fromId}->${l.toId}`).sort();
    assert.deepStrictEqual(nodeSorted, betterSorted);
  });

  it("getKnowledgeBacklinks returns same backlinks", () => {
    const betterBacklinks = betterPort.getKnowledgeBacklinks("notes/alpha");
    const nodeBacklinks = nodePort.getKnowledgeBacklinks("notes/alpha");
    const betterSorted = betterBacklinks.map(b => b.fromId).sort();
    const nodeSorted = nodeBacklinks.map(b => b.fromId).sort();
    assert.deepStrictEqual(nodeSorted, betterSorted);
  });

  it("searchKnowledgeFts returns same hits for 'concept'", () => {
    const betterHits = betterPort.searchKnowledgeFts('"concept"', { limit: 10 });
    const nodeHits = nodePort.searchKnowledgeFts('"concept"', { limit: 10 });
    const betterIds = betterHits.map(h => h.id).sort();
    const nodeIds = nodeHits.map(h => h.id).sort();
    assert.deepStrictEqual(nodeIds, betterIds);
  });

  it("searchKnowledgeFtsTrigram returns same hits for CJK query", () => {
    // This test requires trigram support; if not available, both should return empty
    const betterHits = betterPort.searchKnowledgeFtsTrigram('"测试"', { limit: 10 });
    const nodeHits = nodePort.searchKnowledgeFtsTrigram('"测试"', { limit: 10 });
    const betterIds = betterHits.map(h => h.id).sort();
    const nodeIds = nodeHits.map(h => h.id).sort();
    assert.deepStrictEqual(nodeIds, betterIds);
  });

  it("likeKnowledgePages returns same hits for LIKE query", () => {
    const betterHits = betterPort.likeKnowledgePages("%alpha%", { limit: 10 });
    const nodeHits = nodePort.likeKnowledgePages("%alpha%", { limit: 10 });
    const betterIds = betterHits.map(h => h.id).sort();
    const nodeIds = nodeHits.map(h => h.id).sort();
    assert.deepStrictEqual(nodeIds, betterIds);
  });

  it("getKnowledgePageRow returns same row for same id", () => {
    const betterRow = betterPort.getKnowledgePageRow("notes/alpha");
    const nodeRow = nodePort.getKnowledgePageRow("notes/alpha");
    assert.ok(betterRow && nodeRow);
    assert.strictEqual(nodeRow.id, betterRow.id);
    assert.strictEqual(nodeRow.title, betterRow.title);
    assert.strictEqual(nodeRow.type, betterRow.type);
    assert.strictEqual(nodeRow.body, betterRow.body);
  });

  it("knowledge store searchConcepts returns equivalent results", () => {
    // Test with better-sqlite3 port
    process.env.KNOWLEDGE_DIR = betterKbDir;
    globalThis.testKnowledge.setStoragePort(betterPort);
    const betterHits = globalThis.testKnowledge.searchConcepts("concept", { limit: 10 });

    // Test with node:sqlite port
    process.env.KNOWLEDGE_DIR = nodeKbDir;
    globalThis.testKnowledge.setStoragePort(nodePort);
    const nodeHits = globalThis.testKnowledge.searchConcepts("concept", { limit: 10 });

    const betterIds = betterHits.map(h => h.id).sort();
    const nodeIds = nodeHits.map(h => h.id).sort();
    assert.deepStrictEqual(nodeIds, betterIds);
  });

  it("digest ledger operations work equivalently", () => {
    const now = new Date().toISOString();
    const summary = { total: 5, newOrChanged: ["notes/alpha"] };

    // better-sqlite3
    const betterId = betterPort.recordKnowledgeDigest({ ranAt: now, ok: true, delivered: false, summary });
    const betterLast = betterPort.lastSuccessfulKnowledgeDigest();
    const betterList = betterPort.listKnowledgeDigests(5);

    // node:sqlite
    const nodeId = nodePort.recordKnowledgeDigest({ ranAt: now, ok: true, delivered: false, summary });
    const nodeLast = nodePort.lastSuccessfulKnowledgeDigest();
    const nodeList = nodePort.listKnowledgeDigests(5);

    assert.ok(betterId && nodeId);
    assert.strictEqual(nodeLast.ranAt, betterLast.ranAt);
    assert.strictEqual(nodeList.length, betterList.length);
  });

  it("attestation ledger operations work equivalently", () => {
    const conceptId = "notes/alpha";
    const attestation = {
      conceptId,
      computation: "bundle.concept-count",
      digest: "abc123",
      verdict: "attested",
      reason: null,
      computedAt: new Date().toISOString(),
    };

    // better-sqlite3
    const betterId = betterPort.recordKnowledgeAttestation(attestation);
    const betterLatest = betterPort.latestKnowledgeAttestation(conceptId);
    const betterList = betterPort.listKnowledgeAttestations(conceptId, 5);

    // node:sqlite
    const nodeId = nodePort.recordKnowledgeAttestation(attestation);
    const nodeLatest = nodePort.latestKnowledgeAttestation(conceptId);
    const nodeList = nodePort.listKnowledgeAttestations(conceptId, 5);

    assert.ok(betterId && nodeId);
    assert.strictEqual(nodeLatest.verdict, betterLatest.verdict);
    assert.strictEqual(nodeList.length, betterList.length);
  });

  it("search telemetry works equivalently", () => {
    const query = "test query";
    const conceptHits = 3;

    // better-sqlite3
    const betterId = betterPort.recordKnowledgeSearch({ query, conceptHits, at: new Date().toISOString() });
    const betterStats = betterPort.knowledgeSearchStats();

    // node:sqlite
    const nodeId = nodePort.recordKnowledgeSearch({ query, conceptHits, at: new Date().toISOString() });
    const nodeStats = nodePort.knowledgeSearchStats();

    assert.ok(betterId && nodeId);
    assert.strictEqual(nodeStats.total, betterStats.total);
    assert.strictEqual(nodeStats.withConceptHits, betterStats.withConceptHits);
  });

  it("upsertKnowledgePages works on node:sqlite (throws on better-sqlite3)", () => {
    const pages = [{
      id: "notes/new",
      rel: "notes/new.md",
      type: "Note",
      title: "New Concept",
      description: "A new concept",
      status: "stable",
      trust: "unverified",
      stale: false,
      generatedBy: null,
      generatedAt: null,
      verifiedBy: null,
      verifiedAt: null,
      supersededBy: null,
      body: "New content",
    }];

    // better-sqlite3 should throw
    assert.throws(() => betterPort.upsertKnowledgePages(pages), /not supported/);

    // node:sqlite should work
    const count = nodePort.upsertKnowledgePages(pages);
    assert.strictEqual(count, 1);

    // Verify the page was added
    const row = nodePort.getKnowledgePageRow("notes/new");
    assert.ok(row);
    assert.strictEqual(row.title, "New Concept");
  });

  it("upsertKnowledgeLinks works on node:sqlite (throws on better-sqlite3)", () => {
    const links = [{ fromId: "notes/alpha", toId: "notes/new", resolved: true }];

    // better-sqlite3 should throw
    assert.throws(() => betterPort.upsertKnowledgeLinks(links), /not supported/);

    // node:sqlite should work
    const count = nodePort.upsertKnowledgeLinks(links);
    assert.strictEqual(count, 1);

    // Verify the link was added
    const backlinks = nodePort.getKnowledgeBacklinks("notes/new");
    const hasLink = backlinks.some(b => b.fromId === "notes/alpha");
    assert.ok(hasLink);
  });
});
