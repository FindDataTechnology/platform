// probe-idle-with-backlog: the "coordinator idling while work waits" gate.
//
// WHY (2026-12-11): the night coordinator reported "nothing to do" for many
// rounds while 19 tasks sat ready — a claim no machine checked. This probe is
// the reader: ready>0 AND no task.claimed within the window ⇒ fail. It must
// fire on a synthetic idle ledger and pass when a claim is recent, and must
// stay `unknown` (never a false pass) when the ledger is missing.
//
// Run: node --test scripts/test-probe-idle-with-backlog.mjs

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
const PROBE = path.join(path.dirname(fileURLToPath(import.meta.url)), "probe-idle-with-backlog.mjs");

function run(args) {
  try {
    const out = execFileSync(process.execPath, [PROBE, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (err) {
    return { code: err.status ?? -1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function mkLedger({ ready, lastClaimAgoMin, envGated = 0 }) {
  const dir = mkdtempSync(path.join(tmpdir(), "idle-probe-"));
  const file = path.join(dir, "tide.db");
  const db = new Database(file);
  db.exec(
    "CREATE TABLE task_ledger(task_id TEXT, status TEXT);" +
      "CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, at INTEGER)",
  );
  for (let i = 0; i < ready; i += 1) db.prepare("INSERT INTO task_ledger VALUES(?,?)").run(`t${i}`, "ready");
  // The first `envGated` ready tasks carry a task.env_gated_pending event —
  // deliberately-left-ready tails that must NOT count as dispatchable.
  for (let i = 0; i < envGated; i += 1) {
    db.prepare("INSERT INTO task_events(task_id,kind,at) VALUES(?,?,?)").run(
      `t${i}`,
      "task.env_gated_pending",
      Date.now() - 60 * 60000,
    );
  }
  if (lastClaimAgoMin != null) {
    db.prepare("INSERT INTO task_events(task_id,kind,at) VALUES(?,?,?)").run(
      "tx",
      "task.claimed",
      Date.now() - lastClaimAgoMin * 60000,
    );
  }
  db.close();
  return { dir, file };
}

test("FAIL: ready work but no claim within the window (the exact gap this closes)", () => {
  const { dir, file } = mkLedger({ ready: 3, lastClaimAgoMin: 90 });
  try {
    const r = run(["--db", file, "--window", "45", "--json"]);
    assert.equal(r.code, 1, r.out);
    const j = JSON.parse(r.out);
    assert.equal(j.verdict, "fail");
    assert.equal(j.ready, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PASS: a claim within the window means the coordinator is dispatching", () => {
  const { dir, file } = mkLedger({ ready: 3, lastClaimAgoMin: 2 });
  try {
    const r = run(["--db", file, "--window", "45", "--json"]);
    assert.equal(r.code, 0, r.out);
    assert.equal(JSON.parse(r.out).verdict, "pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PASS: no ready work → nothing to dispatch, even with an ancient claim", () => {
  const { dir, file } = mkLedger({ ready: 0, lastClaimAgoMin: 999 });
  try {
    const r = run(["--db", file, "--window", "45", "--json"]);
    assert.equal(r.code, 0, r.out);
    assert.equal(JSON.parse(r.out).verdict, "pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("env-gated tails are NOT dispatchable — all-ready-env-gated is pass, not fail (b5 audit ①)", () => {
  // 3 ready, ALL env-gated, no recent claim. Naive count would say "3 idle" →
  // fail. Correct: they are deliberately left ready for hardware, so 0
  // dispatchable → pass.
  const { dir, file } = mkLedger({ ready: 3, envGated: 3, lastClaimAgoMin: 999 });
  try {
    const r = run(["--db", file, "--window", "45", "--json"]);
    assert.equal(r.code, 0, r.out);
    assert.equal(JSON.parse(r.out).verdict, "pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mixed: non-env-gated ready still counts (env-gated excluded, 2 plain → fail on idle)", () => {
  const { dir, file } = mkLedger({ ready: 4, envGated: 2, lastClaimAgoMin: 999 });
  try {
    const r = run(["--db", file, "--window", "45", "--json"]);
    assert.equal(r.code, 1, r.out);
    assert.equal(JSON.parse(r.out).ready, 2, "only the 2 non-env-gated count as dispatchable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UNKNOWN (not a false pass): missing ledger ⇒ exit 2", () => {
  const r = run(["--db", path.join(tmpdir(), "definitely-not-here.db"), "--json"]);
  assert.equal(r.code, 2, r.out);
  assert.equal(JSON.parse(r.out).verdict, "unknown");
});
