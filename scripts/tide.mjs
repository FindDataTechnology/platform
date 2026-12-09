#!/usr/bin/env node
// ── tide: query + manage tide fleets from the command line ──────────────────
//
// tide-run-backlog dispatches a backlog, but its ledger lives in a temp file no
// other process can find — so you can't ask "what's running? did it settle?"
// without re-reading the process. This is the missing COMMAND surface: one
// stable ledger (TIDE_DB or ~/.facet/tide.db) that dispatch writes and this
// tool reads/manages. Everything the conductor does is visible + steerable.
//
//   node scripts/tide.mjs status                 # all waves + task counts + live?
//   node scripts/tide.mjs list [--wave <id>]     # tasks: id, change, status, gate
//   node scripts/tide.mjs show <taskId>          # one task + its event trail
//   node scripts/tide.mjs events <taskId>        # raw task_events
//   node scripts/tide.mjs dispatch --changes a,b --repo <r> --cwd <w> [--runner facet|acp]
//                                    (delegates to tide-run-backlog on the SAME db)
//   node scripts/tide.mjs ask <taskId> "text"    # follow-up on a running/finished worker
//                                                #  (facet chat --resume <its sessionId>)
//
// Read commands are pure ledger queries (no side effects). dispatch reuses the
// backlog driver. ask resumes the worker's own facet chat session.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d = null) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const cmd = process.argv[2];

// One stable ledger unless the caller points elsewhere. dispatch and every read
// below MUST agree on this or status can't see a dispatched run.
function dbPath() {
  const p = arg("db", process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db"));
  mkdirSync(path.dirname(p), { recursive: true });
  return path.resolve(p);
}

const ledger = await import("../lib/wave-ledger.js");
ledger.configureWaveLedgerDb(dbPath());

const STATUS_MARK = { done: "✓", blocked: "✗", failed: "✗", ready: "·", running: "⟳", offered: "○", claimed: "◐", leased: "◑" };

function waves() {
  try { return ledger.listWaves({}); } catch { return []; }
}

function tasksOf(waveId) {
  try { return ledger.listTaskLedger(waveId); } catch { return []; }
}

function cmdStatus() {
  const ids = waves(); // string[] of wave ids
  if (ids.length === 0) { console.log(`tide: 无波次（db ${dbPath()}）。用 dispatch 起一个。`); return; }
  for (const waveId of ids) {
    const w = ledger.getWaveLedger(waveId) ?? {};
    const ts = tasksOf(waveId);
    const by = {};
    for (const t of ts) by[t.status] = (by[t.status] || 0) + 1;
    const parts = Object.entries(by).map(([s, n]) => `${s}=${n}`).join(" ");
    const live = ts.some((t) => ["running", "claimed", "leased"].includes(t.status)) ? " [LIVE]" : "";
    console.log(`${waveId}  fleet=${w.fleetId ?? "-"}  status=${w.status ?? "?"}  tasks=${ts.length}  ${parts}${live}`);
  }
}

function cmdList() {
  const waveId = arg("wave");
  const ids = waveId ? [waveId] : waves();
  for (const wid of ids) {
    const ts = tasksOf(wid);
    if (!ts.length) continue;
    console.log(`\n# ${wid}`);
    for (const t of ts) {
      const mark = STATUS_MARK[t.status] || "?";
      const gate = t.gate ? ` gate=${t.gate.verdict ?? t.gate}` : "";
      console.log(`  ${mark} ${t.taskId}  ${t.changeId ?? ""}  [${t.status}]${gate}`);
    }
  }
}

function cmdShow(taskId) {
  const t = ledger.getTask(taskId);
  if (!t) { console.error(`tide: no task ${taskId}`); process.exit(1); }
  console.log(JSON.stringify({ taskId: t.taskId, changeId: t.changeId, status: t.status, attempt: t.attempt, gate: t.gate, deliverable: t.deliverable }, null, 2));
  const evs = ledger.listTaskEvents(taskId);
  if (evs.length) {
    console.log(`\n事件 (${evs.length}):`);
    for (const e of evs) console.log(`  ${e.at ? new Date(e.at).toISOString().slice(11, 19) : ""} ${e.kind ?? e.type ?? ""} ${JSON.stringify(e.evidence ?? e.detail ?? "").slice(0, 100)}`);
  }
}

function cmdEvents(taskId) {
  for (const e of ledger.listTaskEvents(taskId)) console.log(JSON.stringify(e));
}

function cmdDispatch() {
  const changes = arg("changes");
  if (!changes) { console.error("tide dispatch 需要 --changes a,b,c --repo <r> --cwd <w>"); process.exit(2); }
  const args = ["scripts/tide-run-backlog.mjs", "--changes", changes, "--repo", path.resolve(arg("repo", REPO)), "--cwd", path.resolve(arg("cwd", REPO)), "--db", dbPath()];
  for (const k of ["runner", "limit", "turn-deadline-ms", "harness", "dry-run"]) if (arg(k) !== null) args.push(`--${k}`, arg(k));
  if (process.argv.includes("--dry-run")) args.push("--dry-run");
  execFileSync(process.execPath, args, { cwd: REPO, stdio: "inherit" });
}

function cmdAsk(taskId, text) {
  if (!taskId || !text) { console.error('tide ask <taskId> "text"'); process.exit(2); }
  const t = ledger.getTask(taskId);
  if (!t) { console.error(`tide: no task ${taskId}`); process.exit(1); }
  // The worker's facet chat / ACP session id is recorded by dispatchTask as a
  // `task.session` event (facet runner returns facetSessionId). Resume THAT
  // session so the follow-up lands in the SAME worker conversation. Fall back
  // to explicit --session only when there is no recorded one.
  const sid = (ledger.listTaskEvents(taskId).find((e) => e.kind === "task.session")?.detail?.facetSessionId)
    ?? t.gate?.facetSessionId ?? t.facetSessionId ?? arg("session");
  const cwd = arg("cwd", REPO);
  if (!sid) {
    console.log(`tide: 该任务无记录 sessionId（可能是 acp runner 非 facet，或 turn 未产会话）。`);
    console.log(`      可显式: tide ask <id> "..." --session <sid>，或在该 worker 的 cwd 用 facet chat --resume last。`);
  }
  const args = ["facet/cli/facet.js", "chat", "--harness", "acp", "--cwd", cwd, "--prompt", text];
  if (sid) args.splice(3, 0, "--resume", sid);
  execFileSync(process.execPath, args, { cwd: REPO, stdio: "inherit" });
}

switch (cmd) {
  case "status": cmdStatus(); break;
  case "list": cmdList(); break;
  case "show": cmdShow(process.argv[3]); break;
  case "events": cmdEvents(process.argv[3]); break;
  case "dispatch": cmdDispatch(); break;
  case "ask": cmdAsk(process.argv[3], process.argv.slice(4).join(" ")); break;
  default:
    console.log("用法: tide <status|list|show <id>|events <id>|dispatch --changes ... --repo .. --cwd ..|ask <id> \"text\">  [--db path]");
    process.exit(cmd ? 2 : 0);
}
