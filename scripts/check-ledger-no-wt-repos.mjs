#!/usr/bin/env node
// ── check-ledger-no-wt-repos: acceptance probe for ledger-repo-repoint 1.2
//
// Fails when any task_ledger row's repo still points at a lane worktree
// (path ends in "-wt") — the repoint must leave every row on a canonical repo.
// Exit 0 = clean; 1 = offending rows printed.

import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const rows = execFileSync("sqlite3", [DB, "SELECT task_id, repo FROM task_ledger WHERE repo LIKE '%-wt'"], { encoding: "utf8" })
  .trim()
  .split("\n")
  .filter(Boolean);
if (rows.length) {
  console.error(`✗ ${rows.length} task_ledger row(s) still point at a -wt worktree:`);
  for (const r of rows.slice(0, 10)) console.error(`  ${r}`);
  process.exit(1);
}
console.log("✓ no task_ledger row points at a -wt worktree");
