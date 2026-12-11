// probe-role-dispatch-compliance: the machine check for "the coordinator
// verified by hand what a verifier role should have produced" (2026-12-11 user:
// "为什么不知道按这种模式工作，要提醒才这样——机制问题").
//
// Three states pinned:
//   - coordinator-produced real-check evidence on a done task → FAIL (the drift)
//   - verifier-produced → PASS
//   - coordinator with explicit override → PASS (recorded, allowed)
// A pure-whitelist done task (no real check) → PASS (verifier not required).
//
// Run: node --test scripts/test-probe-role-dispatch-compliance.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");
const PROBE = path.join(path.dirname(fileURLToPath(import.meta.url)), "probe-role-dispatch-compliance.mjs");

function run(args) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [PROBE, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (err) {
    return { code: err.status ?? -1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

// Build a ledger with one done task whose latest gate event has the given detail.
function ledger(gateDetail) {
  const dir = mkdtempSync(path.join(tmpdir(), "role-compliance-"));
  const file = path.join(dir, "tide.db");
  const db = new Database(file);
  db.exec(
    "CREATE TABLE task_ledger(task_id TEXT, change_id TEXT, status TEXT);" +
      "CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT)",
  );
  db.prepare("INSERT INTO task_ledger VALUES(?,?,?)").run("t1", "c1", "done");
  db.prepare("INSERT INTO task_events(task_id,kind,detail) VALUES(?,?,?)").run("t1", "task.gate", JSON.stringify(gateDetail));
  db.close();
  return { dir, file };
}

// A gate detail whose acceptance ran browser-steps (a real-world check).
const realCheck = (byRole, extra = {}) => ({
  verdict: "pass",
  byRole,
  ...extra,
  checks: [
    { id: "acceptance", status: "pass", evidence: { items: [{ id: "vis", status: "pass", evidence: { browser: { artifacts: [{ path: "x.png" }] } } }] } },
  ],
});

test("FAIL: coordinator verified a real-check change by hand (the drift this closes)", () => {
  const { dir, file } = ledger(realCheck("coordinator"));
  try {
    const r = run(["--db", file, "--json"]);
    assert.equal(r.code, 1, r.out);
    assert.equal(JSON.parse(r.out).verdict, "fail");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PASS: verifier-role produced the evidence", () => {
  const { dir, file } = ledger(realCheck("verifier"));
  try {
    assert.equal(run(["--db", file, "--json"]).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PASS: coordinator with an explicit override (recorded, allowed)", () => {
  const { dir, file } = ledger(realCheck("coordinator", { coordinatorOverride: true }));
  try {
    assert.equal(run(["--db", file, "--json"]).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PASS: a done task with no real check (pure whitelist) needs no verifier", () => {
  const { dir, file } = ledger({ verdict: "pass", byRole: "coordinator", checks: [{ id: "file-whitelist", status: "pass" }] });
  try {
    assert.equal(run(["--db", file, "--json"]).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UNKNOWN: missing ledger ⇒ exit 2, never a false pass", () => {
  const r = run(["--db", path.join(tmpdir(), "nope-role.db"), "--json"]);
  assert.equal(r.code, 2);
});
