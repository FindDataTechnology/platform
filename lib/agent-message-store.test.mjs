// ── agent message store contract (openspec: facet-agent-comm 1.2) ──────────
// Temp-dir better-sqlite3 fixtures — never the real ledger.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { createEnvelope, AgentMessageError } from "./agent-message.js";
import {
  openAgentMessageDb,
  createAgentMessageStore,
  collectStewardInbox,
  renderRoleInboxPrompt,
  resetAgentMessageDbCache,
  withPublicSearchPath,
} from "./agent-message-store.js";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "agent-msg-store-"));
test.after(() => {
  resetAgentMessageDbCache();
  fs.rmSync(TMP, { recursive: true, force: true });
});

let n = 0;
function freshStore() {
  n += 1;
  const file = path.join(TMP, `messages-${n}.db`);
  const { db, backend, target } = openAgentMessageDb({ sqlitePath: file });
  const store = createAgentMessageStore(db);
  store.ensureSchema();
  return { store, db, file, backend, target };
}

function env(over = {}) {
  return createEnvelope(
    {
      from: "role:tide-worker",
      to: "role:tide-steward",
      form: "request",
      title: "旧 sqlite 影子台账 vs PG 真台账",
      refs: ["task:bl-x--merge", "change:foo"],
      ...over,
    },
    { now: over.now ?? 1_000_000 },
  );
}

test("openAgentMessageDb({sqlitePath}) is the sqlite backend and makes a real file", () => {
  const { store, file, backend } = freshStore();
  assert.equal(backend, "sqlite");
  assert.ok(fs.existsSync(file));
  assert.ok(store);
  assert.equal(typeof store.insert, "function");
});

test("insert round-trips the full envelope", () => {
  const { store } = freshStore();
  const e = env();
  const r = store.insert(e);
  assert.equal(r.created, true);
  assert.equal(r.merged, false);
  const got = store.getById(e.id);
  assert.equal(got.id, e.id);
  assert.deepEqual(got.from, { kind: "role", id: "tide-worker" });
  assert.deepEqual(got.to, { kind: "role", id: "tide-steward" });
  assert.deepEqual(got.refs, ["task:bl-x--merge", "change:foo"]);
  assert.equal(got.state, "open");
  assert.equal(got.occurrences, 1);
  assert.equal(got.dueAt, e.dueAt);
});

test("same dedupeKey merges: 3 inserts → 1 row, occurrences=3, later ones merged:true", () => {
  const { store } = freshStore();
  const key = "tide-blocker:ledger:fp_abc123";
  const a = store.insert(env({ dedupeKey: key }));
  const b = store.insert(env({ dedupeKey: key, now: 2_000_000 }));
  const c = store.insert(env({ dedupeKey: key, now: 3_000_000 }));
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.merged, true);
  assert.equal(c.merged, true);
  assert.equal(c.message.id, a.message.id);
  assert.equal(c.message.occurrences, 3);
  assert.equal(store.listAll({}).length, 1);
  assert.ok(c.message.lastSeenAt >= 2_000_000);
});

test("resolved dedupeKey frees the key: a regression opens a NEW row", () => {
  const { store } = freshStore();
  const key = "tide-blocker:ledger:fp_abc123";
  const first = store.insert(env({ dedupeKey: key }));
  store.transition(first.message.id, "resolved", { now: 1_500_000, by: "role:tide-steward", note: "fixed" });
  const again = store.insert(env({ dedupeKey: key, now: 2_000_000 }));
  assert.equal(again.created, true);
  assert.notEqual(again.message.id, first.message.id);
  assert.equal(store.listAll({}).length, 2);
  assert.equal(store.getById(first.message.id).state, "resolved");
});

test("transition uses the pure state machine: legal writes persist, illegal leaves the row untouched", () => {
  const { store } = freshStore();
  const e = env();
  store.insert(e);
  const acked = store.transition(e.id, "acked", { now: 1_100_000, by: "role:tide-steward" });
  assert.equal(acked.state, "acked");
  assert.equal(acked.ackedAt, 1_100_000);
  assert.equal(acked.ackedBy, "role:tide-steward");

  assert.throws(
    () => store.transition(e.id, "answered", { now: 1_200_000, by: "role:tide-steward" }),
    (err) => err instanceof AgentMessageError && err.code === "illegal_transition",
  );
  assert.equal(store.getById(e.id).state, "acked", "illegal transition must not write");

  const resolved = store.transition(e.id, "resolved", { now: 1_300_000, by: "role:tide-steward", note: "done" });
  assert.equal(resolved.state, "resolved");
  assert.equal(resolved.resolution, "done");
  assert.throws(() => store.transition(e.id, "resolved"), (err) => err.code === "illegal_transition");

  assert.throws(() => store.transition("missing-id", "resolved"), (err) => err.code === "not_found");
});

test("listInbox filters by recipient, priority-sorts, excludes terminal states", () => {
  const { store } = freshStore();
  const low = env({ priority: "low", title: "low one" });
  const high = env({ priority: "high", title: "high one", now: 1_000_001 });
  const other = env({ to: "role:tide-implementer", title: "not steward's" });
  const done = env({ title: "done one", now: 1_000_002 });
  for (const m of [low, high, other, done]) store.insert(m);
  store.transition(done.id, "resolved", { now: 1_000_003, by: "role:tide-steward", note: "x" });

  const inbox = store.listInbox({ to: "role:tide-steward" });
  assert.deepEqual(inbox.map((m) => m.title), ["high one", "low one"]);
  assert.equal(inbox.length, 2);
  assert.equal(store.listInbox({ to: "role:tide-implementer" }).length, 1);
});

test("overdue(now) returns only non-terminal, due-past, still-owed items", () => {
  const { store } = freshStore();
  const late = env({ title: "late", now: 1_000_000 });
  const notice = env({ form: "notice", title: "notice (never owed)", now: 1_000_000 });
  const fresh = env({ title: "fresh", now: 5_000_000 });
  const done = env({ title: "done", now: 1_000_000 });
  for (const m of [late, notice, fresh, done]) store.insert(m);
  store.transition(done.id, "resolved", { now: 1_000_001, by: "role:tide-steward", note: "x" });

  const over = store.overdue(late.dueAt + 1);
  assert.deepEqual(over.map((m) => m.title), ["late"]);
  assert.equal(store.overdue(late.dueAt).length, 0, "not overdue exactly at dueAt");
});

test("countByState reports per-state counts", () => {
  const { store } = freshStore();
  store.insert(env());
  const m2 = env({ title: "second" });
  store.insert(m2);
  store.transition(m2.id, "acked", { now: 1_000_001, by: "role:tide-steward" });
  const counts = store.countByState();
  assert.equal(counts.open, 1);
  assert.equal(counts.acked, 1);
});

test("collectStewardInbox: no PG target → skipped (old input shape kept)", () => {
  const out = collectStewardInbox({ env: {}, now: 2_000_000 });
  assert.deepEqual(out, { ok: true, skipped: "no_pg_target" });
});

test("collectStewardInbox: reads open requests for role:tide-steward from a sqlite fixture", () => {
  const { store, file } = freshStore();
  const e = env({ now: 1_000_000 });
  store.insert(e);
  const out = collectStewardInbox({ env: {}, now: e.dueAt + 5, sqlitePath: file });
  assert.equal(out.ok, true);
  assert.equal(out.backend, "sqlite");
  assert.equal(out.role, "tide-steward");
  assert.equal(out.open, 1);
  assert.equal(out.overdue, 1);
  assert.equal(out.top[0].id, e.id);
  assert.equal(out.top[0].overdue, true);
});

test("renderRoleInboxPrompt: empty string when nothing open / no target / disabled; block when open", () => {
  const { store, file } = freshStore();
  assert.equal(renderRoleInboxPrompt("tide-steward", { env: {} }), "", "no PG target → empty");
  assert.equal(renderRoleInboxPrompt("tide-steward", { env: { TIDE_AGENT_INBOX: "0" }, sqlitePath: file }), "");
  assert.equal(renderRoleInboxPrompt("tide-steward", { env: {}, sqlitePath: file }), "", "no messages yet → empty");

  const e = env({ now: 1_000_000 });
  store.insert(e);
  const block = renderRoleInboxPrompt("tide-steward", { env: {}, now: 1_000_000, sqlitePath: file });
  assert.match(block, /## 未读收件箱/);
  assert.match(block, new RegExp(e.id));
  assert.match(block, /\[request\/normal\/open\]/);

  // Different role has no messages → still "".
  assert.equal(renderRoleInboxPrompt("tide-implementer", { env: {}, sqlitePath: file }), "");
});

test("ensureSchema is idempotent and createAgentMessageStore rejects a bad handle", () => {
  const { store, db } = freshStore();
  store.ensureSchema();
  store.ensureSchema();
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_messages'").get());
  assert.throws(() => createAgentMessageStore(null), (err) => err.code === "invalid_store");
});

test("a fresh better-sqlite3 handle sees the persisted rows (real file, not memory)", () => {
  const { store, file } = freshStore();
  const e = env();
  store.insert(e);
  const raw = new Database(file, { readonly: true });
  const row = raw.prepare("SELECT id, state, occurrences FROM agent_messages WHERE id = ?").get(e.id);
  raw.close();
  assert.equal(row.id, e.id);
  assert.equal(row.state, "open");
  assert.equal(Number(row.occurrences), 1);
});
// ── wiring assertions (openspec: facet-agent-comm 2.2 A1/A2) ────────────────
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

test("steward duty workflow collects the steward inbox into input.agentInbox", () => {
  const runner = readFileSync(fileURLToPath(new URL("../scripts/steward-duty-run.mjs", import.meta.url)), "utf8");
  assert.match(runner, /runStewardDutyRound\(/);
  const workflow = readFileSync(fileURLToPath(new URL("./steward-duty-workflow.js", import.meta.url)), "utf8");
  assert.match(workflow, /input\.agentInbox\s*=\s*store\.collectStewardInbox\(/);
});

test("tide-run-backlog.mjs appends renderRoleInboxPrompt at the prompt boundary", () => {
  const src = readFileSync(fileURLToPath(new URL("../scripts/tide-run-backlog.mjs", import.meta.url)), "utf8");
  assert.match(src, /import \{ renderRoleInboxPrompt \} from "\.\.\/lib\/agent-message-store\.js"/);
  assert.match(src, /renderRoleInboxPrompt\(spec\.role \?\? ROLE_AGENTS\[ROLE\]\)/);
});


test("withPublicSearchPath：每条语句执行前先钉 SET search_path TO public（共享 pg-sync 桥不串 schema）", () => {
  const log = [];
  const inner = {
    prepare: (sql) => ({
      get: () => { log.push(["get", sql]); return { n: 1 }; },
      all: () => { log.push(["all", sql]); return [{ id: "m1" }]; },
      run: () => { log.push(["run", sql]); return { changes: 1 }; },
    }),
    transaction: (fn) => fn,
  };
  const db = withPublicSearchPath(inner);
  db.prepare("SELECT * FROM agent_messages").all();
  db.prepare("CREATE TABLE IF NOT EXISTS agent_messages (id TEXT)").run();
  db.prepare("SELECT * FROM agent_messages WHERE id = ?").get();
  assert.deepEqual(log, [
    ["run", "SET search_path TO public"],
    ["all", "SELECT * FROM agent_messages"],
    ["run", "SET search_path TO public"],
    ["run", "CREATE TABLE IF NOT EXISTS agent_messages (id TEXT)"],
    ["run", "SET search_path TO public"],
    ["get", "SELECT * FROM agent_messages WHERE id = ?"],
  ]);
});
