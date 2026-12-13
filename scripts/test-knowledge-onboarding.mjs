import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-onboarding-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const repo = path.join(tmp, "repo");
function put(rel, text) {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}
put("docs/adr/0001-refund.md", "# ADR 1\n\nUse refunds.\n");
put("docs/guide.md", "# Guide\n\nStep one.\n");
put("CONTEXT.md", "# Context\n\nWhy we exist.\n");
put("openspec/specs/alpha/spec.md", "# Alpha\n\nAlpha rules.\n");
put("openspec/specs/beta/spec.md", "# Beta\n\nBeta rules.\n");

const script = path.resolve("scripts/knowledge-import.mjs");
function runImport() {
  return spawnSync(process.execPath, [script, repo, path.join(tmp, "knowledge"), "--specs", "alpha"], {
    encoding: "utf8",
    env: { ...process.env },
  });
}

test("curated import selects docs, ADR, CONTEXT and only named specs", () => {
  const r = runImport();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const list = fs.readdirSync(path.join(tmp, "knowledge"), { recursive: true }).filter((f) => String(f).endsWith(".md"));
  const rels = list.map((f) => String(f).replaceAll(path.sep, "/"));
  assert.ok(rels.some((f) => f.includes("adr/0001-refund")));
  assert.ok(rels.some((f) => f.includes("guide")));
  assert.ok(rels.some((f) => f.endsWith("context.md")));
  assert.ok(rels.some((f) => f.includes("alpha")));
  assert.ok(!rels.some((f) => f.includes("beta")), "unlisted spec must not be imported");
  assert.match(r.stdout, /1 spec\(s\) selected, 1 spec\(s\) skipped/);
});

test("type mapping and provenance", () => {
  const all = fs.readFileSync(path.join(tmp, "knowledge", "index.md"), "utf8");
  assert.match(all, /### Decision/);
  assert.match(all, /### Howto/);
  assert.match(all, /### Explanation/);
  const adr = fs.readFileSync(path.join(tmp, "knowledge", "adr", "0001-refund.md"), "utf8");
  assert.match(adr, /type: Decision/);
  assert.match(adr, /resource: docs\/adr\/0001-refund.md/);
});

test("index map is deterministic and links every concept", () => {
  const map1 = fs.readFileSync(path.join(tmp, "knowledge", "index.md"), "utf8");
  const r = runImport();
  assert.equal(r.status, 0);
  const map2 = fs.readFileSync(path.join(tmp, "knowledge", "index.md"), "utf8");
  assert.equal(map1, map2);
  const links = map2.match(/^- \[/gm) || [];
  assert.ok(links.length >= 4);
});

test("import is idempotent and leaves sources unchanged", () => {
  const before = crypto.createHash("sha256").update(fs.readFileSync(path.join(repo, "docs/guide.md"))).digest("hex");
  const r = runImport();
  assert.equal(r.status, 0);
  assert.match(r.stdout, /0 imported/);
  const after = crypto.createHash("sha256").update(fs.readFileSync(path.join(repo, "docs/guide.md"))).digest("hex");
  assert.equal(before, after);
});

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
await db.initDb();

test("rename rewrites inbound links, anchors, and refuses collisions", () => {
  store.createConcept({ type: "Note", title: "A", body: "A body", id: "notes/a", by: "human:x" });
  store.createConcept({ type: "Note", title: "B", body: "B body", id: "notes/b", by: "human:x" });
  store.createConcept({ type: "Note", title: "C", body: "See [A](/notes/a.md#why).", id: "notes/c", by: "human:x" });
  const renamed = store.renameConcept("notes/a", "notes/a2");
  assert.equal(renamed.id, "notes/a2");
  assert.match(store.getConcept("notes/c").body, /\(\/notes\/a2\.md#why\)/);
  assert.deepEqual(store.getConcept("notes/a2").backlinks.map((b) => b.fromId), ["notes/c"]);
  assert.throws(() => store.renameConcept("notes/b", "notes/a2"), /already exists/);
});

test("rename can leave a deprecated stub that resolves", () => {
  store.renameConcept("notes/a2", "notes/a3", { keepStub: true });
  const stub = store.getConcept("notes/a2");
  assert.equal(stub.status, "deprecated");
  assert.equal(stub.supersededBy, "/notes/a3.md");
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
