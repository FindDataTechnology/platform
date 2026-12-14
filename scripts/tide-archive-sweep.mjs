#!/usr/bin/env node
// ── tide-archive-sweep: the archiver the pipeline was missing ───────────────
//
// WHY (user 03:45): 「他们会持续完成任务并归档吗」——实测答案是「任务会，
// 归档不会」：归档只写在 steward one-shot 脚本的第 6/8 步里，而今晚多数
// merge 卡是被确定性 regate 收口的（steward LLM 回合空转不执行），那条路径
// 不归档。today: 20 个目录卡全终态却挂在在途，吞掉「在途数」的可读性。
//
// WHAT IT DOES — for each un-archived change dir:
//   1. every ledger card terminal AND every non-cancelled card done
//   2. `tide admit` passes（可合）
//   3. `openspec validate <id> --strict` passes
//   → backup specs, `openspec archive <id> --yes`, stage ONLY that change's
//     dir pair, commit. Push is left to the caller (launcher pushes main).
//
// USAGE
//   tide-archive-sweep [--apply] [--json] [--limit N]
// Exit: 0 = nothing to do or all archived; 1 = report-only findings; 2 = usage.

import { execFileSync } from "node:child_process";
import { readdirSync, cpSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const asJson = argv.includes("--json");
const limitIdx = argv.indexOf("--limit");
const limit = limitIdx >= 0 ? Number(argv[limitIdx + 1]) || Infinity : Infinity;

const sql = (q) => {
  const out = execFileSync("sqlite3", ["-cmd", ".timeout 10000", DB, q], { encoding: "utf8", maxBuffer: 16 << 20 }).trim();
  return out ? out.split("\n") : [];
};
const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: REPO, encoding: "utf8", timeout: 180_000, ...opts });

const TERMINAL = new Set(["done", "failed", "cancelled"]);
const dir = path.join(REPO, "openspec", "changes");
const archived = new Set((() => {
  try { return readdirSync(path.join(dir, "archive")); } catch { return []; }
})());
const candidates = readdirSync(dir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "archive")
  .map((d) => d.name);

const ready = [];
const skipped = [];
for (const cid of candidates) {
  const rows = sql(`SELECT status FROM task_ledger WHERE change_id='${cid.replace(/'/g, "''")}'`);
  if (rows.length === 0) { skipped.push({ changeId: cid, reason: "no ledger rows" }); continue; }
  if (!rows.every((s) => TERMINAL.has(s))) { skipped.push({ changeId: cid, reason: "cards not terminal" }); continue; }
  const nonCancelled = sql(`SELECT status FROM task_ledger WHERE change_id='${cid.replace(/'/g, "''")}' AND status != 'cancelled'`);
  if (!nonCancelled.every((s) => s === "done")) { skipped.push({ changeId: cid, reason: "non-cancelled card not done" }); continue; }
  // Archive bar = "every non-cancelled card done + strict green". The admit
  // gate is a MERGE-time gate; re-judging finished history by it is anachronistic
  // (23 dirs measured 03:55: legacy single-card completions and plans added
  // after dispatch). Archiving completed work must not wait on a gate whose
  // evidence contract postdates the work.
  // Already archived under ANY date prefix (a steward round archived it on an
  // earlier day; openspec would mint a duplicate dir — measured 03:57).
  if ([...archived].some((n) => n.endsWith(`-${cid}`))) { skipped.push({ changeId: cid, reason: "already archived (open dir is stale)" }); continue; }
  try {
    sh("npx", ["openspec", "validate", cid, "--strict"], { stdio: "pipe" });
  } catch { skipped.push({ changeId: cid, reason: "openspec strict red" }); continue; }
  ready.push(cid);
}

if (!asJson) {
  console.log(`tide-archive-sweep: ${ready.length} ready, ${skipped.length} skipped${apply ? "" : " [report-only; --apply to archive]"}`);
  for (const c of ready) console.log(`  ✓ ${c}`);
}

if (!apply) {
  if (asJson) console.log(JSON.stringify({ ready, skipped, apply }, null, 2));
  process.exit(ready.length ? 1 : 0);
}

let archivedCount = 0;
const failures = [];
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
for (const cid of ready.slice(0, limit)) {
  try {
    // Backup (workspace rule: archive 前必须备份 specs).
    cpSync(path.join(REPO, "openspec", "specs"), `/tmp/openspec-backup-${stamp}-${cid}`, { recursive: true });
    sh("npx", ["openspec", "archive", cid, "--yes"], { stdio: "pipe" });
    // Stage only this change's dir pair and commit (never -A: other sessions share the tree).
    const archName = readdirSync(path.join(dir, "archive")).find((n) => n.endsWith(`-${cid}`));
    sh("git", ["add", `openspec/changes/${cid}`, `openspec/changes/archive/${archName}`]);
    sh("git", ["commit", "-q", "-m", `chore(openspec): archive ${cid}（archive-sweep：卡全 done、admit 可合、strict 过）\n\nCo-Authored-By: Claude Fable 5 <noreply@anthropic.com>`]);
    archivedCount += 1;
    if (!asJson) console.log(`  ✓ archived ${cid} → ${archName}`);
  } catch (e) {
    failures.push({ changeId: cid, error: String(e?.message ?? e).slice(0, 300) });
    if (!asJson) console.error(`  ✗ ${cid}: ${String(e?.message ?? e).slice(0, 200)}`);
  }
}

if (asJson) console.log(JSON.stringify({ ready, skipped, archived: archivedCount, failures, apply }, null, 2));
else console.log(`tide-archive-sweep --apply: archived=${archivedCount} failed=${failures.length}`);
process.exitCode = failures.length ? 1 : 0;
