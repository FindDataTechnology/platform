#!/usr/bin/env node
// ── Chain probe: run tide gate on in-flight tasks (wire-tide-gate-verdict-into-settle 6.1) ──
//
// Reads open waves' in-flight tasks, runs runTideGate on each with the SAME
// evidence and evaluator the dispatch path uses, and outputs a verdict
// distribution with a 4-state exit code:
//   0 = all pass
//   1 = any fail (verdict "block")
//   2 = any unknown / env_gated_pending (and none fail)
//   3 = probe error (DB/module load/etc)
//
// The probe judges; it never rewrites. Evidence is collected the way
// server/tide-dispatch.js collects it for a real settle:
//   changedFiles  probeDeliverable()'s `anyFiles` — a REAL git read of the
//                 worktree (base diff + untracked). Absent when the worktree
//                 cannot be read, which makes file-whitelist `unknown`, never
//                 a circular "the whitelist is inside the whitelist" pass.
//   workspace     the task's repo path — the root acceptance reads real files in.
//   acceptance    the real evaluator (server/tide-acceptance-probe.js →
//                 facet-acceptance package), not a stub.
//   ci            the dispatch path resolves CI in three ordered layers:
//                 (1) a verdict file (--ci-verdict / TIDE_CI_VERDICT_FILE),
//                 (2) a github.com slug on the task, (3) the checkout's own
//                 `github` remote (electrify-tide-gate 1.2). This read-only
//                 probe has the first layer only: with no verdict file it
//                 reports ci `unknown`, never a green from the other two.
//   openspec      `openspec validate <change> --strict` for change-bound tasks.
//
// Usage:
//   node scripts/probe-tide-gate.mjs --db /path/to/fleets.db [--wave <id>] [--json]
//        [--ci-verdict /path/to/verdict.json]
//   FLEET_DB_PATH=/path/to/fleets.db TIDE_CI_VERDICT_FILE=/path/v.json node scripts/probe-tide-gate.mjs

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { probeDeliverable } from "../server/tide-convergence.js";
// The worktree-read reason set and the anyFiles mapping live in
// server/tide-gate.js (3.2) so this probe and the dispatch lane cannot drift:
// any reason outside that set means "could not judge", and changedFiles must
// stay absent rather than become [].
import { changedFilesFromDeliverable } from "../server/tide-gate.js";

const require = createRequire(import.meta.url);
const SELF = fileURLToPath(import.meta.url);

/** Map a gate verdict onto the probe's distribution bucket. Pure. */
export function bucketOf(verdict) {
  if (verdict === "pass") return "pass";
  if (verdict === "block" || verdict === "fail") return "fail";
  if (verdict === "env_gated_pending") return "envGatedPending";
  return "unknown";
}

/**
 * Four-state exit code from a distribution. Pure, and the ONLY place the mapping
 * lives: fail outranks unknown (a red must page even if other tasks are
 * unjudged), and an env-gated tail is never green.
 */
export function exitCodeFor(distribution = {}) {
  if (Number(distribution.fail ?? 0) > 0) return 1;
  if (Number(distribution.unknown ?? 0) > 0 || Number(distribution.envGatedPending ?? 0) > 0) return 2;
  return 0;
}

/**
 * Pure: is this source line a real module import of the pre-split acceptance
 * path? Plain string mentions (build-manifest entry, shim-agreement reader) are
 * NOT imports — the card-1.2 scenario excludes the shim. Composed so this
 * helper's own source never matches the detector's needle.
 */
export function isLegacyAcceptanceImport(text) {
  const line = String(text ?? "");
  const p = "facet" + "/acceptance";
  if (!line.includes(p)) return false;
  return new RegExp(`\\b(?:from|import|require)\\s*\\(?\\s*["'][^"']*${p}[^"']*["']`).test(line);
}

/**
 * Card-1.2's grep made executable: every reference to the pre-split acceptance
 * path left in server/ scripts/ lib/ (the shim under facet/ is intentionally
 * out of scope). Pure — same tree, same list. `isImport` separates a consumer
 * that drifted back to the old path (a boundary violation) from a mention of
 * the shim kept for one-version compatibility (excluded by the spec).
 */
export function legacyAcceptanceRefs(root = path.resolve(path.dirname(SELF), "..")) {
  const hits = [];
  // Composed so the detector's own source does not match its needle.
  const needle = "facet" + "/acceptance";
  const scan = (dir, rel) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (abs === SELF) continue; // the probe is the detector, not a consumer
      if (entry.isDirectory()) scan(abs, name);
      else if (entry.isFile() && /\.(?:js|mjs|cjs)$/.test(entry.name)) {
        readFileSync(abs, "utf8").split("\n").forEach((line, i) => {
          if (line.includes(needle)) hits.push({ file: name, line: i + 1, text: line.trim(), isImport: isLegacyAcceptanceImport(line) });
        });
      }
    }
  };
  for (const d of ["server", "scripts", "lib"]) scan(path.join(root, d), d);
  return hits;
}

/** Real changed-file set for one task, or null when the worktree is unreadable. */
export function changedFilesOf(task) {
  const d = probeDeliverable({
    cwd: task?.repo ?? null,
    baseSha: task?.baseSha ?? null,
    fileWhitelist: Array.isArray(task?.fileWhitelist) ? task.fileWhitelist : [],
  });
  return changedFilesFromDeliverable(d);
}

/**
 * CI probe from a verdict file. The file is a real CI result captured by the
 * host (`{status}` for the whole run, or `{tasks: {<taskId>: {status}}}` per
 * task). Missing/unreadable file = unwired probe = the gate's own `unknown`.
 */
export function ciProbeFromFile(file) {
  if (!file) return null;
  let raw = null;
  let readError = null;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    readError = String(e?.message ?? e);
  }
  return async (task) => {
    if (readError) return { status: "unknown", reason: `CI verdict file unreadable: ${readError}` };
    const perTask = raw?.tasks && typeof raw.tasks === "object" ? raw.tasks[task?.taskId] : null;
    const v = perTask ?? raw;
    const status = v?.status === "pass" || v?.status === "fail" ? v.status : "unknown";
    return {
      status,
      runId: v?.runId ?? null,
      url: v?.url ?? null,
      reason: status === "pass" ? null : (v?.reason ?? `CI verdict unavailable in ${path.basename(file)}`),
    };
  };
}

async function main(args = process.argv.slice(2)) {
  const flag = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const hasFlag = (name) => args.includes(`--${name}`);

  const DB_PATH = flag("db") || process.env.FLEET_DB_PATH || "";
  const JSON_OUT = hasFlag("json");
  const ONLY_WAVE = flag("wave");
  const CI_FILE = flag("ci-verdict") || process.env.TIDE_CI_VERDICT_FILE || null;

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

  // Load wave ledger, tide gate and the REAL acceptance evaluator binding
  let waveLedger, tideGate, acceptanceProbe;
  try {
    waveLedger = await import("../lib/wave-ledger.js");
    tideGate = await import("../server/tide-gate.js");
    acceptanceProbe = await import("../server/tide-acceptance-probe.js");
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
  } finally {
    db.close();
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
    const legacyRefs = legacyAcceptanceRefs();
    const report = {
      waves: 0,
      tasks: 0,
      distribution: { pass: 0, fail: 0, unknown: 0, envGatedPending: 0 },
      acceptanceBoundary: { legacyRefs, legacyImports: legacyRefs.filter((h) => h.isImport) },
    };
    if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
    else console.log("No open waves — nothing to probe");
    return 0;
  }

  // Real openspec strict probe: runs the CLI for change-bound tasks.
  async function probeOpenspecValidate(task) {
    const changeId = task.changeId;
    if (!changeId) {
      return { status: "unknown", reason: "task has no changeId — cannot run openspec validate" };
    }
    const repoRoot = path.resolve(path.dirname(SELF), "..");
    const workspace = path.resolve(repoRoot, "..");
    const changeDirs = [
      `${workspace}/openspec/changes/${changeId}`,
      `${repoRoot}/openspec/changes/${changeId}`,
    ];
    const changePath = changeDirs.find((dir) => existsSync(dir));
    if (!changePath) {
      return { status: "unknown", reason: `change directory not found for ${changeId}` };
    }
    // Run from the tree that OWNS `openspec/changes` (the ancestor three levels
    // up), not from wherever the probe was launched: `openspec validate` resolves
    // the change relative to its cwd, so a wrong cwd reads as "not found".
    const changeRoot = path.resolve(changePath, "../../..");
    return new Promise((resolve) => {
      const child = spawn("openspec", ["validate", changeId, "--strict"], {
        cwd: changeRoot,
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
        if (code === 0) resolve({ status: "pass", output: stdout });
        else if (code === 1) resolve({ status: "fail", reason: stdout.slice(0, 500) || stderr.slice(0, 500), output: stdout });
        else resolve({ status: "unknown", reason: `openspec exited ${code}: ${stderr.slice(0, 500)}`, output: stdout });
      });
    });
  }

  const ciProbe = ciProbeFromFile(CI_FILE);

  async function runGateOnTask(task, changedFiles) {
    const evidence = {
      // No turn output / exit code exists in a ledger probe: those criteria
      // read `unknown` (honest), never a fabricated pass.
      changedFiles,
      workspace: typeof task.repo === "string" && task.repo ? task.repo : null,
    };
    const probes = {
      acceptance: acceptanceProbe.buildAcceptanceProbe(task, evidence),
      openspecValidate: probeOpenspecValidate,
    };
    if (ciProbe) probes.ci = ciProbe;
    return tideGate.runTideGate({ task, evidence, probes });
  }

  const distribution = { pass: 0, fail: 0, unknown: 0, envGatedPending: 0 };
  const results = [];

  for (const waveId of waves) {
    // Get in-flight tasks for this wave (active states). `ready` is included on
    // purpose: it is exactly "ran, not verified" — the pool the gate exists for.
    const tasks = waveLedger.listTaskLedger(waveId).filter((t) =>
      ["offered", "leased", "running", "ready"].includes(t.status),
    );

    for (const task of tasks) {
      // One real read of the worktree per task; the same value feeds the gate
      // and the report, so the printed evidence is the judged evidence.
      const changedFiles = changedFilesOf(task);
      let gateResult;
      try {
        gateResult = await runGateOnTask(task, changedFiles);
      } catch (e) {
        console.error(`probe-tide-gate: gate error on task ${task.taskId}: ${e?.message || e}`);
        return 3;
      }

      const verdict = gateResult.verdict;
      distribution[bucketOf(verdict)] += 1;
      results.push({
        waveId,
        taskId: task.taskId,
        changeId: task.changeId,
        status: task.status,
        verdict,
        changedFiles,
        checks: gateResult.checks.map((c) => ({ id: c.id, status: c.status, reason: c.reason })),
      });
    }
  }

  const legacyRefs = legacyAcceptanceRefs();
  const legacyImports = legacyRefs.filter((h) => h.isImport);
  const report = {
    waves: waves.length,
    tasks: results.length,
    distribution,
    exitCode: exitCodeFor(distribution),
    acceptanceBoundary: { legacyRefs, legacyImports },
    results: JSON_OUT ? results : undefined,
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Waves probed: ${report.waves}`);
    console.log(`Tasks evaluated: ${report.tasks}`);
    console.log(`Distribution: pass=${distribution.pass} fail=${distribution.fail} unknown=${distribution.unknown} env_gated_pending=${distribution.envGatedPending}`);
    console.log(`Acceptance import boundary: ${legacyImports.length} import(s) to ${legacyRefs.length - legacyImports.length} shim mention(s) (shim excluded by spec)`);
    for (const h of legacyImports) console.log(`  ! ${h.file}:${h.line}  ${h.text}`);
    for (const r of results) {
      const icon = r.verdict === "pass" ? "✓" : r.verdict === "block" ? "✗" : "?";
      console.log(`  ${icon} ${r.waveId}/${r.taskId} (${r.changeId ?? "no-change"}) [${r.status}] → ${r.verdict}`);
      for (const c of r.checks) {
        const cicon = c.status === "pass" ? "✓" : c.status === "fail" ? "✗" : "?";
        console.log(`    ${cicon} ${c.id}${c.reason ? ` — ${c.reason}` : ""}`);
      }
    }
  }

  return report.exitCode;
}

// Only run when executed, so the pure helpers above are importable by tests.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF)) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(`probe-tide-gate: unhandled error: ${e?.message || e}`);
      process.exit(3);
    });
}
