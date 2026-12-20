// Knowledge authoring ops (openspec: knowledge-authoring-ops).
//
// Contracts under test: the bulk endpoint reports every item and keeps going
// after a bad id; the metrics endpoint counts trust/status, review latency,
// search citation rate, failed attestations, and own-vs-shared from the bundle.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-ops-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
process.env.KNOWLEDGE_SHARED_DIR = path.join(tmp, "shared");
// knowledge-standalone-deploy 2.1: in-process mount is off by default; this suite
// tests the in-process routes, so it MUST open the migration-window switch.
process.env.PLATFORM_KNOWLEDGE_INPROC = "1";

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const { knowledgeMetrics } = await import("../knowledge-metrics.js");
const { registerKnowledgeRoutes } = await import("../server/routes/knowledge.js");
await db.initDb();

const app = express();
app.use(express.json());
registerKnowledgeRoutes({ app });
const server = app.listen(0);
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function postBulk(body) {
  const res = await fetch(`${base}/api/knowledge/bulk`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test("metrics count pages, review latency, citations, attestations, and shared copies", async () => {
  const shared = process.env.KNOWLEDGE_SHARED_DIR;
  fs.mkdirSync(path.join(shared, "team"), { recursive: true });
  fs.writeFileSync(
    path.join(shared, "team", "shared-note.md"),
    "---\ntype: Note\ntitle: Shared note\nstatus: stable\nvisibility: team\ngenerated:\n  by: agent:writer/1\n  at: 2026-11-01T00:00:00.000Z\n---\nshared body\n",
  );

  const reviewed = store.createConcept({ id: "ops/reviewed", type: "Note", title: "Reviewed", by: "agent:w/1" });
  store.updateConceptFrontmatter(reviewed.id, {
    generated: { by: "agent:w/1", at: "2026-11-01T00:00:00.000Z" },
  });
  store.verifyConcept(reviewed.id, "human:alice");
  store.createConcept({ id: "ops/stable", type: "Note", title: "Stable", by: "agent:w/1" });
  store.updateConceptFrontmatter("ops/stable", { status: "stable" });
  store.createConcept({ id: "ops/old", type: "Note", title: "Old", by: "agent:w/1" });
  store.updateConceptFrontmatter("ops/old", { status: "deprecated" });

  db.recordKnowledgeSearch({ query: "miss", conceptHits: 0 });
  db.recordKnowledgeSearch({ query: "hit", conceptHits: 2 });
  db.recordKnowledgeAttestation({ conceptId: "ops/stable", verdict: "failed", computedAt: "2026-12-01T00:00:00.000Z" });

  const metrics = knowledgeMetrics();
  assert.deepEqual(
    { total: metrics.pages.total, own: metrics.pages.own, shared: metrics.pages.shared },
    { total: 4, own: 3, shared: 1 },
  );
  assert.equal(metrics.pages.byTrust["human-reviewed"], 1);
  assert.equal(metrics.pages.byTrust.unverified, 3);
  assert.deepEqual(metrics.pages.byStatus, { draft: 1, stable: 2, deprecated: 1 });
  assert.equal(metrics.review.reviewed, 1);
  assert.equal(metrics.review.unreviewed, 2);
  assert.equal(metrics.review.latency.samples, 1);
  assert.ok(metrics.review.latency.averageHours > 0);
  assert.deepEqual(metrics.search, { total: 2, withConceptHits: 1, citationRate: 0.5 });
  assert.equal(metrics.attestations.failedRuns, 1);
  assert.equal(metrics.attestations.latestByVerdict.failed, 1);

  const res = await fetch(`${base}/api/knowledge/metrics`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).search.citationRate, 0.5);
});

test("bulk status applies per item and reports the missing id without aborting", async () => {
  const { status, body } = await postBulk({
    ids: ["ops/reviewed", "ops/missing", "ops/stable"],
    action: "status",
    status: "draft",
  });
  assert.equal(status, 200);
  assert.equal(body.total, 3);
  assert.equal(body.succeeded, 2);
  assert.equal(body.failed, 1);
  assert.deepEqual(
    body.results.map((r) => [r.id, r.ok, r.error || null]),
    [
      ["ops/reviewed", true, null],
      ["ops/missing", false, "concept does not exist"],
      ["ops/stable", true, null],
    ],
  );
  assert.equal(store.getConcept("ops/reviewed").status, "draft");
  assert.equal(store.getConcept("ops/stable").status, "draft");
});

test("bulk tags replaces the tag list for every valid id", async () => {
  const { body } = await postBulk({
    ids: ["ops/reviewed", "ops/stable"],
    action: "tags",
    tags: [" ops ", "reviewed", ""],
  });
  assert.equal(body.succeeded, 2);
  assert.deepEqual(store.getConcept("ops/reviewed").tags, ["ops", "reviewed"]);
});

test("bulk review appends a human event and raises the trust tier", async () => {
  const { body } = await postBulk({ ids: ["ops/stable"], action: "review" });
  assert.equal(body.succeeded, 1);
  assert.equal(store.getConcept("ops/stable").trust, "human-reviewed");
  assert.match(store.getConcept("ops/stable").verifiedBy, /^human:/);
});

test("bulk publish reports unchanged on the second run and writes the shared copy", async () => {
  const first = await postBulk({ ids: ["ops/reviewed"], action: "publish" });
  assert.equal(first.body.succeeded, 1);
  assert.equal(first.body.results[0].published, true);
  assert.ok(fs.existsSync(path.join(process.env.KNOWLEDGE_SHARED_DIR, "ops", "reviewed.md")));

  const second = await postBulk({ ids: ["ops/reviewed"], action: "publish" });
  assert.equal(second.body.results[0].unchanged, true);
});

test("invalid action and invalid status are refused at the door", async () => {
  const action = await postBulk({ ids: ["ops/reviewed"], action: "delete" });
  assert.equal(action.status, 400);
  assert.match(action.body.error, /unknown bulk action/);

  const status = await postBulk({ ids: ["ops/reviewed"], action: "status", status: "archived" });
  assert.equal(status.status, 400);
  assert.match(status.body.error, /status must be one of/);
});

test.after(() => {
  server.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
