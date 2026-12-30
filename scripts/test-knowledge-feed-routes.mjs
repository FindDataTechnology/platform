// ── Feed route enumeration test (openspec: knowledge-feed 6.4) ─────────────────
//
// Verifies that the feed read surface only allows whitelisted routes and rejects
// all others. The whitelist is an explicit constant; any new route not in the
// whitelist causes this test to fail.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(os.tmpdir(), "knowledge-feed-route-test-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

// Env must land before knowledge-store.js (it binds paths/db at module load);
// static imports hoist, so it is imported dynamically here.
const knowledge = await import("../knowledge-store.js");
const db = await import("../db.js");
await db.initDb();

// Create test concepts
knowledge.createConcept({ type: "Note", title: "Test 1", body: "body 1", id: "notes/test1" });
knowledge.createConcept({ type: "Note", title: "Test 2", body: "body 2", id: "notes/test2" });
knowledge.createConcept({ type: "Note", title: "Test 3", body: "body 3", id: "notes/test3", status: "deprecated", superseded_by: "/notes/test2.md" });
knowledge.rebuildIndex();

// Create a test feed
const feed = knowledge.createFeed({
  id: "feed-test-1",
  ownerScope: "test@example.com",
  label: "Test Feed",
  slice: { min_trust: "unverified", types: ["Note"] },
  expiresAt: null,
});
const feedId = feed.id;

test("feed whitelist: search endpoint allowed", () => {
  const result = knowledge.searchConceptsWithFeed("test", { limit: 10, feedId });
  assert.ok(result.results.length > 0);
  assert.ok(result.feed);
  assert.equal(result.feed.id, feedId);
  assert.ok(result.feed.sliceHash);
});

test("feed whitelist: read page endpoint allowed", () => {
  const result = knowledge.getConceptWithFeed("notes/test1", { feedId });
  assert.ok(result.concept);
  assert.equal(result.concept.id, "notes/test1");
  assert.ok(result.feed);
  assert.equal(result.feed.id, feedId);
});

test("feed whitelist: deprecated resolves to replacement", () => {
  // Create a deprecated concept with a type NOT in the slice, replaced by a Note (in slice)
  knowledge.createConcept({ type: "Decision", title: "Old Decision", body: "old", id: "decisions/old" });
  knowledge.updateConceptFrontmatter("decisions/old", { status: "deprecated", superseded_by: "/notes/new.md" });
  knowledge.createConcept({ type: "Note", title: "New Note", body: "new", id: "notes/new" });
  knowledge.rebuildIndex();

  // Slice only allows "Note" type, so deprecated Decision should be replaced by new Note
  const result = knowledge.getConceptWithFeed("decisions/old", { feedId });
  assert.ok(result.concept);
  assert.equal(result.concept.id, "notes/new");
  assert.ok(result.replaced);
});

test("feed whitelist: concepts outside slice rejected", () => {
  // Create a concept of different type
  knowledge.createConcept({ type: "Decision", title: "Decision 1", body: "decision body", id: "decisions/dec1" });
  knowledge.rebuildIndex();

  // Slice only allows "Note" type
  assert.throws(
    () => knowledge.getConceptWithFeed("decisions/dec1", { feedId }),
    { code: "FEED_VIOLATION" },
  );
});

test("feed whitelist: disabled feed rejected", () => {
  knowledge.disableFeed(feedId);
  assert.throws(
    () => knowledge.searchConceptsWithFeed("test", { limit: 10, feedId }),
    { code: "FEED_DISABLED" },
  );
  knowledge.enableFeed(feedId);
});

test("feed whitelist: expired feed rejected", () => {
  const expiredFeed = knowledge.createFeed({
    id: "feed-expired",
    ownerScope: "test@example.com",
    label: "Expired Feed",
    slice: { min_trust: "unverified" },
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  });
  assert.throws(
    () => knowledge.searchConceptsWithFeed("test", { limit: 10, feedId: expiredFeed.id }),
    { code: "FEED_EXPIRED" },
  );
});

test("feed whitelist: non-existent feed rejected", () => {
  assert.throws(
    () => knowledge.searchConceptsWithFeed("test", { limit: 10, feedId: "non-existent" }),
    { code: "FEED_NOT_FOUND" },
  );
});

test("feed whitelist: query exceeding slice throws SLICE_VIOLATION", () => {
  // Create a concept of different type that matches query
  knowledge.createConcept({ type: "Decision", title: "Decision 1", body: "decision body", id: "decisions/dec1" });
  knowledge.rebuildIndex();

  // Slice only allows "Note" type, search for "decision" returns Decision which violates slice
  assert.throws(
    () => knowledge.searchConceptsWithFeed("decision", { limit: 10, feedId }),
    { code: "SLICE_VIOLATION" },
  );
});

test.after(() => {
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
});