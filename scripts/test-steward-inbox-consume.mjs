// ── steward-inbox-consume CLI contract (facet-agent-comm 值守闭环) ──────────
// Temp sqlite fixture via --store + --facts fixture; no real ledger touched.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "scripts", "steward-inbox-consume.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "steward-consume-cli-"));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function run(args, { env = {} } = {}) {
  const merged = { ...process.env };
  for (const k of Object.keys(merged)) {
    if (k.startsWith("TIDE_PG_") || k === "TIDE_PG_URI" || k.startsWith("FACET_AGENT_MSG_") || k === "FACET_PG_URI") delete merged[k];
  }
  // 无 Tide 目标（不读 ~/.facet/tide-pg.env）——用例要么给 --facts，要么显式测 no target
  merged.TIDE_PG_ENV_FILE = path.join(TMP, "no-such-tide-pg.env");
  merged.TIDE_DB = path.join(TMP, "no-such-tide.db");
  Object.assign(merged, env);
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 30_000, env: merged });
  let json = null;
  let err = null;
  try { json = JSON.parse((r.stdout || "").trim().split("\n").pop()); } catch { json = null; }
  try { err = JSON.parse((r.stderr || "").trim().split("\n").pop()); } catch { err = null; }
  return { code: r.status, json, err, stdout: r.stdout, stderr: r.stderr };
}

function seed(file) {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_messages (
      id TEXT PRIMARY KEY, schema TEXT, thread_id TEXT, reply_to TEXT,
      from_kind TEXT, from_id TEXT, to_kind TEXT, to_id TEXT,
      form TEXT, title TEXT, body TEXT, refs_json TEXT, dedupe_key TEXT,
      priority TEXT, state TEXT, created_at INTEGER, updated_at INTEGER, due_at INTEGER,
      acked_at INTEGER, acked_by TEXT, answered_at INTEGER, answered_by TEXT,
      resolved_at INTEGER, resolved_by TEXT, resolution TEXT, expired_at INTEGER,
      reopen_count INTEGER, occurrences INTEGER, last_seen_at INTEGER, escalate_to TEXT
    );
  `);
  const now = 1_000_000;
  const ins = db.prepare(`INSERT INTO agent_messages (id, schema, thread_id, reply_to, from_kind, from_id, to_kind, to_id, form, title, body, refs_json, dedupe_key, priority, state, created_at, updated_at, due_at, reopen_count, occurrences, last_seen_at)
    VALUES (?, 'facet-agent-message/v0', ?, NULL, 'role', 'tide-worker', 'role', 'tide-steward', 'request', ?, '', ?, ?, 'normal', 'open', ?, ?, ?, 0, 1, ?)`);
  ins.run("amsg_cli_ready", "amsg_cli_ready", "[env] still in flight", JSON.stringify(["change:chg-planned", "task:bl-ready--1.1"]), "tide-blocker:env:fp_2", now + 1, now + 1, now + 2, now + 1);
  ins.run("amsg_cli_other", "amsg_cli_other", "manual request", JSON.stringify(["change:chg-archived"]), "manual:fp_3", now + 2, now + 2, now + 3, now + 2);
  ins.run("amsg_cli_arch", "amsg_cli_arch", "[ledger] archived one", JSON.stringify(["change:chg-archived", "task:bl-ready--1.1"]), "tide-blocker:ledger:fp_1", now, now, now + 86_400_000, now);
  db.close();
}

function states(file) {
  const db = new Database(file, { readonly: true });
  const rows = db.prepare("SELECT id, state, acked_by, resolved_by, resolution FROM agent_messages ORDER BY id").all();
  db.close();
  return Object.fromEntries(rows.map((r) => [r.id, r]));
}

const STORE = path.join(TMP, "store.db");
const FACTS = path.join(TMP, "facts.json");
seed(STORE);
fs.writeFileSync(
  FACTS,
  JSON.stringify({ changes: { "chg-archived": "archived", "chg-planned": "planned" }, tasks: { "bl-ready--1.1": "ready" } }),
);
const NOW = String(Date.now() + 5 * 86_400_000);

test("C1 dry-run plans resolve/ack/keep and writes nothing", () => {
  const r = run(["--store", STORE, "--facts", FACTS, "--now", NOW, "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.apply, false);
  assert.equal(r.json.before.open, 3);
  assert.equal(r.json.before.overdue, 3);
  assert.deepEqual(r.json.planned, { resolve: 1, ack: 1, keep: 1 });
  assert.deepEqual(r.json.applied, { ack: 0, resolve: 0, skipped: 0, failed: 0 });
  const st = states(STORE);
  assert.equal(st.amsg_cli_arch.state, "open");
  assert.equal(st.amsg_cli_ready.state, "open");
});

test("C2 --apply consumes the batch through the state machine and clears overdue", () => {
  // --limit 1：逾期最久（due 最早）的 in-flight 那条先被 ack 认领
  const r = run(["--store", STORE, "--facts", FACTS, "--now", NOW, "--limit", "1", "--apply", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.applied, { ack: 1, resolve: 0, skipped: 0, failed: 0 });
  let st = states(STORE);
  assert.equal(st.amsg_cli_ready.state, "acked");
  assert.equal(st.amsg_cli_ready.acked_by, "role:tide-steward");
  assert.equal(st.amsg_cli_arch.state, "open");

  const r2 = run(["--store", STORE, "--facts", FACTS, "--now", NOW, "--apply", "--json"]);
  assert.equal(r2.code, 0, r2.stderr);
  assert.deepEqual(r2.json.applied, { ack: 0, resolve: 1, skipped: 0, failed: 0 });
  assert.equal(r2.json.after.overdue, 1, "只剩 non-blocker 那条仍 overdue");
  st = states(STORE);
  assert.equal(st.amsg_cli_arch.state, "resolved");
  assert.equal(st.amsg_cli_arch.resolved_by, "role:tide-steward");
  assert.equal(st.amsg_cli_arch.resolution, "steward-triage: change chg-archived archived");
  assert.equal(st.amsg_cli_other.state, "open");
});

test("C3 second pass is a no-op (nothing left to act on)", () => {
  const r = run(["--store", STORE, "--facts", FACTS, "--now", NOW, "--apply", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.applied, { ack: 0, resolve: 0, skipped: 0, failed: 0 });
  assert.deepEqual(r.json.planned, { resolve: 0, ack: 0, keep: 2 });
});

test("C4 no Tide target and no --facts → exit 1, ok:false, nothing written", () => {
  const fresh = path.join(TMP, "store-no-facts.db");
  seed(fresh);
  const r = run(["--store", fresh, "--now", NOW, "--apply", "--json"]);
  assert.equal(r.code, 1, r.stdout);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error, "no_tide_pg_target");
  assert.equal(states(fresh).amsg_cli_arch.state, "open");
});

test("C5 usage errors exit 2 with JSON on stderr", () => {
  const badTo = run(["--store", STORE, "--facts", FACTS, "--to", "user:owner"]);
  assert.equal(badTo.code, 2);
  assert.equal(badTo.err.error.code, "invalid_address_kind");
  const badLimit = run(["--store", STORE, "--facts", FACTS, "--limit", "0"]);
  assert.equal(badLimit.code, 2);
  assert.equal(badLimit.err.error.code, "usage");
  const missingVal = run(["--store", STORE, "--facts"]);
  assert.equal(missingVal.code, 2);
});