// Central batch verification for fast-sprint landings.
//
// A fast-sprint batch merges many packet branches into ONE integration branch;
// verification belongs to that batch (and its landing tree), not to every
// packet's private worktree. This module keeps the kernel side small and
// testable: resolve the mode's `execution.centralVerify` contract, run the
// verifier once on the landing worktree with batch metadata in the environment,
// normalise its JSON verdict, and return a durable evidence record.
//
// The verifier command itself is repository policy (for this repo:
// scripts/tide-sprint-central-verify.mjs, which runs GitHub Actions on a
// snapshot preview). The kernel never fabricates a green verdict: a non-zero
// exit, timeout, or unparseable output is recorded as a failed attempt.

import { spawn } from "node:child_process";

export const CENTRAL_VERIFY_SCHEMA = "tide-sprint-batch-verify/1";

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * Resolve the effective central-verification contract for a sprint run/land.
 * Only modes that opt in with `execution.centralVerify` switch the pipeline
 * from per-packet verify to batch verification; `--verify-command` overrides
 * the configured command without changing the batch semantics.
 */
export function resolveCentralVerify({ modeExecution = null, flags = {}, sprintIntegration = null } = {}) {
  const raw = modeExecution?.centralVerify ?? sprintIntegration?.centralVerify ?? null;
  if (!raw || typeof raw !== "object") return null;
  const override = typeof flags?.["verify-command"] === "string" ? flags["verify-command"].trim() : "";
  const command = override || String(raw.command ?? "").trim();
  if (!command) return null;
  return {
    command,
    timeoutMs: positiveInt(raw.timeoutMs, 1_800_000),
    batchSize: positiveInt(raw.batchSize, 6),
    required: raw.required !== false,
    source: override ? "flag" : "mode",
  };
}

/** Parse the last JSON object emitted by a verifier without trusting its exit code. */
export function parseVerifierJson(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return null;
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch { /* keep scanning earlier lines */ }
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch { /* not JSON */ }
  return null;
}

function runVerifierCommand({ command, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("/bin/sh", ["-c", command], {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (err) {
      resolve({ ok: false, status: null, timedOut: false, stdout: "", stderr: "", error: String(err?.message ?? err) });
      return;
    }
    let stdout = "";
    let stderr = "";
    const maxBuffer = 4 * 1024 * 1024;
    const append = (current, chunk) => {
      const next = current + chunk.toString("utf8");
      return next.length > maxBuffer ? next.slice(-maxBuffer) : next;
    };
    let settled = false;
    let timedOut = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: !result.timedOut && result.status === 0,
        status: result.status ?? null,
        timedOut: Boolean(result.timedOut),
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error: result.error ? String(result.error?.message ?? result.error) : null,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      // `detached` puts the shell and its children in their own process group;
      // kill the group so a timed-out snapshot/CI waiter cannot keep running.
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch { /* ignore */ }
      finish({ status: null, timedOut: true, error: "timeout" });
    }, Math.max(1000, Number(timeoutMs) || 1_800_000));
    child.stdout?.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr?.on("data", (chunk) => { stderr = append(stderr, chunk); });
    child.on("error", (err) => finish({ status: null, timedOut, error: err }));
    child.on("close", (code) => finish({ status: code, timedOut, error: timedOut ? "timeout" : null }));
  });
}

/**
 * Run the central verifier once on a worktree and return a durable evidence
 * record. `runner` is injectable for tests; the default spawns `/bin/sh -c`.
 */
export async function runCentralVerify({
  sprintId = null,
  batchId = null,
  packetIds = [],
  worktree,
  verifiedCommit = null,
  command,
  timeoutMs = 1_800_000,
  env = process.env,
  runner = runVerifierCommand,
  now = Date.now,
} = {}) {
  const startedAtMs = now();
  const startedAt = new Date(startedAtMs).toISOString();
  const budgetMs = positiveInt(timeoutMs, 1_800_000);
  const childEnv = {
    ...process.env,
    ...(env || {}),
    TIDE_SPRINT_ID: String(sprintId ?? ""),
    TIDE_SPRINT_BATCH_ID: String(batchId ?? ""),
    TIDE_SPRINT_PACKET_IDS: (Array.isArray(packetIds) ? packetIds : []).join(","),
    TIDE_SPRINT_VERIFY_COMMIT: String(verifiedCommit ?? ""),
    // Leave the verifier room to cancel remote work and clean temp refs before
    // the kernel kills the whole process group.
    TIDE_SPRINT_VERIFY_TIMEOUT_MS: String(Math.max(30_000, budgetMs - 120_000)),
  };
  let result;
  try {
    result = await runner({
      command,
      cwd: worktree,
      env: childEnv,
      timeoutMs: budgetMs,
    });
  } catch (err) {
    result = { ok: false, status: null, timedOut: false, stdout: "", stderr: "", error: String(err?.message ?? err) };
  }
  const finishedAtMs = now();
  const timedOut = Boolean(result?.timedOut);
  const exitCode = Number.isInteger(result?.status) ? result.status : null;
  const ok = Boolean(result?.ok) && !timedOut && exitCode === 0;
  const parsed = parseVerifierJson(result?.stdout);
  const finalOk = ok && parsed?.ok !== false;
  const output = [result?.stderr, result?.stdout].filter(Boolean).join("\n").trim();
  return {
    schema: CENTRAL_VERIFY_SCHEMA,
    sprintId,
    batchId,
    packetIds: Array.isArray(packetIds) ? [...packetIds] : [],
    command: String(command ?? ""),
    verifiedCommit,
    status: finalOk ? "passed" : timedOut ? "timeout" : "failed",
    ok: finalOk,
    exitCode,
    timedOut,
    error: result?.error ? String(result.error).slice(0, 500) : null,
    startedAt,
    finishedAt: new Date(finishedAtMs).toISOString(),
    durationMs: Math.max(0, finishedAtMs - startedAtMs),
    outputTail: output.slice(-2000),
    verifier: parsed,
  };
}

export default {
  CENTRAL_VERIFY_SCHEMA,
  resolveCentralVerify,
  parseVerifierJson,
  runCentralVerify,
};