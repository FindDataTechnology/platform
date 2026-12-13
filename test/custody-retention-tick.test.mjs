// Regression for customer-data-custody 6.3: a brand-new space configures
// nothing and runs the scheduled retention tick — it must lose nothing, on the
// first tick and on any tick after (no-op is idempotent).
//
// Isolated DB_PATH / SESSIONS_STORE_DIR so it never touches the real store; the
// imports are dynamic because paths.js resolves DB_PATH at module load time.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "custody-tick-"));
const sessionsDir = path.join(tmpRoot, "sessions-store");
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.SESSIONS_STORE_DIR = sessionsDir;
delete process.env.CHAT_RETENTION_DAYS;
fs.mkdirSync(sessionsDir, { recursive: true });

const db = await import("../db.js");
await db.initDb();
const retention = await import("../server/chat-retention.js");
const custody = await import("../server/custody-retention.js");

const DAY = 86_400_000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
let seq = 0;

// Old enough that any auto-pruning window (even the retired 90-day default)
// would delete it — so surviving means "retention held back", not "nothing aged".
function seed(id) {
  const updated = ago(400);
  db.upsertSession(id, id, updated, updated);
  db.appendMessage(id, "user", "hello", updated);
  db.appendMessage(id, "assistant", "hi", updated);
  if (id.startsWith("cron-job")) {
    fs.writeFileSync(path.join(sessionsDir, `${id}.jsonl`), '{"role":"user"}\n');
  }
  return id;
}

const counts = () => ({
  sessions: db.getDb().prepare("SELECT COUNT(*) AS n FROM chat_sessions").get().n,
  messages: db.getDb().prepare("SELECT COUNT(*) AS n FROM chat_messages").get().n,
  transcripts: fs.readdirSync(sessionsDir).length,
});

test("a fresh unconfigured space survives the retention tick untouched", async () => {
  const ids = [seed("cron-job_fresh--r1"), seed("bot-fresh-1"), seed("d1da519d-fresh")];
  // A customer resource (attachment / 成果) beside the store, which retention
  // must not touch either.
  const resource = path.join(tmpRoot, "workspace-resource.txt");
  fs.writeFileSync(resource, "customer data");
  const before = counts();

  // Unset CHAT_RETENTION_DAYS = policy mode, and the tick is exactly what the
  // daily timer runs.
  assert.equal(retention.resolveRetentionDays({}), null);
  const first = await retention.retentionTick();
  const second = await retention.retentionTick();

  assert.equal(first.days, null, "unset CHAT_RETENTION_DAYS must mean policy mode");
  assert.equal(first.removed, 0);
  assert.equal(second.removed, 0, "a later tick is a no-op, not a delayed delete");
  assert.deepEqual(counts(), before, "sessions, messages and transcript files unchanged");
  for (const id of ids) {
    assert.ok(db.sessionExists(id), `${id} still exists`);
    assert.equal(db.getChatMessages(id).length, 2, `${id} kept its messages`);
  }
  assert.ok(fs.existsSync(resource), "resource file untouched");
  assert.equal(custody.readAudit(db.getDb()).length, 0, "nothing deleted => no audit row");
});

test("contrast: an explicit window still prunes (retention is actually wired)", async () => {
  const doomed = seed(`legacy-old-chat-${seq++}`);
  process.env.CHAT_RETENTION_DAYS = "90";
  try {
    const r = await retention.retentionTick();
    assert.equal(r.days, 90);
    assert.ok(r.removed >= 1, "explicit 90-day window still deletes old sessions");
    assert.equal(db.sessionExists(doomed), false);
  } finally {
    delete process.env.CHAT_RETENTION_DAYS;
  }
});
