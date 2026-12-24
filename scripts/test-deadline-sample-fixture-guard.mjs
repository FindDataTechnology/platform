// deadline-sample fixture guard: the dynamic turn deadline MUST NOT learn from
// test-fixture rows.
//
// WHY (2026-12-20 patrol #30): a test run leaked `task-*` rows in waves named
// `wave-*` into the live ledger. They are `done` implement cards whose wall
// clock is 8-250ms. `deadlineSamplesOf()` took the 40 most recent done
// implement rows, so the fixtures crowded real rows out of the LIMIT window
// and p75 collapsed to 329303ms (a real far-tail value pulled down to the
// MIN_MS floor) -> nine implement cards were killed at 5.5 minutes.
//
// The guard is the SQL predicate on `wave_id` in deadlineSamplesOf() and
// deadlineFeedbackOf(). This file is the regression: it builds a temporary
// SQLite ledger with fixture and real rows, asserts the readers ignore the
// fixtures, and runs the LEGACY (unfiltered) query as a negative control to
// prove the criterion actually fires on the contaminated shape.
//
// Run: node --test scripts/test-deadline-sample-fixture-guard.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { calibratedMsOf, dynamicDeadlineMsFor, MIN_MS, MIN_SAMPLES } from "./lib/dynamic-deadline.mjs";

// The readers choose their dialect with isPgBackend(); pin SQLite here so a
// lane that exports TIDE_PG_* cannot turn this fixture into a PG query.
process.env.TIDE_LEDGER_BACKEND = "sqlite";
const { deadlineSamplesOf, deadlineFeedbackOf, turnDeadlineMsForTask } = await import("./tide-run-backlog.mjs");

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

function mkLedger() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE task_ledger (
      task_id TEXT PRIMARY KEY,
      wave_id TEXT,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE task_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '{}',
      at INTEGER NOT NULL
    );
  `);
  return db;
}

function addRealDoneTask(db, id, { startedAt, wallMs, updatedAt }) {
  db.prepare("INSERT INTO task_ledger(task_id,wave_id,kind,status,updated_at) VALUES(?,?,?,?,?)")
    .run(id, `backlog-${id}`, "implement", "done", updatedAt);
  db.prepare("INSERT INTO task_events(task_id,kind,detail,at) VALUES(?,?,?,?)")
    .run(id, "task.claimed", "{}", startedAt);
  db.prepare("INSERT INTO task_events(task_id,kind,detail,at) VALUES(?,?,?,?)")
    .run(id, "task.transition", JSON.stringify({ to: "done" }), startedAt + wallMs);
}

function addFixtureTask(db, id, { startedAt, wallMs, updatedAt, continued = false, waveId = `wave-${id}` }) {
  db.prepare("INSERT INTO task_ledger(task_id,wave_id,kind,status,updated_at) VALUES(?,?,?,?,?)")
    .run(id, waveId, "implement", "done", updatedAt);
  db.prepare("INSERT INTO task_events(task_id,kind,detail,at) VALUES(?,?,?,?)")
    .run(id, "task.claimed", "{}", startedAt);
  if (continued) {
    db.prepare("INSERT INTO task_events(task_id,kind,detail,at) VALUES(?,?,?,?)")
      .run(id, "task.turn_continued", "{}", startedAt + wallMs);
  }
  db.prepare("INSERT INTO task_events(task_id,kind,detail,at) VALUES(?,?,?,?)")
    .run(id, "task.transition", JSON.stringify({ to: "done" }), startedAt + wallMs);
}

// The read shape before the guard, kept here on purpose: if someone deletes the
// wave filter, the positive assertions below go green only for the fixture
// walls and these controls expose the collapse.
function legacySamples(db, limit = 40) {
  const rows = db.prepare(`
    SELECT l.task_id,
           (SELECT MIN(e.at) FROM task_events e WHERE e.task_id=l.task_id AND e.kind='task.claimed') AS claimed_at,
           (SELECT MIN(e.at) FROM task_events e WHERE e.task_id=l.task_id AND e.kind='task.transition'
              AND json_extract(e.detail,'$.to') IN ('done','blocked','failed')) AS ended_at
    FROM task_ledger l
    WHERE l.status='done' AND l.kind='implement'
    ORDER BY l.updated_at DESC LIMIT ?
  `).all(limit);
  const samples = [];
  for (const r of rows) {
    const wall = Number(r.ended_at) - Number(r.claimed_at);
    if (Number.isFinite(wall) && wall > 0 && wall < 4 * 3600 * 1000) samples.push(wall);
  }
  return samples;
}

function legacyFeedback(db, limit = 20) {
  const rows = db.prepare(`
    SELECT l.task_id,
           (SELECT COUNT(*) FROM task_events e WHERE e.task_id=l.task_id AND e.kind='task.turn_continued') AS cont,
           (SELECT COUNT(*) FROM task_events e WHERE e.task_id=l.task_id AND e.kind='task.transition'
              AND json_extract(e.detail,'$.to') IN ('done','blocked','failed')) AS ended
    FROM task_ledger l WHERE l.kind='implement'
    ORDER BY l.updated_at DESC LIMIT ?
  `).all(limit);
  let timeouts = 0;
  let smooth = 0;
  for (const r of rows) {
    if (Number(r.cont) > 0) { timeouts += 1; smooth = 0; }
    else if (Number(r.ended) > 0) { smooth += 1; timeouts = 0; }
  }
  return { timeouts, smooth };
}

function sortedP75(samples) {
  return calibratedMsOf([...samples].sort((a, b) => a - b), { minSamples: 1 });
}

test("fixture rows (wall 8-250ms) are not sampled; p75 rises back to the real tail", () => {
  const db = mkLedger();
  const base = 1_700_000_000_000;
  // The 2026-12-20 incident shape: 13 fixture rows (wall 8..250ms) are the
  // newest; 27 recent real rows fill the rest of the LIMIT 40 window; 13 older
  // real rows are the real far tail. Before the guard p75 lands at 329303ms
  // (the exact collapsed value observed in patrol #30, a real row pushed to
  // the p75 slot by the 13 fixtures). After filtering, the 13 older real rows
  // refill the window and p75 lands on the real tail at 1751835ms (29.2min),
  // also the observed post-fix value.
  for (let i = 0; i < 13; i += 1) {
    // All three fixture-wave shapes from the incident: timestamped waves,
    // `wave-probe-merge`, and `wave-3-*` (test-runner wave ids).
    const waveId = [
      `wave-1797737067859-${i}`,
      "wave-probe-merge",
      `wave-3-${i}`,
    ][i % 3];
    addFixtureTask(db, `t-fixture-${i}`, {
      startedAt: base + i * 10_000,
      wallMs: 8 + i * 20,
      updatedAt: 30_000 + i,
      waveId,
    });
  }
  for (let i = 0; i < 27; i += 1) {
    addRealDoneTask(db, `t-recent-${i}`, {
      startedAt: base + i * 10_000,
      wallMs: 329_303,
      updatedAt: 20_000 + i,
    });
  }
  for (let i = 0; i < 13; i += 1) {
    addRealDoneTask(db, `t-tail-${i}`, {
      startedAt: base + i * 10_000,
      wallMs: 1_751_835,
      updatedAt: 10_000 + i,
    });
  }

  const samples = deadlineSamplesOf({ kind: "implement" }, { db });
  assert.equal(samples.length, 40, `expected the window to refill with 40 real rows, got ${samples.length}`);
  assert.ok(samples.every((wall) => wall > 250), "no 8-250ms fixture wall may be sampled");
  assert.equal(sortedP75(samples), 1_751_835);
  assert.ok(sortedP75(samples) >= MIN_MS, "p75 must stay above MIN_MS");

  // Negative control: the legacy read (no wave filter) takes 13 fixtures + 27
  // recent reals; p75 collapses onto the real 329303ms row -- the exact
  // observed incident value, a 5.3x drop from the post-fix tail.
  const legacy = legacySamples(db, 40);
  assert.ok(legacy.length >= MIN_SAMPLES, `legacy control needs samples, got ${legacy.length}`);
  assert.equal(sortedP75(legacy), 329_303, "legacy p75 must reproduce the observed 329303ms collapse");
  assert.ok(sortedP75(legacy) * 5 <= sortedP75(samples), `guard must restore a >=5x tail, got ${sortedP75(samples)}`);
  db.close();
});

test("fixtures newer than real rows do not crowd the LIMIT window", () => {
  const db = mkLedger();
  const base = 1_700_000_000_000;
  // The spec's literal shape: 10 fixture rows newer than 8 real rows, with a
  // LIMIT of 10 so the fixtures would fill the whole window if the filter ran
  // after ORDER BY/LIMIT instead of before it.
  for (let i = 0; i < 10; i += 1) {
    addFixtureTask(db, `t-crowd-${i}`, {
      startedAt: base + i * 10_000,
      wallMs: 8 + i * 6,
      updatedAt: 10_000 + i,
    });
  }
  for (let i = 0; i < 8; i += 1) {
    addRealDoneTask(db, `t-crowd-real-${i}`, {
      startedAt: base + i * 10_000,
      wallMs: 600_000,
      updatedAt: 1_000 + i,
    });
  }

  const samples = deadlineSamplesOf({ kind: "implement" }, { db, limit: 10 });
  assert.deepEqual(samples, Array(8).fill(600_000), "the filter must run before LIMIT so real rows refill the window");
  assert.ok(sortedP75(samples) >= MIN_MS);

  const legacy = legacySamples(db, 10);
  assert.equal(legacy.length, 10, "legacy control is the fixture-filled window");
  assert.ok(sortedP75(legacy) < MIN_MS, `legacy p75 should be fixture-shaped, got ${sortedP75(legacy)}`);
  db.close();
});

test("feedback counts ignore fixture rows", () => {
  const db = mkLedger();
  const base = 1_700_000_000_000;
  // 20 fixture rows with turn_continued (would read as timeouts), newest.
  for (let i = 0; i < 20; i += 1) {
    addFixtureTask(db, `t-fb-fixture-${i}`, {
      startedAt: base + i * 1_000,
      wallMs: 50,
      updatedAt: 20_000 + i,
      continued: true,
    });
  }
  // 20 real smooth rows (claim -> done, no continuation), older.
  for (let i = 0; i < 20; i += 1) {
    addRealDoneTask(db, `t-fb-real-${i}`, {
      startedAt: base + i * 1_000,
      wallMs: 600_000,
      updatedAt: 10_000 + i,
    });
  }

  assert.deepEqual(deadlineFeedbackOf({ kind: "implement" }, { db }), { timeouts: 0, smooth: 20 });
  // Negative control: without the wave filter the newest 20 rows are all
  // fixture timeouts, which is exactly the feedback flip the guard prevents.
  assert.deepEqual(legacyFeedback(db, 20), { timeouts: 20, smooth: 0 });
  db.close();
});

test("a real row with NULL wave_id is still sampled (the guard only excludes wave-*)", () => {
  const db = mkLedger();
  const base = 1_700_000_000_000;
  for (let i = 0; i < 8; i += 1) {
    db.prepare("INSERT INTO task_ledger(task_id,wave_id,kind,status,updated_at) VALUES(?,?,?,?,?)")
      .run(`t-null-${i}`, null, "implement", "done", 1_000 + i);
    db.prepare("INSERT INTO task_events(task_id,kind,detail,at) VALUES(?,?,?,?)")
      .run(`t-null-${i}`, "task.claimed", "{}", base + i * 1_000);
    db.prepare("INSERT INTO task_events(task_id,kind,detail,at) VALUES(?,?,?,?)")
      .run(`t-null-${i}`, "task.transition", JSON.stringify({ to: "done" }), base + i * 1_000 + 600_000);
  }
  assert.deepEqual(deadlineSamplesOf({ kind: "implement" }, { db }), Array(8).fill(600_000));
  db.close();
});

test("only the wave- prefix is excluded; a real wave containing 'wave' is still sampled", () => {
  const db = mkLedger();
  const base = 1_700_000_000_000;
  // Fixture shape: prefix `wave-`.
  addFixtureTask(db, "t-prefix-fixture", {
    startedAt: base,
    wallMs: 12,
    updatedAt: 2_000,
    continued: true,
  });
  // Real wave shape: `backlog-wave-rider` contains "wave" but does not start
  // with it. Broadening the predicate to `%wave%` would silently drop it.
  addRealDoneTask(db, "wave-rider", {
    startedAt: base,
    wallMs: 600_000,
    updatedAt: 1_000,
  });

  assert.deepEqual(deadlineSamplesOf({ kind: "implement" }, { db }), [600_000]);
  assert.deepEqual(deadlineFeedbackOf({ kind: "implement" }, { db }), { timeouts: 0, smooth: 1 });
  db.close();
});

test("the dispatched turn deadline does not collapse on a contaminated ledger", () => {
  const db = mkLedger();
  const base = 1_700_000_000_000;
  // 20 fixture rows (the feedback window size) are the newest and all carry
  // turn_continued, so an unfiltered feedback read sees 20 consecutive
  // timeouts and doubles the deadline factor. This is the second half of the
  // incident: fixture rows poison both the samples and the feedback chain.
  for (let i = 0; i < 20; i += 1) {
    addFixtureTask(db, `t-e2e-fixture-${i}`, {
      startedAt: base + i * 10_000,
      wallMs: 8 + i * 10,
      updatedAt: 30_000 + i,
      continued: true,
    });
  }
  for (let i = 0; i < 27; i += 1) {
    addRealDoneTask(db, `t-e2e-recent-${i}`, {
      startedAt: base + i * 10_000,
      wallMs: 329_303,
      updatedAt: 20_000 + i,
    });
  }
  for (let i = 0; i < 13; i += 1) {
    addRealDoneTask(db, `t-e2e-tail-${i}`, {
      startedAt: base + i * 10_000,
      wallMs: 1_751_835,
      updatedAt: 10_000 + i,
    });
  }

  // Production assembly: readers -> dynamicDeadlineMsFor -> card clock.
  const guarded = turnDeadlineMsForTask({ kind: "implement" }, {
    harness: "claude-acp",
    db,
    env: {},
  });
  assert.equal(guarded, 1_751_835, "the real p75 must reach the card unclamped");
  assert.ok(guarded > MIN_MS, "the card clock must not sit at the floor");

  // Negative control: the pre-guard chain (unfiltered readers) on the same
  // ledger. p75 collapses onto 329303ms and the fixture feedback doubles the
  // clock to 658606ms -- still 2.66x below the guarded deadline.
  const legacyS = legacySamples(db, 40);
  const legacyFb = legacyFeedback(db, 20);
  const unguarded = dynamicDeadlineMsFor({
    card: { acceptance: [], files: [] },
    harness: "claude-acp",
    samples: legacyS,
    consecutiveTimeouts: legacyFb.timeouts,
    smoothRuns: legacyFb.smooth,
    env: {},
  });
  assert.equal(sortedP75(legacyS), 329_303);
  assert.deepEqual(legacyFb, { timeouts: 20, smooth: 0 });
  assert.equal(unguarded, 658_606);
  assert.ok(guarded / unguarded >= 2.5,
    `guarded deadline must be >=2.5x the collapsed one, got ${guarded} vs ${unguarded}`);
  db.close();
});
