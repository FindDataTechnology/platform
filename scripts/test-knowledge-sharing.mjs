import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-sharing-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
process.env.KNOWLEDGE_SHARED_DIR = path.join(tmp, "shared");
// fd-knowledge 0.1.4 的 resolveInside 对 root 做 realpathSync——目录必须先存在
// （CI 装 0.1.4 抛 invalid shared path；本地 0.1.3 无此校验恒绿）。
fs.mkdirSync(process.env.KNOWLEDGE_SHARED_DIR, { recursive: true });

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
    body: "shared body " + id,
  });
}

test("private concepts are not in the shared bundle until published", () => {
  own("notes/private");
  assert.equal(store.listSharedConcepts().length, 0);
  assert.equal(store.getSharedConcept("notes/private"), null);
});

test("publish copies with team visibility and provenance, own file untouched", () => {
  const before = fs.readFileSync(path.join(tmp, "knowledge", "notes/private.md"), "utf8");
  const r = store.publishConcept("notes/private", { by: "alice@example.com" });
  assert.equal(r.visibility, "team");
  assert.equal(r.scope, "team");
  assert.ok(r.frontmatter.sources.some((s) => s.resource === "knowledge:alice@example.com/notes/private"));
  assert.equal(fs.readFileSync(path.join(tmp, "knowledge", "notes/private.md"), "utf8"), before);
  assert.ok(fs.existsSync(path.join(tmp, "shared", "notes/private.md")));
});

test("republish is idempotent", () => {
  const before = fs.readFileSync(path.join(tmp, "shared", "notes/private.md"), "utf8");
  const again = store.publishConcept("notes/private", { by: "alice@example.com" });
  assert.equal(again.unchanged, true);
  assert.equal(fs.readFileSync(path.join(tmp, "shared", "notes/private.md"), "utf8"), before);
});

test("list merges team-only pages; own wins on collision; search labels team", () => {
  fs.mkdirSync(path.join(tmp, "shared", "team"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "shared", "team", "only.md"),
    "---\ntype: Note\ntitle: Team only\ndescription: x\nstatus: stable\nvisibility: team\ngenerated: { by: \"human:bob\", at: \"2026-12-01T00:00:00Z\" }\n---\nteam-only-marker\n",
  );
  own("notes/other");
  store.publishConcept("notes/other", { by: "alice@example.com" });
  const all = store.listAllConcepts({ includeBody: false });
  assert.equal(all.filter((c) => c.id === "notes/other").length, 1);
  assert.equal(all.find((c) => c.id === "notes/other").scope, "own");
  assert.equal(all.find((c) => c.id === "team/only").scope, "team");
  const hits = store.searchConcepts("team-only-marker");
  assert.ok(hits.some((h) => h.scope === "team" && h.id === "team/only"));
});

test("unpublish removes only the shared copy", () => {
  const ownPath = path.join(tmp, "knowledge", "notes/private.md");
  assert.ok(fs.existsSync(ownPath));
  assert.equal(store.unpublishConcept("notes/private"), true);
  assert.equal(fs.existsSync(path.join(tmp, "shared", "notes/private.md")), false);
  assert.ok(fs.existsSync(ownPath));
  assert.equal(store.unpublishConcept("notes/private"), false);
});

test("publish refuses traversal ids", () => {
  own("notes/safe");
  assert.throws(() => store.publishConcept("../../outside", { by: "alice" }), /invalid shared path/);
  assert.equal(fs.existsSync(path.join(tmp, "outside.md")), false);
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
