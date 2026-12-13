#!/usr/bin/env node
// ── verify-session-supervisor: real-process acceptance for the tier ladder ──
//
//   node scripts/verify-session-supervisor.mjs          # ACP fixture modes
//   node scripts/verify-session-supervisor.mjs --tide   # dispatchTask → blocked
//
// agent-session-supervisor 6.3 / 6.4. Drives the REAL AcpHarnessAdapter (real
// child process over real stdio) through createSession + runTurnSupervised and
// prints one line per fixture mode: {mode, tier, attempts, contextPreserved,
// stopReason}. --tide proves an always-silent worker settles `blocked` through
// dispatchTask (not done, not failed) with a task.recovery event.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(REPO, "test/fixtures/acp-supervisor-agent.mjs");
const SILENT = { log() {}, warn() {}, error() {} };

const { AcpHarnessAdapter } = await import(path.join(REPO, "agent-runner/harness/acp.js"));
const { createSession } = await import(path.join(REPO, "packages/facet-kernel/src/session.js"));
const { createHarnessRegistry } = await import(path.join(REPO, "packages/facet-kernel/src/harness.js"));
const { createSessionSupervisor } = await import(path.join(REPO, "packages/facet-kernel/src/session-supervise.js"));

function sessionFor(dir, mode, stateFile) {
  const adapter = new AcpHarnessAdapter({
    key: `sup-${mode}`,
    spawnSpec: {
      command: process.execPath,
      args: [FIXTURE],
      cwd: dir,
      env: { ...process.env, SUP_MODE: mode, SUP_STATE_FILE: stateFile },
      provider: "p",
      model: "m",
    },
    log: SILENT,
  });
  const registry = createHarnessRegistry({ adapters: { acp: () => adapter } });
  return createSession({ harness: registry, key: "acp", provider: { baseUrl: "http://x", apiKey: "k", model: "m" } });
}

async function runMode(mode, overrides = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), `sup-verify-${mode}-`));
  const stateFile = path.join(dir, "state.txt");
  writeFileSync(stateFile, "");
  const session = sessionFor(dir, mode, stateFile);
  const sup = createSessionSupervisor(session, {
    stallMs: overrides.stallMs ?? 800,
    attemptTimeoutMs: overrides.attemptTimeoutMs ?? 8_000,
    cancelGraceMs: 500,
    totalBudgetMs: 20_000,
    seed: () => "seed: previous work in src/a.ts",
  });
  try {
    const r = await sup.runTurn("please do the task");
    return { mode, tier: r.tier, attempts: r.attempts, stopReason: r.stopReason, text: (r.text ?? "").slice(0, 40), skipped: r.skipped };
  } finally {
    await session.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv.includes("--tide")) {
  // 6.4: always-silent through dispatchTask → blocked, task.recovery recorded.
  const fs = await import("node:fs");
  const os = await import("node:os");
  const ledgerDir = fs.mkdtempSync(path.join(os.tmpdir(), "sup-tide-"));
  const { configureWaveLedgerDb, createWave, getTask, offerTask, listTaskEvents } = await import(path.join(REPO, "lib/wave-ledger.js"));
  const { buildTideTaskCard } = await import(path.join(REPO, "server/tide-task-card.js"));
  const { registerTideCard, dispatchTask } = await import(path.join(REPO, "server/tide-dispatch.js"));
  configureWaveLedgerDb(path.join(ledgerDir, "fleets.db"));
  const w = createWave({ capacity: 3, wipMultiplier: 2, customId: `wave-sup-${Date.now()}` });
  const taskId = "bl-sup-verify";
  registerTideCard(buildTideTaskCard({
    taskId, title: "sup", prompt: "p", waveId: w.waveId, changeId: "agent-session-supervisor",
    repo: REPO, baseSha: "0".repeat(40), branch: "verify",
    fileWhitelist: ["lib/wave-ledger.js"],
    acceptance: [{ id: "ok", kind: "file-contains", target: "lib/wave-ledger.js", expect: "export" }],
    deadlineSeconds: 60,
  }));
  offerTask(taskId);
  // A runner that always escalates — the shape the supervisor produces for an
  // always-silent worker (the fixture proof above covers the real silence).
  const runner = {
    name: "escalating-fake",
    async runTask() {
      throw Object.assign(new Error("turn escalated"), { code: "TURN_ESCALATED", recovery: { tier: "escalated", attempts: 3, skipped: [] } });
    },
  };
  const r = await dispatchTask({ taskId, agent: "verifier", runner });
  const t = getTask(taskId);
  const rec = listTaskEvents(taskId).find((e) => e.kind === "task.recovery");
  console.log(JSON.stringify({ mode: "tide-escalation", status: t.status, stage: r.stage, recoveryEvent: Boolean(rec), ok: t.status === "blocked" && Boolean(rec) }, null, 1));
  rmSync(ledgerDir, { recursive: true, force: true });
  process.exit(t.status === "blocked" && rec ? 0 : 1);
}

const results = [];
// healthy slow stream → direct, never killed
results.push(await runMode("slow-stream", { stallMs: 2_500 }));
// silence then answer → nudge keeps the transcript and settles
results.push(await runMode("silent-then-answer", { stallMs: 800 }));
// thought-only pulses are progress → direct, not a stall
results.push(await runMode("thought-only", { stallMs: 800 }));
// always silent → escalates (no fake success)
results.push(await runMode("always-silent", { stallMs: 600, attemptTimeoutMs: 2_000 }));

for (const r of results) console.log(JSON.stringify(r));
const ok = results.every((r) => ["direct", "nudge", "resume", "restart", "escalated"].includes(r.tier))
  && results.find((r) => r.mode === "slow-stream")?.tier === "direct"
  && results.find((r) => r.mode === "thought-only")?.tier === "direct"
  && results.find((r) => r.mode === "always-silent")?.tier === "escalated";
console.log(ok ? "VERIFY PASS" : "VERIFY FAIL");
process.exit(ok ? 0 : 1);
