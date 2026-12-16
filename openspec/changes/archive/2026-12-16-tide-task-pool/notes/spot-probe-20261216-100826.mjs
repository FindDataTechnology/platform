import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { projectCardPool, buildTasksFromPool, SlotRunner, TaskQueue } from "/Users/chengsishi/finddata/paas-tide-drive-task-pool-wt/lib/task-pool.mjs";

const db = join(homedir(), ".facet", "tide.db");
const sql = (q) => execFileSync("sqlite3", ["-cmd", ".timeout 5000", db, q], { encoding: "utf8", maxBuffer: 32 << 20 }).trim();
const hours = Number(process.argv[2] || 1);
const since = Date.now() - hours * 3600_000;
const rows = sql(`SELECT task_id, change_id, kind, status, needs, priority, updated_at FROM task_ledger WHERE status IN ('ready','queued','offered','blocked','running','leased') AND updated_at >= ${Math.trunc(since)}`).split("\n").filter(Boolean);
const needsOf = (raw) => {
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  if (typeof raw === "string" && raw.trim()) {
    try { const p = JSON.parse(raw); if (Array.isArray(p)) return p.filter(Boolean).map(String); } catch {}
    return raw.split("|").filter(Boolean);
  }
  return [];
};
const cards = rows.map((r) => { const [taskId, changeId, kind, status, needs, priority, updatedAt] = r.split("|"); return { taskId, changeId, kind: kind||"implement", status, needs: needsOf(needs), priority: Number(priority)||0, createdAt: Number(updatedAt)||0 }; });
const needsStatus = {};
for (const r of sql(`SELECT task_id FROM task_ledger WHERE status='done'`).split("\n").filter(Boolean)) needsStatus[r.split("|")[0]] = "done";
const LIVE = new Set(["ready","queued","offered"]);
const truly = (c) => LIVE.has(c.status) && needsOf(c.needs).every((n) => needsStatus[n] === "done");
const pool = projectCardPool(cards, { needsStatus });
const tasks = buildTasksFromPool(pool);
const queue = new TaskQueue(tasks);
const runner = new SlotRunner({ slots: Number(process.env.TIDE_SESSION_MAX_LIVE || 18), queue });
await runner.fillAllFree();
const started = runner.getAllSlotsStatus().filter((s) => s.status === "starting" || s.status === "running");
const byId = new Map(cards.map((c) => [c.taskId, c]));
const sample = started.slice(0, 10).map((s) => {
  const ids = s.task?.cardIds ?? [];
  const trulyCards = ids.filter((id) => truly(byId.get(id)));
  return { slot: s.slotId, taskId: s.taskId, cards: ids.length, trulyDispatchable: trulyCards.length, ok: trulyCards.length >= 1 };
});
console.log(JSON.stringify({ ledger: db, hours, liveCards: cards.length, poolCards: pool.length, tasksBuilt: tasks.length, slotsStarted: started.length, sampled: sample.length, pass: sample.filter((x) => x.ok).length, sample }, null, 2));
