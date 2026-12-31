// scope-team-knowledge-boundary 5.1: the legacy-page migration is reversible
// and never widens visibility (it stamps an explicit space instead of leaving
// the page unowned). Byte-exactness matters: owner/type/body must survive.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { revertSpace, stampSpace } from "./migrate-knowledge-space.mjs";

test("stamps only unowned frontmatter pages, then reverts byte-exactly", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kn-space-"));
  const legacy = "---\ntype: Note\nowner: human:alice\ntitle: Old\n---\n\nbody\n";
  const owned = "---\ntype: Note\nproject: team-a\nowner: human:bob\n---\n\nbody\n";
  const loose = "no frontmatter here\n";
  fs.writeFileSync(path.join(dir, "legacy.md"), legacy);
  fs.writeFileSync(path.join(dir, "owned.md"), owned);
  fs.writeFileSync(path.join(dir, "loose.md"), loose);
  fs.writeFileSync(path.join(dir, "index.md"), "---\ntype: Index\n---\n");

  const dry = stampSpace({ dir, space: "account-default" });
  assert.deepEqual(dry.files, ["legacy.md"], "dry run reports without writing");
  assert.equal(fs.readFileSync(path.join(dir, "legacy.md"), "utf8"), legacy);

  const applied = stampSpace({ dir, space: "account-default", apply: true });
  assert.deepEqual(applied.files, ["legacy.md"]);
  const stamped = fs.readFileSync(path.join(dir, "legacy.md"), "utf8");
  assert.ok(stamped.startsWith('---\nproject: "account-default"\n'), "space is stamped first");
  assert.ok(stamped.includes("owner: human:alice"), "owner survives");
  assert.equal(fs.readFileSync(path.join(dir, "owned.md"), "utf8"), owned, "already-owned page untouched");
  assert.equal(fs.readFileSync(path.join(dir, "loose.md"), "utf8"), loose, "frontmatter-less file untouched");
  assert.equal(fs.readFileSync(path.join(dir, "index.md"), "utf8"), "---\ntype: Index\n---\n", "index.md untouched");

  const revert = revertSpace({ dir, apply: true });
  assert.deepEqual(revert.files, ["legacy.md"]);
  assert.equal(fs.readFileSync(path.join(dir, "legacy.md"), "utf8"), legacy, "revert is byte-exact");
});
