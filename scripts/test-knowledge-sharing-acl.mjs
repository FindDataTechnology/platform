import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-sharing-acl-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
process.env.KNOWLEDGE_SHARED_DIR = path.join(tmp, "shared");
// fd-knowledge 0.1.4 的 resolveInside 对 root 做 realpathSync——目录必须先存在
// （CI 装 0.1.4 抛 invalid shared path；本地 0.1.3 无此校验恒绿）。
fs.mkdirSync(process.env.KNOWLEDGE_SHARED_DIR, { recursive: true });
delete process.env.KNOWLEDGE_DEFAULT_AUDIENCE;

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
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
      ...extra,
    },
    body: "acl marker " + id,
  });
}

test("publish materializes audience and members read the scoped copy", () => {
  own("notes/legal", { audience: "legal" });
  const r = store.publishConcept("notes/legal", { by: "alice@example.com", groups: ["legal"] });
  assert.equal(r.visibility, "team");
  assert.equal(r.audience, "legal");
  assert.equal(r.frontmatter.audience, "legal");

  assert.ok(store.getSharedConcept("notes/legal", { groups: ["legal"] }));
  assert.equal(store.getSharedConcept("notes/legal", { groups: ["sales"] }), null);
});

test("non-member list/read/search treat the scoped page as not found", () => {
  // Another cell has the shared bundle but not the owner's bundle.
  store.deleteConcept("notes/legal");
  assert.ok(store.listSharedConcepts({ groups: ["legal"] }).some((c) => c.id === "notes/legal"));
  assert.equal(store.listSharedConcepts({ groups: ["sales"] }).some((c) => c.id === "notes/legal"), false);
  assert.equal(store.listAllConcepts({ groups: ["sales"] }).some((c) => c.id === "notes/legal"), false);
  assert.equal(store.getConcept("notes/legal", { groups: ["sales"] }), null);
  assert.equal(
    store.searchConcepts("acl marker", { groups: ["sales"] }).some((h) => h.id === "notes/legal"),
    false,
  );
  assert.ok(
    store.searchConcepts("acl marker", { groups: ["legal"] }).some((h) => h.id === "notes/legal"),
  );
});

test("platform admin reads across audiences; trusted callers keep v1 access", () => {
  assert.ok(store.getConcept("notes/legal", { groups: ["platform"] }));
  assert.ok(store.getConcept("notes/legal"));
});

test("open (team) audience stays visible to everyone", () => {
  own("notes/open");
  const r = store.publishConcept("notes/open", { by: "alice@example.com", groups: ["sales"] });
  assert.equal(r.audience, "team");
  store.deleteConcept("notes/open"); // read as another cell (shared copy only)
  assert.ok(store.getConcept("notes/open", { groups: ["sales"] }));
  assert.ok(store.getConcept("notes/open", { groups: [] }));
});

test("non-authorized publish is refused and writes nothing", () => {
  own("notes/secret", { audience: "legal" });
  assert.throws(
    () => store.publishConcept("notes/secret", { by: "bob@example.com", groups: ["sales"] }),
    /publish_not_authorized/,
  );
  assert.equal(fs.existsSync(path.join(tmp, "shared", "notes/secret.md")), false);
});

test("platform admin may publish into any audience", () => {
  const r = store.publishConcept("notes/secret", { by: "admin@example.com", groups: ["platform"] });
  assert.equal(r.published, true);
  assert.equal(r.audience, "legal");
});

test("audience inherits KNOWLEDGE_DEFAULT_AUDIENCE and scopes publish", () => {
  process.env.KNOWLEDGE_DEFAULT_AUDIENCE = "eng";
  try {
    own("notes/inherits");
    assert.equal(store.audienceOf({}), "eng");
    assert.throws(
      () => store.publishConcept("notes/inherits", { by: "bob@example.com", groups: ["sales"] }),
      /publish_not_authorized/,
    );
    const r = store.publishConcept("notes/inherits", { by: "eve@example.com", groups: ["eng"] });
    assert.equal(r.audience, "eng");
    store.deleteConcept("notes/inherits"); // read as another cell (shared copy only)
    assert.equal(store.getConcept("notes/inherits", { groups: ["sales"] }), null);
    assert.ok(store.getConcept("notes/inherits", { groups: ["eng"] }));
  } finally {
    delete process.env.KNOWLEDGE_DEFAULT_AUDIENCE;
  }
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
