// tide-rework routing: the verifier-fail → who-fixes-it decision, pinned.
//
// WHY (2026-12-11, user): "验证岗发现了问题，要怎么处理，是你接手？协调岗接手，
// 还是实施岗接手？" — the answer must be mechanical from the gate's check ids,
// not from the coordinator's memory. These cases pin the routing table:
//   acceptance/file-whitelist failing  → implementer rework (blocked → ready)
//   any ci/openspec failing            → coordinator round (stays blocked)
//
// Run: node --test scripts/test-tide-rework.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("routeOf: acceptance fail → implementer; ci fail → coordinator; mixed → coordinator", async () => {
  const { routeOf } = await import(path.join(REPO, "scripts", "tide-rework.mjs"));
  const gate = (...checks) => ({ verdict: "fail", checks });
  assert.equal(routeOf("t", gate({ id: "acceptance", status: "fail" })).route, "implementer");
  assert.equal(routeOf("t", gate({ id: "file-whitelist", status: "unknown" })).route, "implementer");
  assert.equal(routeOf("t", gate({ id: "ci", status: "fail" })).route, "coordinator");
  assert.equal(routeOf("t", gate({ id: "openspec", status: "unknown" })).route, "coordinator");
  // mixed: any coordinator-owned failing check wins — an implementer lane
  // cannot fix a red CI, so re-dispatching one would burn a turn for nothing.
  assert.equal(
    routeOf("t", gate({ id: "acceptance", status: "fail" }, { id: "ci", status: "fail" })).route,
    "coordinator",
  );
  // all passing → no routing at all
  assert.equal(routeOf("t", gate({ id: "acceptance", status: "pass" }, { id: "ci", status: "pass" })).route, "none");
});

test("reworkTask: blocked → ready + task.rework event; non-blocked refused", async () => {
  const Database = require("better-sqlite3");
  const dir = mkdtempSync(path.join(tmpdir(), "rework-"));
  const file = path.join(dir, "tide.db");
  try {
    const ledger = await import(path.join(REPO, "lib", "wave-ledger.js"));
    ledger.configureWaveLedgerDb(file);
    // Minimal real row through the public API (the wave must exist first)
    ledger.createWave({ customId: "w1" });
    ledger.createTask({
      taskId: "t1",
      waveId: "w1",
      changeId: "c1",
      repo: REPO,
      baseSha: "a".repeat(40),
      branch: "b",
      fileWhitelist: ["lib/a.js"],
      acceptance: [{ id: "ticks", kind: "file-contains", target: "x", expect: "y" }],
    });
    // Walk it to blocked: ready → blocked is a legal edge only from the
    // public surface; the test writes the row directly to stay on the verb.
    const db = new Database(file);
    db.prepare("UPDATE task_ledger SET status='blocked' WHERE task_id='t1'").run();
    db.close();

    const out = ledger.reworkTask("t1", { failing: ["acceptance"], reason: "verifier_fail" });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.task.status, "ready");

    const db2 = new Database(file, { readonly: true });
    const ev = db2
      .prepare("SELECT detail FROM task_events WHERE task_id='t1' AND kind='task.rework' ORDER BY id DESC LIMIT 1")
      .get();
    db2.close();
    assert.ok(ev, "task.rework event written");
    const detail = JSON.parse(ev.detail);
    assert.equal(detail.route, "implementer");
    assert.deepEqual(detail.failing, ["acceptance"]);

    // done tasks are refused, never silently flipped
    const db3 = new Database(file);
    db3.prepare("UPDATE task_ledger SET status='done' WHERE task_id='t1'").run();
    db3.close();
    const refused = ledger.reworkTask("t1", {});
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "not_blocked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the rework CLI reports both routes against a real ledger", () => {
  const Database = require("better-sqlite3");
  const dir = mkdtempSync(path.join(tmpdir(), "rework-cli-"));
  const file = path.join(dir, "tide.db");
  try {
    const db = new Database(file);
    db.exec(
      "CREATE TABLE task_ledger(task_id TEXT, change_id TEXT, status TEXT);" +
        "CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT)",
    );
    db.prepare("INSERT INTO task_ledger VALUES(?,?,?)").run("t-impl", "c1", "blocked");
    db.prepare("INSERT INTO task_ledger VALUES(?,?,?)").run("t-coord", "c2", "blocked");
    db.prepare("INSERT INTO task_events(task_id,kind,detail) VALUES(?,?,?)").run(
      "t-impl", "task.gate",
      JSON.stringify({ verdict: "fail", checks: [{ id: "acceptance", status: "fail" }] }),
    );
    db.prepare("INSERT INTO task_events(task_id,kind,detail) VALUES(?,?,?)").run(
      "t-coord", "task.gate",
      JSON.stringify({ verdict: "fail", checks: [{ id: "ci", status: "fail" }] }),
    );
    db.close();
    const out = JSON.parse(
      execFileSync(process.execPath, [path.join(REPO, "scripts", "tide-rework.mjs"), "--db", file, "--json"], {
        encoding: "utf8",
        timeout: 30_000,
      }),
    );
    const byId = Object.fromEntries(out.rows.map((r) => [r.taskId, r.route]));
    assert.equal(byId["t-impl"], "implementer");
    assert.equal(byId["t-coord"], "coordinator");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
