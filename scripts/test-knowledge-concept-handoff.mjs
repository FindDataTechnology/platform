import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-handoff-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const db = await import("../db.js");
const store = await import("../knowledge-store.js");
const { expandDocRefs } = await import("../server/skills.js");

await db.initDb();

test("concept handoff expands to title + bounded snippet + read_page pointer", async () => {
  store.createConcept({
    type: "Decision",
    title: "退款政策",
    body: "七天内可退款。",
    by: "human:alice",
    id: "decisions/refund",
  });
  const out = await expandDocRefs({}, "@concept:decisions/refund 这条怎么理解？");
  assert.match(out, /退款政策/);
  assert.match(out, /decisions\/refund/);
  assert.match(out, /read_page/);
  assert.ok(!out.includes("@concept:decisions/refund"), "token must be replaced");
  assert.match(out, /这条怎么理解？/, "user text survives");
});

test("missing concept stays coherent and does not leak metadata", async () => {
  const out = await expandDocRefs({}, "@concept:notes/nope");
  assert.match(out, /unavailable/);
  assert.ok(!out.includes("@concept:notes/nope"));
});
