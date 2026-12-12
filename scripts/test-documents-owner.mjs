#!/usr/bin/env node
// ── Documents are isolated per owner ───────────────────────────────────────
//
// fix-documents-owner-isolation. The documents table had no owner, so list /
// read / delete were global: on a shared single-process database one user
// could see and delete another's library.
//
// Run: node --test scripts/test-documents-owner.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "documents-owner-"));
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.DSH_HOME = path.join(TMP, "dsh");
delete process.env.CELL_USER_EMAIL;

const db = await import("../db.js");
const documents = await import("../documents.js");

const ALICE = "alice@x";
const BOB = "bob@x";

await db.initDb();

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const ids = {};
test("each owner adds its own document", async () => {
  ids.a = (await documents.addDocument({ type: "text", name: "alice.txt", content: "alice secret", owner: ALICE })).id;
  ids.b = (await documents.addDocument({ type: "text", name: "bob.txt", content: "bob secret", owner: BOB })).id;
  assert.ok(ids.a && ids.b);
});

test("list returns only the caller's documents", () => {
  assert.deepEqual(documents.listDocuments(ALICE).map((d) => d.id), [ids.a]);
  assert.deepEqual(documents.listDocuments(BOB).map((d) => d.id), [ids.b]);
  // Internal callers (init reconcile, knowledge projection) pass no owner and
  // still see the whole cell database.
  assert.equal(documents.listDocuments().length, 2);
});

test("read of another owner's document is null", async () => {
  assert.equal(await documents.getDocumentContent(ids.b, ALICE), null);
  assert.equal(await documents.getDocumentContent(ids.a, ALICE), "alice secret");
});

test("delete of another owner's document removes nothing", async () => {
  assert.equal(await documents.removeDocument(ids.b, ALICE), false);
  assert.equal(documents.listDocuments(BOB).length, 1, "bob's row survives alice's delete");
  assert.equal(await documents.removeDocument(ids.a, ALICE), true);
  assert.equal(documents.listDocuments(ALICE).length, 0);
});
