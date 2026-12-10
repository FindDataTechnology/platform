import test from "node:test";
import assert from "node:assert/strict";
import { buildTideOverview, tideDbPath } from "/Users/chengsishi/finddata/paas-tide/facet/tide-overview-routes.js";

test("overview: counts per status, gate verdict from evidenceRef, ageMs", () => {
  const now = 10_000;
  const out = buildTideOverview({
    now,
    dbFile: "/x/tide.db",
    waves: [
      { wave_id: "w1", fleet_id: "f1", status: "open", started_at: 4_000, closed_at: null },
      { wave_id: "w2", fleet_id: "f2", status: "closed", started_at: 1_000, closed_at: 9_000 },
    ],
    tasks: [
      { task_id: "t1", wave_id: "w1", change_id: "c1", status: "running", evidence_ref: null, updated_at: 9_000 },
      { task_id: "t2", wave_id: "w1", change_id: "c2", status: "ready", evidence_ref: JSON.stringify({ gateVerdict: "unknown" }) },
      { task_id: "t3", wave_id: "w2", change_id: "c3", status: "done", evidence_ref: JSON.stringify({ gateVerdict: "pass" }) },
    ],
  });
  assert.equal(out.ok, true);
  assert.equal(out.waves.length, 2);
  const w1 = out.waves.find((w) => w.waveId === "w1");
  assert.deepEqual(w1.counts, { running: 1, ready: 1 });
  assert.equal(w1.ageMs, 6_000);
  assert.equal(w1.tasks.find((t) => t.taskId === "t2").gateVerdict, "unknown");
  const w2 = out.waves.find((w) => w.waveId === "w2");
  assert.equal(w2.tasks[0].gateVerdict, "pass");
});

test("overview: empty ledger is a legitimate state with the db path named", () => {
  const out = buildTideOverview({ dbFile: "/x/tide.db", empty: { reason: "tide_db_missing", path: "/x/tide.db" } });
  assert.deepEqual(out.waves, []);
  assert.equal(out.empty.reason, "tide_db_missing");
  assert.equal(out.db, "/x/tide.db");
});

test("tideDbPath: TIDE_DB wins, else ~/.facet/tide.db", () => {
  assert.equal(tideDbPath({ env: { TIDE_DB: "/tmp/x.db" } }), "/tmp/x.db");
  assert.match(tideDbPath({ env: {} }), /\.facet\/tide\.db$/);
});
