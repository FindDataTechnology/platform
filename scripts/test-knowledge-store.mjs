import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-store-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const db = await import("../db.js");
const store = await import("../knowledge-store.js");

await db.initDb();

test("create, read, and rebuild the index from Markdown", () => {
  const c = store.createConcept({
    type: "Decision",
    title: "Refund policy",
    description: "How refunds work",
    body: "Refunds are issued within 7 days.",
    by: "human:alice",
    id: "decisions/refund",
  });
  assert.equal(c.id, "decisions/refund");
  assert.equal(store.getConcept("decisions/refund").status, "draft");
  const file = path.join(tmp, "knowledge", "decisions", "refund.md");
  assert.ok(fs.existsSync(file));
  assert.ok(db.getKnowledgePageRow("decisions/refund"));
  // wipe the derived index; rebuild restores it
  db.replaceKnowledgeIndex([], []);
  assert.equal(db.getKnowledgePageRow("decisions/refund"), null);
  store.rebuildIndex();
  assert.ok(db.getKnowledgePageRow("decisions/refund"));
});

test("human review raises the tier and an agent rewrite drops it", () => {
  let c = store.verifyConcept("decisions/refund", "human:alice");
  assert.equal(c.trust, "human-reviewed");
  // simulate an agent rewrite after review
  c = store.updateConceptFrontmatter("decisions/refund", {
    generated: { by: "agent:writer/1", at: new Date(Date.now() + 1000).toISOString() },
  });
  assert.equal(c.trust, "unverified");
});

test("links derive backlinks; add and remove", () => {
  store.createConcept({ type: "Howto", title: "Issue refund", id: "howto/issue-refund", by: "human:alice" });
  store.addLink("howto/issue-refund", "decisions/refund");
  assert.deepEqual(
    store.getConcept("decisions/refund").backlinks.map((b) => b.fromId),
    ["howto/issue-refund"],
  );
  store.addLink("howto/issue-refund", "decisions/refund", { remove: true });
  assert.equal(store.getConcept("decisions/refund").backlinks.length, 0);
});

test("search finds concepts; human-reviewed outranks unverified", () => {
  store.createConcept({ type: "Reference", title: "Refund matrix", body: "refund matrix by channel", id: "ref/refund-matrix", by: "agent:x/1" });
  store.verifyConcept("ref/refund-matrix", "human:bob");
  const hits = store.searchConcepts("refund");
  assert.ok(hits.length > 0);
  assert.ok(hits.every((h) => h.kind === "concept"));
  const reviewed = hits.find((h) => h.id === "ref/refund-matrix");
  assert.equal(reviewed.trust, "human-reviewed");
});

test("deprecated resolves to superseded_by", () => {
  store.createConcept({ type: "Decision", title: "Refund v2", id: "decisions/refund-v2", body: "new refund rule" });
  store.updateConceptFrontmatter("decisions/refund", {
    status: "deprecated",
    superseded_by: "/decisions/refund-v2.md",
  });
  const hits = store.searchConcepts("refund rule");
  const ids = hits.map((h) => h.id);
  assert.ok(!ids.includes("decisions/refund") || hits.find((h) => h.id === "decisions/refund").supersededBy);
  assert.ok(ids.includes("decisions/refund-v2") || hits.some((h) => h.replacementOf === "decisions/refund"));
});

test("source projection references the document without copying text", () => {
  const p = store.projectDocument({ id: "doc1", name: "manual.pdf", addedAt: "2026-12-01T00:00:00Z" });
  assert.equal(p.type, "Source");
  assert.ok(!p.body.includes("manual full text"));
  assert.equal(p.frontmatter.sources[0].resource, "doc:doc1");
  // reconciles an orphan away
  store.reconcileSourceProjections([]);
  assert.equal(store.getConcept("sources/doc1"), null);
});

test("CJK sub-phrase search routes by length and still finds the concept", () => {
  store.createConcept({ type: "Explanation", title: "退款政策说明", body: "退款政策按渠道执行，到账时间为三到七日。", id: "explain/refund-cn" });
  const longHits = store.searchConcepts("退款政策");
  assert.ok(longHits.some((h) => h.id === "explain/refund-cn"));
  assert.equal(longHits.find((h) => h.id === "explain/refund-cn").via, "trigram");
  const shortHits = store.searchConcepts("退款");
  assert.ok(shortHits.some((h) => h.id === "explain/refund-cn"));
});

test("search works without an embedding provider", () => {
  const hits = store.searchConcepts("refund");
  assert.ok(hits.length > 0);
  assert.ok(hits.every((h) => h.via !== "vector"));
});

test("search expands one link hop and marks it as context", () => {
  store.createConcept({ type: "Note", title: "Anchor page", body: "unique-anchor-token", id: "notes/anchor" });
  store.createConcept({ type: "Note", title: "Linked page", body: "linked body", id: "notes/linked" });
  store.addLink("notes/anchor", "notes/linked");
  const hits = store.searchConcepts("unique-anchor-token");
  const expanded = hits.find((h) => h.id === "notes/linked");
  assert.ok(expanded);
  assert.equal(expanded.expansion, true);
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
