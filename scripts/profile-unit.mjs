#!/usr/bin/env node
// ── Per-file unit timing (the ruler for the 63-minute problem) ──────────────
//
// The unit suite takes ~63 min on a cold runner, and the cost is CONCENTRATED:
// 58 of 489 files spawn a real server or a dsh child, and each pays child boot.
// Node's reporters do not label results with the source file (TAP top-level
// subtests are individual CASES), so the only honest way to rank files is to
// run them one at a time and measure.
//
// This is deliberately a tool, not a CI change: it changes no topology and no
// assertion, so it can be pointed at any subset at any time. The intended use is
// to profile the spawn-heavy files, then decide per file whether to slim its
// boot, move it to its own lane, or leave it — instead of guessing.
//
//   node scripts/profile-unit.mjs                      # auto-select spawn-heavy files
//   node scripts/profile-unit.mjs scripts/test-bots.mjs …  # explicit list
//
// NOTE: never borrow another tree's node_modules for this. These files write
// sqlite stores, and a symlinked dependency tree makes them share one DB with
// whatever else is running — the failure looks like a stable ~300s hang, not a
// lock contention. Copy real deps or run it where they belong.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The tree to profile: the one holding this script by default, or PROFILE_UNIT_ROOT
// when profiling another checkout (the main tree has the real deps).
const REPO = process.env.PROFILE_UNIT_ROOT
  ? path.resolve(process.env.PROFILE_UNIT_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(REPO, "scripts");

const SPAWN_MARKERS = /spawnTestServer|initTaskEngine|attachAgentSession|spawn\(/;

// How long one file may take before we kill it and move on. Without this a
// single hung file stalls the whole leaderboard forever — measured 2026-11-16,
// `test-cell-gateway.mjs` sat 7 minutes with nothing printed, and the only way
// to know where it was stuck was `ps -Ao etime,args | grep "node --test"`.
// `unit-shard.mjs --run` already caps each CASE at 180s; a file total needs its
// own, larger bound because one file carries many cases. A timeout is NOT a
// failure: it says "did not finish inside the budget", which is a different
// verdict with a different follow-up (slim the boot vs fix the assertion).
const FILE_TIMEOUT_MS = (() => {
  const raw = Number(process.env.PROFILE_UNIT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 300_000;
})();

function spawnHeavyFiles() {
  return readdirSync(SCRIPTS)
    .filter((f) => f.startsWith("test-") && f.endsWith(".mjs"))
    .filter((f) => SPAWN_MARKERS.test(readFileSync(path.join(SCRIPTS, f), "utf8")))
    .map((f) => path.join("scripts", f));
}

// A profiler that reports every file as FAILED because deps are missing is
// worse than no profiler: it looks like a product signal. Refuse up front.
{
  const nm = path.join(REPO, "node_modules");
  if (!existsSync(nm)) {
    console.error(
      "node_modules missing here — run this where the deps belong (the main tree), not from a\n" +
        "worktree that borrowed none. Reported timings would be meaningless.",
    );
    process.exit(2);
  }
  if (lstatSync(nm).isSymbolicLink()) {
    console.error(
      "node_modules is a SYMLINK: these suites write sqlite stores, so a borrowed dependency\n" +
        "tree makes them share one DB with whatever else is running. That shows up as a stable\n" +
        "~300s hang, not as a lock error. Copy real deps first.",
    );
    process.exit(2);
  }
}

const files = process.argv.slice(2).length ? process.argv.slice(2) : spawnHeavyFiles();
if (!files.length) {
  console.error("no test files matched");
  process.exit(1);
}

console.log(`profiling ${files.length} file(s) — each in its own process, serially`);
console.log(`per-file budget ${Math.round(FILE_TIMEOUT_MS / 1000)}s (PROFILE_UNIT_TIMEOUT_MS)\n`);
const rows = [];
for (const file of files) {
  const started = Date.now();
  let outcome = "ok";
  const res = spawnSync(process.execPath, ["--test", file], {
    cwd: REPO,
    stdio: "ignore",
    timeout: FILE_TIMEOUT_MS,
    killSignal: "SIGKILL",
    // `node --test <file>` forks the file into its own child process, so killing
    // the direct child (all spawnSync's timeout can do) would leave the real
    // work running and burning CPU while we move on to the next file. Detached
    // puts the child in its own process group; on timeout we kill the group.
    detached: true,
  });
  if (res.error || res.signal) {
    outcome = res.signal ? "timeout" : "fail";
    if (res.signal) {
      try {
        process.kill(-res.pid, "SIGKILL");
      } catch {
        /* group already gone */
      }
    }
  } else if (res.status !== 0) {
    outcome = "fail";
  }
  rows.push({ file, ms: Date.now() - started, outcome });
  const tag = outcome === "ok" ? "ok     " : outcome === "timeout" ? "TIMEOUT" : "FAIL   ";
  process.stdout.write(`${tag} ${String(rows.at(-1).ms).padStart(7)}ms  ${file}\n`);
}

rows.sort((a, b) => b.ms - a.ms);
const total = rows.reduce((n, r) => n + r.ms, 0);
const timedOut = rows.filter((r) => r.outcome === "timeout");
const failed = rows.filter((r) => r.outcome === "fail");
console.log(
  `\ntotal ${(total / 1000).toFixed(1)}s across ${rows.length} file(s)` +
    ` — ok ${rows.length - timedOut.length - failed.length} / fail ${failed.length} / timeout ${timedOut.length}`,
);
if (timedOut.length) {
  console.log(
    `  ⚠ ${timedOut.length} 个文件没在 ${Math.round(FILE_TIMEOUT_MS / 1000)}s 内跑完：` +
      `这不是失败，是「没跑完」——它的耗时只能给下界，榜单里要单独看`,
  );
}
console.log("slowest:");
for (const r of rows.slice(0, 10)) {
  const note = r.outcome === "ok" ? "" : r.outcome === "timeout" ? "   ← 超时，耗时只是下界" : "   ← FAILED";
  console.log(`  ${String((r.ms / 1000).toFixed(1)).padStart(7)}s  ${r.file}${note}`);
}
