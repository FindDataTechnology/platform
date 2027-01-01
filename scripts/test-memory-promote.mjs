import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "memory-promote-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const { promoteMemoryPage, PromotionNotFound } = await import("../memory-promote.js");
const { lintBundle } = await import("../knowledge-lint.js");
await db.initDb();

const cfg = { url: "http://memory.invalid" };
const token = "fake";

function reader(pages) {
  return async ({ path }) => {
    const p = pages[path];
    if (!p) throw new PromotionNotFound("not_found");
    return p;
  };
}

test("promotes a memory note as a draft with provenance", async () => {
  const readPage = reader({ "proj/notes/refund.md": { frontmatter: { type: "note", title: "Refund rule" }, body: "Refund within 7 days." } });
  const r = await promoteMemoryPage({ cfg, token, path: "proj/notes/refund.md", readPage });
  assert.equal(r.created, true);
  assert.equal(r.type, "Note");
  assert.equal(r.status, "draft");
  assert.equal(r.trust, "unverified");
  assert.match(r.body, /Refund within 7 days\./);
  assert.match(r.body, /来源：memory:proj\/notes\/refund\.md/);
  assert.equal(r.frontmatter.sources[0].resource, "memory:proj/notes/refund.md");
});

test("promotion is idempotent and updates in place on change", async () => {
  const pages = { "proj/notes/refund.md": { frontmatter: { type: "note", title: "Refund rule" }, body: "Refund within 7 days." } };
  const first = await promoteMemoryPage({ cfg, token, path: "proj/notes/refund.md", readPage: reader(pages) });
  const file = path.join(tmp, "knowledge", `${first.id}.md`);
  const beforeBytes = fs.readFileSync(file, "utf8");
  const second = await promoteMemoryPage({ cfg, token, path: "proj/notes/refund.md", readPage: reader(pages) });
  assert.equal(second.created, false);
  assert.equal(second.id, first.id);
  assert.equal(fs.readFileSync(file, "utf8"), beforeBytes);

  pages["proj/notes/refund.md"].body = "Refund within 14 days.";
  const third = await promoteMemoryPage({ cfg, token, path: "proj/notes/refund.md", readPage: reader(pages) });
  assert.equal(third.id, first.id);
  assert.match(third.body, /14 days/);
  assert.notEqual(third.generatedAt, first.generatedAt);
  const all = fs.readdirSync(path.join(tmp, "knowledge", "memory"));
  assert.equal(all.length, 1);
});

test("facts map to Reference", async () => {
  const readPage = reader({ "proj/facts/rate.md": { frontmatter: { type: "fact", title: "Rate" }, body: "Rate is 3%." } });
  const r = await promoteMemoryPage({ cfg, token, path: "proj/facts/rate.md", readPage });
  assert.equal(r.type, "Reference");
});

test("missing or unreadable memory writes nothing", async () => {
  const before = store.listConcepts({ includeBody: false }).length;
  await assert.rejects(
    () => promoteMemoryPage({ cfg, token, path: "proj/notes/missing.md", readPage: reader({}) }),
    (e) => e instanceof PromotionNotFound,
  );
  assert.equal(store.listConcepts({ includeBody: false }).length, before);
});

test("promoted concept enters the review queue", async () => {
  const lint = lintBundle(path.join(tmp, "knowledge"), { reviewAgeDays: 0 });
  const rules = lint.diagnostics.map((d) => d.ruleId);
  assert.ok(rules.includes("unreviewed-agent-page"));
});
