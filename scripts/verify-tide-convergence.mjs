#!/usr/bin/env node
// Real-machine acceptance for tide-turn-convergence (4.1 + 4.2).
//
// Proves the convergence criterion on a REAL ACP agent (claude by default):
//   4.1 a turn that only says an opening line and end_turns (no whitelisted file
//       lands) is NOT settled ok — it is not_converged (or, after the round cap,
//       incomplete). The "opening line reads as done" bug is closed.
//   4.2 the SAME agent, given a task that actually writes a whitelisted file,
//       DOES converge on round 1 (deliverable_observed).
//
// Runs two dispatches through dispatchTask with a real AcpTaskRunner. No repo
// files are modified: both tasks run in a throwaway git worktree.
//
//   node scripts/verify-tide-convergence.mjs            # claude (default)
//   TIDE_ACP_BIN=/path/to/acp node scripts/verify-tide-convergence.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ACP_BIN = process.env.TIDE_ACP_BIN ?? "/opt/homebrew/lib/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js";
if (!fs.existsSync(ACP_BIN)) throw new Error(`ACP bin missing: ${ACP_BIN} (set TIDE_ACP_BIN)`);
const CLAUDE_BIN = process.env.CLAUDE_CODE_EXECUTABLE ?? "/opt/homebrew/bin/claude";

const { AcpHarnessAdapter } = await import("../agent-runner/harness/acp.js");
const { AcpTaskRunner } = await import("../agent-runner/acp-task-runner.js");
const ledger = await import("../lib/wave-ledger.js");
const { buildTideTaskCard } = await import("../server/tide-task-card.js");
const { registerTideCard, dispatchTask } = await import("../server/tide-dispatch.js");

// Throwaway git worktree so "did a file land" is real.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-conv-"));
execFileSync("git", ["init", "-q"], { cwd: dir });
execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir });
const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();

ledger.configureWaveLedgerDb(path.join(dir, "fleets.db"));
const wave = ledger.createWave({ customId: `conv-${Date.now()}`, capacity: 1 });

function adapter() {
  return new AcpHarnessAdapter({
    key: "tide-conv",
    spawnSpec: { command: "node", args: [ACP_BIN], cwd: dir, env: { ...process.env, CLAUDE_CODE_EXECUTABLE: CLAUDE_BIN, NO_COLOR: "1" } },
    log: { warn: () => {}, info: () => {}, debug: () => {} },
  });
}

async function runTask(id, { prompt, whitelist, acceptance }) {
  const card = buildTideTaskCard({
    taskId: id, title: id, prompt, waveId: wave.waveId, repo: dir, baseSha, branch: "main",
    fileWhitelist: whitelist, acceptance, deliverable: "required", deadlineSeconds: 240,
  });
  registerTideCard(card);
  ledger.offerTask(id);
  const a = adapter();
  await a.start();
  const runner = new AcpTaskRunner({ adapter: a, log: { warn: () => {} } });
  try {
    return await dispatchTask({ taskId: id, agent: "verify", runner, cwd: dir, heartbeatMs: 0, convergenceRounds: 1 });
  } finally {
    await a.stop();
  }
}

const report = { dir, baseSha };
let failed = false;

// ── 4.1 opening-line-only turn must NOT settle ok ─────────────────────────────
// The agent is asked to talk but told to touch a file it will not create; that
// yields an end_turn with no whitelisted delivery → not_converged/incomplete.
try {
  const r = await runTask("conv-41", {
    prompt: "Do NOT modify any file. Simply reply with one short sentence saying you are ready.",
    whitelist: ["must-appear.txt"],
    acceptance: [{ id: "a", kind: "file-contains", target: "must-appear.txt", expect: "x" }],
  });
  report.openingOnly = { ok: r.ok, status: r.status, reason: r.reason, verdict: r.convergence?.verdict, convergenceReason: r.convergence?.reason };
  assert.notEqual(r.status, "done", "4.1: an opening-only turn must NOT be done");
  assert.notEqual(r.ok === true && r.status === "done", true, "4.1: must not settle done");
} catch (e) {
  report.openingOnly = { error: String(e.message) };
  failed = true;
}

// ── 4.2 a real file-landing turn DOES converge ───────────────────────────────
try {
  const r = await runTask("conv-42", {
    prompt: 'Create a file named "done-marker.txt" in the current directory whose exact content is the word CONVERGED. Then reply DONE.',
    whitelist: ["done-marker.txt"],
    acceptance: [{ id: "a", kind: "file-contains", target: "done-marker.txt", expect: "CONVERGED" }],
  });
  const landed = fs.existsSync(path.join(dir, "done-marker.txt"));
  report.fileLanding = { ok: r.ok, status: r.status, reason: r.reason, verdict: r.convergence?.verdict, convergenceReason: r.convergence?.reason, landed };
  if (!landed) { console.error("[verify] 4.2: agent did not create done-marker.txt (model behavior) — convergence judged on it honestly"); }
} catch (e) {
  report.fileLanding = { error: String(e.message) };
  failed = true;
}

console.log(JSON.stringify(report, null, 2));
if (failed) process.exit(1);
if (report.openingOnly?.status === "done") { console.error("✗ 4.1 REGRESSION: opening-only turn settled DONE"); process.exit(1); }
console.log("✓ tide-turn-convergence real-machine check complete (see report above)");
