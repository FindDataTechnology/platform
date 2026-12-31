// Rollback drill for tide-v2-task-lease-acp-workers ⑦.
// Proves: old wave_* tables keep their data, new task_* tables can be empty,
// and a host can fully back out by setting TIDE_TASK_LEDGER_DISABLED=1 and even
// dropping the new tables — the old rollback path still reads its own rows.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  configureWaveLedgerDb,
  createWave,
  getWaveLedger,
  listWaveClusters,
  setWaveClusters,
  createTask,
  claimCluster,
  releaseCluster,
  taskLedgerEnabled,
} from "../lib/wave-ledger.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-rollback-"));
const dbPath = path.join(dir, "fleets.db");
configureWaveLedgerDb(dbPath);

// ── forward: old rows exist, new tables start empty ─────────────────────────
const wave = createWave({ customId: "w-rollback", fleetId: "fleet-r", capacity: 2 });
setWaveClusters("w-rollback", [{ clusterId: "C1", changeIds: ["chg-1"], targetRepo: "repo-a", sharedFiles: ["lib/a.js"] }]);
function tableCounts() {
  const conn = new Database(dbPath, { readonly: true });
  const names = ["wave_ledger", "wave_clusters", "wave_claims", "wave_escalations", "wave_reviews", "task_ledger", "task_claims", "task_events"];
  const out = {};
  for (const n of names) {
    const row = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(n);
    out[n] = row ? conn.prepare(`SELECT COUNT(*) AS c FROM ${n}`).get().c : null;
  }
  conn.close();
  return out;
}
const forward = tableCounts();
assert.equal(forward.task_ledger, 0, "new task_ledger must exist but be empty");
assert.equal(forward.task_claims, 0);
assert.equal(forward.wave_ledger, 1, "old wave_ledger row must exist");
assert.equal(forward.wave_clusters, 1, "old wave_clusters row must exist");
assert.equal(taskLedgerEnabled(), true);

// ── rollback switch: old tables still readable, task APIs refuse ────────────
process.env.TIDE_TASK_LEDGER_DISABLED = "1";
assert.equal(taskLedgerEnabled(), false);
assert.equal(getWaveLedger("w-rollback")?.waveId, "w-rollback", "old reader must keep working under rollback");
assert.equal(listWaveClusters("w-rollback").length, 1, "old cluster row must survive");
// The legacy wave_claims path must keep working with the task ledger off.
const legacyClaim = claimCluster("w-rollback", "C1", "legacy-agent", "implementer", "integrate/legacy");
assert.equal(legacyClaim.status, "active");
const legacyReleased = releaseCluster("w-rollback", "C1", "legacy-agent", "released");
assert.equal(legacyReleased.status, "released");
assert.throws(
  () => createTask({
    taskId: "t-rb", waveId: "w-rollback", repo: "repo-a", baseSha: "a".repeat(40), branch: "integrate/tide",
    fileWhitelist: ["lib/a.js"], acceptance: [{ id: "a1", cmd: "node --test lib/a.test.js" }],
  }),
  /TIDE_TASK_LEDGER_DISABLED/,
  "task API must refuse while rolled back",
);
const rolledBack = tableCounts();
assert.equal(rolledBack.task_ledger, 0, "rollback must not create task_ledger rows");
assert.equal(rolledBack.task_claims, 0);
assert.equal(rolledBack.task_events, 0);
assert.equal(rolledBack.wave_ledger, 1, "old wave_ledger row survives");
assert.equal(rolledBack.wave_clusters, 1, "old cluster row survives");
assert.equal(rolledBack.wave_claims, 1, "legacy claim wrote wave_claims, not task_claims");

// ── full schema backout: drop new tables, old readers still fine ───────────
const raw = new Database(dbPath);
for (const t of ["task_events", "task_claims", "task_ledger"]) raw.exec(`DROP TABLE IF EXISTS ${t}`);
raw.close();
assert.equal(getWaveLedger("w-rollback")?.waveId, "w-rollback");
assert.equal(listWaveClusters("w-rollback").length, 1);

// ── re-apply: empty task tables are recreated, old data untouched ──────────
delete process.env.TIDE_TASK_LEDGER_DISABLED;
assert.equal(taskLedgerEnabled(), true);
const task = createTask({
  taskId: "t-after", waveId: "w-rollback", repo: "repo-a", baseSha: "a".repeat(40), branch: "integrate/tide",
  fileWhitelist: ["lib/a.js"], acceptance: [{ id: "a1", cmd: "node --test lib/a.test.js" }],
});
assert.equal(task.taskId, "t-after");
const reapplied = tableCounts();
assert.equal(reapplied.task_ledger, 1, "new table recreated and writable");
assert.equal(reapplied.wave_ledger, 1, "old wave row still there");
assert.equal(reapplied.wave_clusters, 1, "old cluster row still there");

console.log(JSON.stringify({
  ok: true,
  db: dbPath,
  forward, rolledBack, reapplied,
  waveRowIntact: wave.waveId === "w-rollback",
}, null, 2));
fs.rmSync(dir, { recursive: true, force: true });
