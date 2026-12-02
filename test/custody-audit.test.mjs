// Custody audit trail (customer-data-custody 2.4): an export is the whole
// account's memory, so who asked for what — and how it ended — must be on record.
// Retention apply already writes retention_audit; this proves both still fire.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import Database from "better-sqlite3";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "custody-audit-"));
fs.mkdirSync(path.join(root, "data", "resources-store", "files"), { recursive: true });
fs.writeFileSync(path.join(root, "data", "resources-store", "files", "a.txt"), "attachment");
const db = new Database(path.join(root, "data", "app.db"));
db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, workspace TEXT)`);
db.exec(`CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, seq INTEGER, created_at TEXT, blocks TEXT)`);
db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run("s1", "hello", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", "/ws");
db.prepare("INSERT INTO chat_messages (session_id, role, content, seq, created_at, blocks) VALUES (?,?,?,?,?,?)")
  .run("s1", "user", "你好", 1, "2026-11-02T00:00:00Z", null);

process.env.PLATFORM_DATA_DIR = path.join(root, "data");
process.env.CELL_ID = "cell-audit";
const { registerCustodyRoutes } = await import("../server/routes/custody.js");
const { readExportAudit } = await import("../server/custody-export.js");
const { readPolicy, writePolicy, planPrune, applyPrune, readAudit } = await import("../server/custody-retention.js");

function listen(requireAdmin) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { email: "admin@test" }; next(); });
  registerCustodyRoutes({ app, requireAdmin, db });
  const server = app.listen(0);
  return new Promise((resolve) => server.once("listening", () => resolve({
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
  })));
}

const admin = await listen(() => true);
// Refusals are decided NOT to be audited: a 403 produces no archive, so there is
// no data action to record; the refusal is visible in the request log.
const outsider = await listen((_req, res) => { res.status(403).json({ error: "Admin group required" }); return false; });

test("export writes an audit row with actor, scope and outcome", async () => {
  const started = await fetch(`${admin.base}/api/custody/export`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kinds: ["chat", "resources"], since: "2026-11-01T00:00:00Z", label: "audit-check" }),
  });
  assert.equal(started.status, 202);
  const { id } = await started.json();

  for (let i = 0; i < 60; i += 1) {
    const state = await (await fetch(`${admin.base}/api/custody/exports/${id}`)).json();
    if (state.status !== "running") break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const rows = readExportAudit(db);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.export_id, id);
  assert.equal(row.actor, "admin@test");
  assert.equal(row.status, "ready");
  assert.deepEqual(JSON.parse(row.kinds), ["chat", "resources"]);
  assert.equal(row.since, "2026-11-01T00:00:00Z");
  assert.equal(row.label, "audit-check");
  assert.ok(row.bytes > 0 && row.finished_at != null, "outcome and size recorded");
});

test("a non-admin export is refused and nothing is audited", async () => {
  const before = readExportAudit(db).length;
  const res = await fetch(`${outsider.base}/api/custody/export`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 403);
  assert.equal(readExportAudit(db).length, before, "no archive, no audit row");
});

test("retention apply still writes its audit row", () => {
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
  db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run("cron-job_1--r1", "old", old, old, "/ws");
  db.prepare("INSERT INTO chat_messages (session_id, role, content, seq, created_at) VALUES (?,?,?,?,?)").run("cron-job_1--r1", "user", "x", 1, old);
  writePolicy({ kind: "cron", windowDays: 7 }, db);
  const plan = planPrune(readPolicy(db), db);
  const res = applyPrune(plan, { actor: "admin@test", db });
  assert.equal(res.sessions, 1);
  const audit = readAudit(db);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor, "admin@test");
  assert.equal(audit[0].kind, "cron");
  assert.equal(audit[0].sessions, 1);
});

test.after(() => { admin.close(); outsider.close(); });
