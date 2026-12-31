import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-digest-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const { lintBundle } = await import("../knowledge-lint.js");
const { computeDigest, runDigest, formatDigest, digestStatus } = await import("../knowledge-digest.js");
await db.initDb();

const DAY = 86_400_000;
const old = new Date(Date.now() - 30 * DAY).toISOString();

test("review-age flags old unverified agent pages, not reviewed ones", () => {
  store.writeConcept({
    id: "notes/old-agent",
    frontmatter: { type: "Note", title: "Old agent", description: "x", generated: { by: "agent:x/1", at: old } },
    body: "body",
  });
  store.writeConcept({
    id: "notes/old-human",
    frontmatter: {
      type: "Note",
      title: "Old human",
      description: "x",
      generated: { by: "agent:x/1", at: old },
      verified: { by: "human:alice", at: new Date().toISOString() },
    },
    body: "body",
  });
  const lint = lintBundle(path.join(tmp, "knowledge"), { reviewAgeDays: 14 });
  const debt = lint.reviewDebt.map((r) => r.rel);
  assert.ok(debt.includes("notes/old-agent.md"));
  assert.ok(!debt.includes("notes/old-human.md"));
  assert.ok(lint.diagnostics.some((d) => d.ruleId === "review-age" && d.rel === "notes/old-agent.md"));
});

test("digest counts and new-since-last-successful baseline", () => {
  const past = new Date(Date.now() - 3600_000);
  for (const rel of ["notes/old-agent.md", "notes/old-human.md"]) {
    const abs = path.join(tmp, "knowledge", rel);
    fs.utimesSync(abs, past, past);
  }
  db.recordKnowledgeDigest({ ranAt: new Date().toISOString(), ok: true, delivered: true, summary: {} });
  const first = computeDigest({ now: Date.now(), reviewAgeDays: 14 });
  assert.equal(first.total, 2);
  assert.ok(first.reviewDebt.length >= 1);

  const future = Date.now() + 5000;
  const abs = path.join(tmp, "knowledge", "notes", "fresh.md");
  fs.writeFileSync(abs, "---\ntype: Note\ntitle: Fresh\ndescription: x\ngenerated: { by: \"human:alice\", at: \"2026-12-01T00:00:00Z\" }\n---\nfresh\n");
  fs.utimesSync(abs, new Date(future), new Date(future));
  const second = computeDigest({ now: future, reviewAgeDays: 14 });
  assert.deepEqual(second.newOrChanged, ["notes/fresh"]);
});

test("failed runs do not move the baseline", () => {
  const before = db.lastSuccessfulKnowledgeDigest();
  db.recordKnowledgeDigest({ ranAt: new Date().toISOString(), ok: false, delivered: false });
  const after = db.lastSuccessfulKnowledgeDigest();
  assert.equal(after.ranAt, before.ranAt);
});

test("overlap guard skips a second run", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const first = runDigest({ deliverFn: async () => { await gate; return { delivered: true }; } });
  const second = await runDigest({ deliverFn: async () => ({ delivered: true }) });
  assert.equal(second.skipped, true);
  release();
  const done = await first;
  assert.equal(done.skipped, false);
});

test("delivery failure is degraded, not success", async () => {
  // A distinct, later `now` so this row is unambiguously the newest: the
  // preceding tests write rows via the default Date.now(), and two back-to-back
  // runs land in the same millisecond → identical ran_at strings → ORDER BY
  // ran_at DESC can't order the tie, so ledger[0] could be the neighbour's
  // delivered:true row (flaked in CI, not locally). +1h makes it strictly latest.
  const r = await runDigest({ now: Date.now() + 3_600_000, deliverFn: async () => ({ delivered: false, reason: "no_webhook" }) });
  assert.equal(r.delivery.delivered, false);
  const ledger = db.listKnowledgeDigests(20);
  const latest = ledger[0];
  assert.equal(latest.delivered, 0);
  assert.equal(latest.ok, 1);
});

test("digest text is human-readable", () => {
  const d = computeDigest({ now: Date.now(), reviewAgeDays: 14 });
  const text = formatDigest(d);
  assert.match(text, /知识库周报/);
  assert.match(text, /待审超期/);
  assert.equal(typeof digestStatus().webhookConfigured, "boolean");
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
