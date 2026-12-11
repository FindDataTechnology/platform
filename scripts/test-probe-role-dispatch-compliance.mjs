// probe-role-dispatch-compliance: the machine check for "the coordinator
// verified by hand what a verifier role should have produced" (2026-12-11 user:
// "为什么不知道按这种模式工作，要提醒才这样——机制问题").
//
// States pinned (openspec/changes/role-dispatch-by-default, capability
// role-dispatch-contract):
//   - coordinator-produced real-check evidence on a done task → FAIL (the drift)
//   - implementer-produced, or pre-contract evidence with no byRole → FAIL
//   - verifier-produced → PASS
//   - coordinator with an override CARRYING A REASON → PASS (recorded, allowed)
//   - coordinator with a bare `override: true` (no reason) → FAIL
//   - a named --change with nothing judgeable → UNKNOWN (never a false pass)
// A pure-whitelist done task (no real check) → PASS (verifier not required).
//
// The last case crosses the real boundary: rows are written through the
// production ledger API (lib/wave-ledger: createWave → createTask →
// recordTaskEvent) and read back by the probe process over the same sqlite file.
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
import { judgeTask, needsVerification, overrideReasonOf } from "./probe-role-dispatch-compliance.mjs";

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

// A gate detail whose acceptance ran browser-steps (a real-world check).
const realCheck = (byRole, extra = {}) => ({
  verdict: "pass",
  byRole,
  ...extra,
  checks: [
    { id: "acceptance", status: "pass", evidence: { items: [{ id: "vis", status: "pass", evidence: { browser: { artifacts: [{ path: "x.png" }] } } }] } },
  ],
});

// ── pure judge (no db) ──────────────────────────────────────────────────────

test("pure: only a real-world check (ci pass / browser-steps) needs a verifier", () => {
  assert.equal(needsVerification({ checks: [{ id: "ci", status: "pass" }] }), true);
  assert.equal(needsVerification(realCheck("coordinator")), true);
  assert.equal(needsVerification({ checks: [{ id: "ci", status: "unknown" }] }), false);
  assert.equal(needsVerification({ checks: [{ id: "file-whitelist", status: "pass" }] }), false);
});

test("pure: implementer evidence on a real check is a violation", () => {
  const j = judgeTask({ taskId: "t1", changeId: "c1", detail: realCheck("implementer") });
  assert.equal(j.checked, true);
  assert.equal(j.ok, false);
  assert.match(j.violation.reason, /byRole=implementer/);
});

test("pure: missing byRole (pre-contract evidence) cannot prove a verifier", () => {
  const detail = realCheck("coordinator");
  delete detail.byRole;
  const j = judgeTask({ taskId: "t1", changeId: "c1", detail });
  assert.equal(j.ok, false);
  assert.match(j.violation.reason, /no byRole/);
});

test("pure: override excuses only when it carries a reason, and is recorded", () => {
  assert.equal(overrideReasonOf({ coordinatorOverride: true }), null);
  assert.equal(overrideReasonOf({ coordinatorOverride: { reason: "  " } }), null);
  assert.equal(overrideReasonOf({ coordinatorOverride: { reason: "verifier lane could not run today" } }), "verifier lane could not run today");
  assert.equal(overrideReasonOf({ override: "hotfix, human asked" }), "hotfix, human asked");
  assert.equal(overrideReasonOf({ coordinatorOverride: true, overrideReason: "no verifier pack on disk" }), "no verifier pack on disk");

  const ok = judgeTask({ taskId: "t1", changeId: "c1", detail: realCheck("coordinator", { coordinatorOverride: { reason: "hotfix" } }) });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.override, { taskId: "t1", changeId: "c1", byRole: "coordinator", reason: "hotfix" });

  const bad = judgeTask({ taskId: "t1", changeId: "c1", detail: realCheck("coordinator", { coordinatorOverride: true }) });
  assert.equal(bad.ok, false);
  assert.match(bad.violation.reason, /WITHOUT a reason/);
});

// ── probe process over a hand-built ledger (shape pinned, fast) ─────────────

// Build a ledger with done tasks whose latest gate event has the given detail.
function ledger(tasks) {
  const dir = mkdtempSync(path.join(tmpdir(), "role-compliance-"));
  const file = path.join(dir, "tide.db");
  const db = new Database(file);
  db.exec(
    "CREATE TABLE task_ledger(task_id TEXT, change_id TEXT, status TEXT);" +
      "CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT)",
  );
  for (const t of tasks) {
    db.prepare("INSERT INTO task_ledger VALUES(?,?,?)").run(t.taskId, t.changeId ?? null, t.status ?? "done");
    db.prepare("INSERT INTO task_events(task_id,kind,detail) VALUES(?,?,?)").run(t.taskId, "task.gate", JSON.stringify(t.detail));
  }
  db.close();
  return { dir, file };
}

test("FAIL: coordinator verified a real-check change by hand (the drift this closes)", () => {
  const { dir, file } = ledger([{ taskId: "t1", changeId: "c1", detail: realCheck("coordinator") }]);
  try {
    const r = run(["--db", file, "--json"]);
    assert.equal(r.code, 1, r.out);
    const out = JSON.parse(r.out);
    assert.equal(out.verdict, "fail");
    assert.deepEqual(out.changes, ["c1"], "the offending change must be named, not just the task");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FAIL text mode names the change: → change(s): c1", () => {
  const { dir, file } = ledger([{ taskId: "t1", changeId: "c1", detail: realCheck("coordinator") }]);
  try {
    const r = run(["--db", file]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /change\(s\): c1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PASS: verifier-role produced the evidence", () => {
  const { dir, file } = ledger([{ taskId: "t1", changeId: "c1", detail: realCheck("verifier") }]);
  try {
    assert.equal(run(["--db", file, "--json"]).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PASS: coordinator with a reasoned override (recorded, allowed)", () => {
  const { dir, file } = ledger([
    { taskId: "t1", changeId: "c1", detail: realCheck("coordinator", { coordinatorOverride: { reason: "verifier lane produced 0 notes" } }) },
  ]);
  try {
    const r = run(["--db", file, "--json"]);
    assert.equal(r.code, 0, r.out);
    const out = JSON.parse(r.out);
    assert.equal(out.overrides.length, 1, "an override must still be recorded on a pass");
    assert.equal(out.overrides[0].reason, "verifier lane produced 0 notes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FAIL: a bare override:true (no reason) does not excuse the coordinator", () => {
  const { dir, file } = ledger([{ taskId: "t1", changeId: "c1", detail: realCheck("coordinator", { override: true }) }]);
  try {
    const r = run(["--db", file, "--json"]);
    assert.equal(r.code, 1, r.out);
    assert.match(JSON.parse(r.out).violations[0].reason, /WITHOUT a reason/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PASS: a done task with no real check (pure whitelist) needs no verifier", () => {
  const { dir, file } = ledger([{ taskId: "t1", changeId: "c1", detail: { verdict: "pass", byRole: "coordinator", checks: [{ id: "file-whitelist", status: "pass" }] } }]);
  try {
    assert.equal(run(["--db", file, "--json"]).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--change judges only the named change; nothing judgeable is UNKNOWN, not green", () => {
  const { dir, file } = ledger([
    { taskId: "t1", changeId: "dirty", detail: realCheck("coordinator") },
    { taskId: "t2", changeId: "clean", detail: realCheck("verifier") },
  ]);
  try {
    assert.equal(run(["--db", file, "--json", "--change", "clean"]).code, 0);
    const dirty = run(["--db", file, "--json", "--change", "dirty"]);
    assert.equal(dirty.code, 1);
    assert.deepEqual(JSON.parse(dirty.out).changes, ["dirty"]);
    const none = run(["--db", file, "--json", "--change", "unknown-change"]);
    assert.equal(none.code, 2, "a batch tail must not read 'no rows' as verified");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UNKNOWN: missing ledger ⇒ exit 2, never a false pass", () => {
  const r = run(["--db", path.join(tmpdir(), "nope-role.db"), "--json"]);
  assert.equal(r.code, 2);
});

// ── real boundary: production ledger writes byRole, the probe process reads it ──

test("byRole 落库 + 读回: wave-ledger writer → probe reader (same sqlite file)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "role-compliance-real-"));
  const file = path.join(dir, "fleets.db");
  const prevDataDir = process.env.PLATFORM_DATA_DIR;
  process.env.PLATFORM_DATA_DIR = dir; // silence the paths warning; the ledger file is explicit anyway
  try {
    const wl = await import("../lib/wave-ledger.js");
    wl.configureWaveLedgerDb(file);
    const wave = wl.createWave({ customId: "w-role-compliance" });
    wl.createTask({
      taskId: "bl-real",
      waveId: wave.waveId,
      changeId: "role-dispatch-by-default",
      repo: "/tmp/repo",
      baseSha: "0".repeat(40),
      branch: "tide/roledisp",
      acceptance: ["openspec/changes/role-dispatch-by-default/tasks.md"],
      card: {},
    });

    // Flip the row to done the way a settled task reads (status is a plain column;
    // completeTask would require a full four-check gate and is not what's tested).
    const settleDone = () => {
      const db = new Database(file);
      try {
        db.prepare("UPDATE task_ledger SET status = 'done' WHERE task_id = ?").run("bl-real");
        db.pragma("wal_checkpoint(TRUNCATE)"); // durable in the main file for a readonly reader
      } finally {
        db.close();
      }
    };

    // The producer shape both dispatchers write (server/tide-dispatch gateEventDetail).
    wl.recordTaskEvent("bl-real", "task.gate", { attempt: 1, detail: realCheck("coordinator") });
    settleDone();

    const readBack = wl.listTaskEvents("bl-real").find((e) => e.kind === "task.gate");
    assert.equal(readBack.detail.byRole, "coordinator", "byRole must survive the ledger round-trip");

    const red = run(["--db", file, "--json", "--change", "role-dispatch-by-default"]);
    assert.equal(red.code, 1, red.out);
    assert.deepEqual(JSON.parse(red.out).changes, ["role-dispatch-by-default"]);

    // Same change, verifier-role evidence recorded through the same API → green.
    wl.recordTaskEvent("bl-real", "task.gate", { attempt: 2, detail: realCheck("verifier") });
    settleDone();
    const green = run(["--db", file, "--json", "--change", "role-dispatch-by-default"]);
    assert.equal(green.code, 0, green.out);
  } finally {
    if (prevDataDir === undefined) delete process.env.PLATFORM_DATA_DIR;
    else process.env.PLATFORM_DATA_DIR = prevDataDir;
    rmSync(dir, { recursive: true, force: true });
  }
});
