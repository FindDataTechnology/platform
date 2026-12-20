#!/usr/bin/env node
// ── check-ledger-no-wt-repos: acceptance probe for ledger-repo-repoint 1.2
//
// The HARM the repoint exists to prevent: a LIVE, non-terminal row pointing at
// a lane worktree whose runner is gone — regate/admit then judge a dead
// directory (this is what runCwdOf also fixed for evidence). Two legal shapes
// MUST NOT red this probe:
//   · terminal rows (done/cancelled/failed/blocked): historical dispatch facts;
//     rewriting them would falsify the audit trail.
//   · non-terminal rows whose lane runner is still alive: the -wt pointer is
//     the live workbench, correct by design.
// First version demanded "zero -wt rows globally" — that fights the dispatcher
// forever (write-scan-write-scan: measured 329→0→13 within one pump round) and
// is the 域过宽 criterion family. Exit 0 = clean; 1 = dead-pointer rows listed.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const rows = execFileSync(
  "sqlite3",
  [DB, "SELECT task_id, status, repo FROM task_ledger WHERE repo LIKE '%-wt' AND status NOT IN ('done','cancelled','failed','blocked')"],
  { encoding: "utf8" },
).trim().split("\n").filter(Boolean).map((line) => {
  const [taskId, status, repo] = line.split("|");
  return { taskId, status, repo };
});

const runnerAlive = (repo) => {
  try {
    const wt = repo.replace(/\/$/, "");
    // macOS pgrep treats a pattern starting with "-" (our `--work` flag text)
    // as another option unless separated by "--".
    execFileSync("pgrep", ["-f", "--", `--work ${wt}( |$)`], { stdio: "ignore" });
    return true;
  } catch { return false; }
};

// A dead pointer is the repoint's real harm: the directory must be unreadable
// for regate/admit. A queued/offered card whose worktree still exists is a
// future dispatch target (legal); one whose dir is GONE is the literal dead anchor.
const dead = rows.filter((r) => !existsSync(r.repo) && !runnerAlive(r.repo));
if (dead.length) {
  console.error(`✗ ${dead.length} live-status row(s) point at a -wt worktree that no longer exists (dead anchor):`);
  for (const r of dead.slice(0, 10)) console.error(`  ${r.taskId} [${r.status}] ${r.repo}`);
  process.exit(1);
}
console.log(`✓ no dead -wt anchor (live rows with existing dir or live runner: ${rows.length}); terminal rows exempt`);
