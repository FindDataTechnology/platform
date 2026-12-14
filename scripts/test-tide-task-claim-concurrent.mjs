// tide-v2 task claim concurrency (single machine, two processes).
// Run: node scripts/test-tide-task-claim-concurrent.mjs
//
// Green path: two processes race claimTask() on one task; exactly one wins,
// one gets busy, and exactly one active row exists (partial unique index).
// Red witness: drop the index, then two *raw* inserts (an app that forgot the
// guard) land two active rows — proving the index is load-bearing.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  offerTask,
} from "../lib/wave-ledger.js";

const exec = promisify(execFile);
const MODE = process.env.TIDE_CHILD_MODE;
const DB_FILE = process.env.TIDE_DB_FILE;
const TASK_ID = process.env.TIDE_TASK_ID;

if (MODE && DB_FILE && TASK_ID) {
  configureWaveLedgerDb(DB_FILE);
  if (MODE === "claim") {
    const { claimTask } = await import("../lib/wave-ledger.js");
    const r = claimTask(TASK_ID, { agent: process.env.TIDE_CHILD_AGENT || `p-${process.pid}` });
    process.stdout.write(JSON.stringify({ pid: process.pid, agent: process.env.TIDE_CHILD_AGENT, ok: r.ok, code: r.code, claimId: r.claim?.claimId, holder: r.holder?.agent }) + "\n");
  } else if (MODE === "raw") {
    const db = new Database(DB_FILE);
    db.prepare(`INSERT INTO task_claims
      (task_id, attempt, agent, role, status, started_at, heartbeat_at, lease_expires_at)
      VALUES (?, 9, ?, 'worker', 'active', 1, 1, 9999999999999)`).run(TASK_ID, process.env.TIDE_CHILD_AGENT || `raw-${process.pid}`);
    process.stdout.write(JSON.stringify({ pid: process.pid, raw: "inserted" }) + "\n");
    db.close();
  }
  process.exit(0);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-claim-race-"));
const file = path.join(dir, "fleets.db");
configureWaveLedgerDb(file);
const wave = createWave({ capacity: 4, customId: "wave-race" });
const taskId = "task-race";
createTask({
  taskId,
  waveId: wave.waveId,
  changeId: "tide-v2-task-lease-acp-workers",
  repo: REPO_ROOT, // workspace 绝对路径不得混入测试数据（同族第三次实证）
  baseSha: "3ea3e6f6e",
  branch: "integrate/tide",
  fileWhitelist: ["lib/wave-ledger.js"],
  acceptance: ["one active claim"],
});

const runChild = (mode, agent) => exec(process.execPath, [new URL(import.meta.url).pathname], {
  env: { ...process.env, TIDE_CHILD_MODE: mode, TIDE_DB_FILE: file, TIDE_TASK_ID: taskId, TIDE_CHILD_AGENT: agent },
  timeout: 30_000,
}).then(({ stdout }) => JSON.parse(stdout.trim()));

const countActive = () => new Database(file, { readonly: true })
  .prepare("SELECT COUNT(*) AS n FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId).n;

const results = [];
for (let i = 0; i < 5; i += 1) {
  offerTask(taskId);
  const [a, b] = await Promise.all([
    runChild("claim", `proc-a-${i}`),
    runChild("claim", `proc-b-${i}`),
  ]);
  results.push({ iteration: i + 1, a, b, active: countActive() });
  const db = new Database(file);
  db.prepare("UPDATE task_claims SET status = 'closed', closed_at = 1, close_reason = 'cancelled' WHERE task_id = ? AND status = 'active'").run(taskId);
  db.prepare("UPDATE task_ledger SET status = 'ready', attempt = 0, lease_owner = NULL, lease_expires_at = NULL WHERE task_id = ?").run(taskId);
  db.close();
}

const green = results.every((r) => r.active === 1 && r.a.ok !== r.b.ok);
console.log(JSON.stringify({ mode: "claim", green, results }, null, 2));

const rawDb = new Database(file);
rawDb.exec("DROP INDEX uniq_task_claims_active");
rawDb.prepare("UPDATE task_ledger SET status = 'offered', attempt = 0 WHERE task_id = ?").run(taskId);
rawDb.close();
const [r1, r2] = await Promise.all([runChild("raw", "raw-a"), runChild("raw", "raw-b")]);
const redCount = countActive();
console.log(JSON.stringify({ mode: "raw-no-index", red: redCount === 2, active: redCount, r1, r2 }, null, 2));

fs.rmSync(dir, { recursive: true, force: true });
if (!green || redCount !== 2) process.exit(1);
