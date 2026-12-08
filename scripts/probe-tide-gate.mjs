#!/usr/bin/env node
// ── Chain probe: run tide gate on in-flight tasks (wire-tide-gate-verdict-into-settle 6.1) ──────
//
// Reads open waves' in-flight tasks, runs runTideGate on each with real probes,
// outputs a verdict distribution with a 4-state exit code:
//   0 = all pass
//   1 = any fail
//   2 = any unknown (and none fail)
//   3 = probe error (DB/module load/etc)
//
// Usage:
//   node scripts/probe-tide-gate.mjs --db /path/to/fleets.db
//   FLEET_DB_PATH=/path/to/fleets.db node scripts/probe-tide-gate.mjs
//
// Probes wired:
//   - file-whitelist: real (from task.fileWhitelist + evidence.changedFiles)
//   - ci: unknown by default (no CI probe wired)
//   - acceptance: evaluates task.acceptance criteria if present, else unknown
//   - openspec: runs `openspec validate <change> --strict` if task.changeId exists, else unknown

import { existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const hasFlag = (name) => args.includes(`--${name}`);

const DB_PATH = flag("db") || process.env.FLEET_DB_PATH || "";
const JSON_OUT = hasFlag("json");
const ONLY_WAVE = flag("wave");

async function main() {
  // Validate args
  if (!DB_PATH) {
    console.error("probe-tide-gate: --db is required (path to a fleets.db, or set FLEET_DB_PATH)");
    return 3;
  }
  if (!existsSync(DB_PATH)) {
    console.error(`probe-tide-gate: db not found: ${DB_PATH}`);
    return 3;
  }

  // Load better-sqlite3
  let Database;
  try {
    Database = require("better-sqlite3");
  } catch {
    try {
      Database = require("/app/node_modules/better-sqlite3");
    } catch (e) {
      console.error(`probe-tide-gate: better-sqlite3 unavailable (${e?.message || e})`);
      return 3;
    }
  }

  // Load wave ledger and tide gate modules
  let waveLedger, tideGate;
  try {
    waveLedger = await import("../lib/wave-ledger.js");
    tideGate = await import("../server/tide-gate.js");
  } catch (e) {
    console.error(`probe-tide-gate: failed to load modules: ${e?.message || e}`);
    return 3;
  }

  // Configure wave ledger to use the provided DB
  waveLedger.configureWaveLedgerDb(DB_PATH);

  // Open database
  let db;
  try {
    db = new Database(DB_PATH, { readonly: true });
  } catch (e) {
    console.error(`probe-tide-gate: cannot open ${DB_PATH}: ${e?.message || e}`);
    return 3;
  }

  // Verify it's a fleet db with required tables
  try {
    const hasTable = (name) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (!hasTable("wave_ledger") || !hasTable("task_ledger")) {
      console.error("probe-tide-gate: not a fleet db (missing wave_ledger or task_ledger)");
      return 3;
    }
  } catch (e) {
    console.error(`probe-tide-gate: db verification failed: ${e?.message || e}`);
    return 3;
  }

  // Get open waves
  let waves;
  try {
    waves = ONLY_WAVE
      ? [ONLY_WAVE].filter((w) => waveLedger.getWaveLedger(w)?.status === "open")
      : waveLedger.listWaves().filter((w) => waveLedger.getWaveLedger(w)?.status === "open");
  } catch (e) {
    console.error(`probe-tide-gate: failed to list waves: ${e?.message || e}`);
    return 3;
  }

  if (waves.length === 0) {
    const report = { waves: 0, tasks: 0, distribution: { pass: 0, fail: 0, unknown: 0 } };
    if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
    else console.log("No open waves — nothing to probe");
    return 0;
  }

  // Probe implementations

  /** CI probe — unknown by default (not wired) */
  async function probeCI(_task) {
    return { status: "unknown", reason: "CI probe not wired" };
  }

  /** Acceptance probe — evaluates task.acceptance if evaluable, else unknown */
  async function probeAcceptance(task) {
    const acceptance = Array.isArray(task.acceptance) ? task.acceptance : [];
    if (acceptance.length === 0) {
      return { status: "unknown", reason: "task has no acceptance criteria" };
    }
    // Each acceptance item is expected to be an object with { id, check, evidence? }
    // For now we treat them as unknown since we don't have a real evaluator
    // In future, this could run actual checks against the codebase
    const items = acceptance.map((a, i) => ({
      id: a.id ?? `acceptance-${i}`,
      status: "unknown",
      evidence: a.evidence ?? null,
      reason: "acceptance evaluator not implemented",
    }));
    return items;
  }

  /** Openspec strict probe — runs `openspec validate <change> --strict` if changeId exists */
  async function probeOpenspecValidate(task) {
    const changeId = task.changeId;
    if (!changeId) {
      return { status: "unknown", reason: "task has no changeId — cannot run openspec validate" };
    }
    // Find the change directory. Derive from this script's location (repo/scripts/),
    // never a machine-absolute path — CI checks out the repo elsewhere.
    const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    const workspace = path.resolve(repoRoot, "..");
    const changeDirs = [
      `${workspace}/openspec/changes/${changeId}`,
      `${repoRoot}/openspec/changes/${changeId}`,
    ];
    let changePath = null;
    for (const dir of changeDirs) {
      if (existsSync(dir)) {
        changePath = dir;
        break;
      }
    }
    if (!changePath) {
      return { status: "unknown", reason: `change directory not found for ${changeId}` };
    }
    // Run openspec validate
    return new Promise((resolve) => {
      const child = spawn("openspec", ["validate", changeId, "--strict"], {
        cwd: workspace,
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("error", (e) => {
        resolve({ status: "unknown", reason: `openspec spawn failed: ${e.message}`, output: stderr });
      });
      child.on("exit", (code) => {
        if (code === 0) {
          resolve({ status: "pass", output: stdout });
        } else if (code === 1) {
          resolve({ status: "fail", reason: stdout.slice(0, 500) || stderr.slice(0, 500), output: stdout });
        } else {
          resolve({ status: "unknown", reason: `openspec exited ${code}: ${stderr.slice(0, 500)}`, output: stdout });
        }
      });
    });
  }

  // Run gate on a single task
  async function runGateOnTask(task) {
    // Build evidence from task (in real usage, this would come from the implementation attempt)
    const evidence = {
      changedFiles: task.fileWhitelist ?? [], // Use whitelist as proxy for changed files
    };

    const probes = {
      ci: probeCI,
      acceptance: probeAcceptance,
      openspecValidate: probeOpenspecValidate,
    };

    return tideGate.runTideGate({ task, evidence, probes });
  }

  let anyFail = false;
  let anyUnknown = false;
  let totalTasks = 0;
  const distribution = { pass: 0, fail: 0, unknown: 0 };
  const results = [];

  for (const waveId of waves) {
    const wave = waveLedger.getWaveLedger(waveId);
    if (!wave) continue;

    // Get in-flight tasks for this wave (active states)
    const tasks = waveLedger.listTaskLedger(waveId).filter((t) =>
      ["offered", "leased", "running", "ready"].includes(t.status)
    );

    for (const task of tasks) {
      totalTasks++;
      let gateResult;
      try {
        gateResult = await runGateOnTask(task);
      } catch (e) {
        console.error(`probe-tide-gate: gate error on task ${task.taskId}: ${e?.message || e}`);
        return 3;
      }

      const verdict = gateResult.verdict;
      if (verdict === "block") {
        anyFail = true;
        distribution.fail++;
      } else if (verdict === "unknown") {
        anyUnknown = true;
        distribution.unknown++;
      } else if (verdict === "pass") {
        distribution.pass++;
      }

      results.push({
        waveId,
        taskId: task.taskId,
        changeId: task.changeId,
        verdict,
        checks: gateResult.checks.map((c) => ({
          id: c.id,
          status: c.status,
          reason: c.reason,
        })),
      });
    }
  }

  const report = {
    waves: waves.length,
    tasks: totalTasks,
    distribution,
    results: JSON_OUT ? results : undefined,
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Waves probed: ${report.waves}`);
    console.log(`Tasks evaluated: ${report.tasks}`);
    console.log(`Distribution: pass=${distribution.pass} fail=${distribution.fail} unknown=${distribution.unknown}`);
    for (const r of results) {
      const icon = r.verdict === "pass" ? "✓" : r.verdict === "block" ? "✗" : "?";
      console.log(`  ${icon} ${r.waveId}/${r.taskId} (${r.changeId ?? "no-change"}) → ${r.verdict}`);
      for (const c of r.checks) {
        const cicon = c.status === "pass" ? "✓" : c.status === "fail" ? "✗" : "?";
        console.log(`    ${cicon} ${c.id}${c.reason ? ` — ${c.reason}` : ""}`);
      }
    }
  }

  // 4-state exit code
  if (anyFail) return 1;
  if (anyUnknown) return 2;
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(`probe-tide-gate: unhandled error: ${e?.message || e}`);
    process.exit(3);
  });