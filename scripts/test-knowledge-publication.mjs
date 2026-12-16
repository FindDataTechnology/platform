// Public read-only publication (openspec: knowledge-publication).
//
// Covers the three requirements at the store boundary the route reads from:
// only explicitly published concepts appear; the projection carries no
// provenance/ACL internals; unpublished and non-public concepts are absent.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-publication-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
process.env.KNOWLEDGE_SHARED_DIR = path.join(tmp, "shared");
// fd-knowledge 0.1.4 的 resolveInside 对 root 做 realpathSync——目录必须先存在
// （CI 装 0.1.4 抛 invalid shared path；本地 0.1.3 无此校验恒绿）。
fs.mkdirSync(process.env.KNOWLEDGE_SHARED_DIR, { recursive: true });
process.env.KNOWLEDGE_PUBLIC_DIR = path.join(tmp, "public");
delete process.env.KNOWLEDGE_DEFAULT_AUDIENCE;

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const publication = await import("../knowledge-publication.js");
await db.initDb();

function own(id, extra = {}) {
  return store.writeConcept({
    id,
    frontmatter: {
      type: "Note",
      title: id,
      description: "x",
      status: "stable",
      generated: { by: "human:alice", at: new Date().toISOString() },
      verified: [{ by: "human:bob", at: new Date().toISOString() }],
      sources: [{ id: "doc:1", resource: "doc:1", title: "secret provenance" }],
      ...extra,
    },
    body: "public marker " + id,
  });
}

test("only explicitly published concepts appear in the public projection", () => {
  own("notes/open");
  own("notes/legal", { audience: "legal" });
  own("notes/never-shared");

  // Shared with the team, but NOT explicitly published for the public.
  store.publishConcept("notes/open", { by: "alice@example.com", groups: ["sales"] });
  store.publishConcept("notes/legal", { by: "alice@example.com", groups: ["legal"] });

  assert.equal(store.getPublicProjection("notes/open"), null);
  assert.equal(store.getPublicProjection("notes/legal"), null);

  store.publishPublicConcept("notes/open", { groups: ["sales"] });

  const ids = store.listPublicProjections().map((p) => p.id);
  assert.deepEqual(ids, ["notes/open"]);
  assert.equal(store.getPublicProjection("notes/legal"), null, "shared ≠ public");
  assert.equal(store.getPublicProjection("notes/never-shared"), null);
});

test("the public projection strips provenance and ACL internals", () => {
  const page = store.getPublicProjection("notes/open");
  // `artifacts` (2026-12-17 knowledge-artifacts): a bare reference list the
  // anonymous artifact route admits — it carries sha256/name/mime/bytes only,
  // never provenance. Every ACL field below must still be absent.
  assert.deepEqual(Object.keys(page).sort(), ["artifacts", "body", "description", "id", "status", "title", "type"]);
  const raw = JSON.stringify(page);
  for (const field of ["sources", "generated", "verified", "audience", "visibility", "secret provenance"]) {
    assert.equal(raw.includes(field), false, `${field} leaked: ${raw}`);
  }
  assert.equal(page.body, "public marker notes/open");
});

test("publishing publicly leaves the owner and team copies byte-unchanged", () => {
  const ownFile = path.join(tmp, "knowledge", "notes", "open.md");
  const sharedFile = path.join(tmp, "shared", "notes", "open.md");
  const ownBefore = fs.readFileSync(ownFile, "utf8");
  const sharedBefore = fs.readFileSync(sharedFile, "utf8");
  store.publishPublicConcept("notes/open", { groups: ["sales"] });
  assert.equal(fs.readFileSync(ownFile, "utf8"), ownBefore);
  assert.equal(fs.readFileSync(sharedFile, "utf8"), sharedBefore);
});

test("public publish follows the audience rule", () => {
  assert.throws(
    () => store.publishPublicConcept("notes/legal", { groups: ["sales"] }),
    /publish_not_authorized/,
  );
  assert.equal(store.getPublicProjection("notes/legal"), null);
  const projection = store.publishPublicConcept("notes/legal", { groups: ["legal"] });
  assert.equal(projection.id, "notes/legal");
  assert.equal(store.getPublicProjection("notes/legal").audience, undefined);
});

test("public publish is refused for unknown / escaping ids", () => {
  assert.throws(() => store.publishPublicConcept("notes/missing", { groups: ["platform"] }), /does not exist/);
  assert.throws(() => store.publishPublicConcept("../../outside", { groups: ["platform"] }), /does not exist/);
  assert.equal(fs.existsSync(path.join(tmp, "outside.json")), false);
});

test("unpublish removes the public copy only", () => {
  assert.equal(store.unpublishPublicConcept("notes/open"), true);
  assert.equal(store.getPublicProjection("notes/open"), null);
  assert.ok(fs.existsSync(path.join(tmp, "knowledge", "notes", "open.md")));
  assert.ok(fs.existsSync(path.join(tmp, "shared", "notes", "open.md")));
});

test("publication is disabled when no public dir is configured", () => {
  delete process.env.KNOWLEDGE_PUBLIC_DIR;
  try {
    assert.equal(publication.publicationEnabled(), false);
    assert.deepEqual(publication.listPublicProjections(), []);
    assert.equal(publication.getPublicProjection("notes/legal"), null);
    assert.throws(
      () => store.publishPublicConcept("notes/legal", { groups: ["platform"] }),
      /publication_disabled/,
    );
  } finally {
    process.env.KNOWLEDGE_PUBLIC_DIR = path.join(tmp, "public");
  }
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
