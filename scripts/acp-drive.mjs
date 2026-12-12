#!/usr/bin/env node
// ── acp-drive: run an ACP worker to completion WITH self-correction ──────────
//
// ⚠️ OLD POLICY, NOT THE RECOVERY STRATEGY (agent-session-supervisor 6.5):
// the tiered recovery that replaced this ad-hoc loop lives in
// `packages/facet-kernel/src/session-supervise.js` (`runTurnSupervised`:
// direct → nudge → resume → restart → escalated, capability-driven, with a
// total budget). This script keeps ONE seeded restart pass for callers that
// still drive raw ACP processes by hand; migration entry = call
// `runTurnSupervised(session, text, { seed })` on a kernel session instead.
//
// The manual loop (spawn worker → tail logs → notice it wedged at 0% CPU for
// 16 min → kill → re-task by hand) is exactly what a driver should own
// (dogfood D2: "worker exit must settle + report"). This wraps an ACP worker
// with two reliability layers the user asked for:
//
//   1. STALL DETECTION — a worker that produces no file change, no new real
//      (non-tool) log line, and ~0% CPU for STALL_MS is wedged, not thinking.
//      We kill it and retry with a CORRECTIVE taskfile that says what stalled,
//      instead of waiting forever.
//   2. OUTPUT GATE — "the worker said it's done" is never trusted (D1). On
//      completion we run a caller-supplied check (a file must exist / a command
//      must pass); a green check is the only "done". A failed check retries
//      with a corrective note naming the missing proof.
//
// Bounded retries. Every attempt + verdict is logged to a JSON ledger so the
// run is auditable (mirrors the tide task_events posture).
//
//   node scripts/acp-drive.mjs \
//     --harness doubao --workdir /tmp/paas-x --task /tmp/task.txt \
//     --check "node --test scripts/x.test.mjs" --tag impl1 --max-retries 3 \
//     [--stall-ms 240000] [--max-ms 2400000]
//
// Exit 0 = a completion whose --check passed. Non-zero = exhausted retries.
//
// Local execution hygiene (openspec: tide-local-execution-hygiene 2.1/2.2): the
// ledger, the corrective taskfiles and the attempt log all live inside ONE
// withTempDir, so a run that exits early, throws, or is interrupted leaves no
// `acp-drive-*` / `task-*-retry*` residue behind. The worker is spawned
// detached (it must lead its own process group so a stall can kill the group),
// and is therefore REGISTERED: the exit/SIGINT/SIGTERM hook kills that group
// even when this parent dies without finishing the loop.
// FACET_KEEP_TMP=1 keeps the run dir (and prints it) for post-mortems.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  keepTmp,
  registerChildProcess,
  sweepStaleQuietly,
  unregisterChildProcess,
  withTempDir,
} from "../lib/temp-registry.mjs";

const arg = (n, d = null) => { const i = process.argv.indexOf(`--${n}`); return i === -1 ? d : process.argv[i + 1]; };
const harness = arg("harness", "doubao");
const workdir = path.resolve(arg("workdir") || ".");
const taskFile = arg("task");
const check = arg("check"); // a shell command; exit 0 = proof
const tag = arg("tag", "drive");
const maxRetries = Number(arg("max-retries", "1")); // 6.5: one seeded restart only; tiered recovery lives in session-supervise
const stallMs = Number(arg("stall-ms", String(4 * 60 * 1000)));
const maxMs = Number(arg("max-ms", String(40 * 60 * 1000)));
// The launcher is an external script (not shipped in this repo). The override
// exists so the hygiene checks can drive a stub worker instead of a real
// harness — the process/registry lifecycle under test is identical.
const launcher = process.env.FACET_ACP_LAUNCHER || "/tmp/run-worker-tracked.sh";

if (!taskFile || !existsSync(taskFile)) { console.error("acp-drive: --task file required"); process.exit(2); }
const baseTask = readFileSync(taskFile, "utf8");
// The launcher's own per-attempt log stays where the LAUNCHER writes it
// (`tmpdir()/acp-out-<tag>.log`, hardcoded in the external script); acp-drive
// only reads it for progress. It is deleted at the end of the run below.
const outPath = path.join(tmpdir(), `acp-out-${tag}.log`);
// The ledger moves into the run's withTempDir (assigned there); until then the
// logger is a no-op so a failure before setup cannot write into a dead path.
let ledger = null;
const log = (o) => { if (ledger) appendFileSync(ledger, `${JSON.stringify({ t: Date.now(), ...o })}\n`); };

// Real progress = the worktree changed OR a new non-tool line appeared. doubao
// prints "[doubao:tool] 继续处理任务中" repeatedly while merely *turning*; those
// lines are NOT progress and must not mask a stall.
function fingerprint() {
  let git = "";
  try { git = execFileSync("git", ["status", "--short"], { cwd: workdir, encoding: "utf8" }).replace(/^\?\?.*$/gm, ""); } catch {}
  let real = "";
  if (existsSync(outPath)) {
    real = readFileSync(outPath, "utf8").split("\n").filter((l) => l && !l.includes("[doubao:tool]") && !l.includes("[claude:tool]")).length.toString();
  }
  return `${git.length}:${real}`;
}

function cpuIdle(pid) {
  try {
    const s = execFileSync("ps", ["-o", "%cpu=", "-p", String(pid)], { encoding: "utf8" }).trim();
    return Number(s || "0") < 0.5;
  } catch { return true; }
}

function runOnce() {
  return new Promise((resolve) => {
    // The tracked launcher writes the done-marker + the per-attempt log; reuse it.
    // Explicitly inherit PATH (no more bash -lc which drops PATH).
    const child = spawn(launcher, [harness, taskFile, workdir, tag], {
      stdio: ["ignore", "pipe", "pipe"],
      // detached => the worker leads its own process GROUP, which is what makes
      // the stall/timeout kill (`kill(-pid)`) reach the worker's own children.
      // The cost of detached is exactly the orphan risk this change closes:
      // the pid goes into the registry, so the exit hook kills the group even
      // if this parent dies mid-attempt.
      detached: true,
      env: { ...process.env, PATH: process.env.PATH },
    });
    registerChildProcess(child, { group: true });
    child.unref();

    // Heartbeat watchdog: read stdout for {type:"heartbeat",pid,timestamp} lines
    let lastHeartbeat = Date.now();
    const SOFT_KILL_MS = 30_000;          // 30s no heartbeat → SIGTERM
    const HARD_KILL_MS = 10_000;          // +10s no response → SIGKILL

    const heartbeatIv = setInterval(() => {
      const now = Date.now();
      if (now - lastHeartbeat > SOFT_KILL_MS) {
        // Soft kill
        try { process.kill(-child.pid, "SIGTERM"); } catch {}
        // Schedule hard kill
        setTimeout(() => {
          try { process.kill(-child.pid, "SIGKILL"); } catch {}
          try { execFileSync("pkill", ["-9", "-f", `paas-${tag}`]); } catch {}
        }, HARD_KILL_MS);
      }
    }, 5000);

    child.stdout.on("data", (chunk) => {
      const lines = chunk.toString().split("\n");
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.type === "heartbeat") {
            lastHeartbeat = Date.now();
          }
        } catch {
          // Not a heartbeat line, append to log
          appendFileSync(outPath, line + "\n");
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      appendFileSync(outPath, chunk.toString());
    });

    const start = Date.now();
    let lastFp = fingerprint();
    let lastProgressAt = Date.now();
    let lastCpuCheck = 0;
    const iv = setInterval(() => {
      const fp = fingerprint();
      if (fp !== lastFp) { lastFp = fp; lastProgressAt = Date.now(); }
      const now = Date.now();
      // CPU check throttled (spawning ps every tick is wasteful).
      let idle = true;
      if (now - lastCpuCheck > stallMs / 2) { lastCpuCheck = now; try { idle = cpuIdle(child.pid); } catch { idle = true; } }
      const stalledFor = now - lastProgressAt;
      const overTime = now - start > maxMs;
      if ((stalledFor > stallMs && idle) || overTime) {
        clearInterval(iv);
        clearInterval(heartbeatIv);
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
        try { execFileSync("pkill", ["-9", "-f", `paas-${tag}`]); } catch {}
        resolve({ outcome: overTime ? "timeout" : "stalled", ms: now - start, outPath });
      }
    }, 15000);
    child.on("exit", () => {
      clearInterval(iv);
      clearInterval(heartbeatIv);
      unregisterChildProcess(child.pid);
      resolve({ outcome: "exited", ms: Date.now() - start, outPath });
    });
    // A missing/unexecutable launcher used to be an UNCAUGHT 'error' event —
    // the driver died with a stack instead of reporting "no worker". Both the
    // stall judge and the ledger are pointless if spawn itself failed.
    child.on("error", (e) => {
      clearInterval(iv);
      clearInterval(heartbeatIv);
      unregisterChildProcess(child.pid);
      resolve({ outcome: "spawn-error", ms: Date.now() - start, outPath, reason: e?.message || String(e) });
    });
  });
}

function checkPasses() {
  if (!check) return { ok: true, why: "no --check given" };
  try {
    // NOT a login shell (`-lc`): that drops the caller's PATH and node/npx go
    // missing. Inherit this process's env (which has node) and use a plain sh.
    const out = execFileSync("bash", ["-c", check], { cwd: workdir, env: { ...process.env, PATH: process.env.PATH }, encoding: "utf8", timeout: 5 * 60 * 1000 });
    return { ok: true, why: (out || "").trim().split("\n").slice(-1)[0] || "check passed" };
  } catch (e) {
    return { ok: false, why: ((e.stdout || "") + (e.stderr || "")).trim().split("\n").slice(-2).join(" | ") || `exit ${e.status}` };
  }
}

// ── the attempt loop, inside ONE run dir ────────────────────────────────────
// `process.exit()` inside the callback would skip withTempDir's `finally`, so
// the loop RETURNS a code and the process exits after the dir is gone.
await sweepStaleQuietly(); // next run's hygiene for the previous crash
const exitCode = await withTempDir(
  async (runDir) => {
    ledger = path.join(runDir, `ledger-${tag}.jsonl`);
    let corrective = "";
    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      const taskPath = attempt === 1 ? taskFile : path.join(runDir, `task-${tag}-retry${attempt}.txt`);
      if (attempt > 1) writeFileSync(taskPath, `${baseTask}\n\n--- CORRECTIVE (attempt ${attempt}) ---\n${corrective}\n`);
      console.log(`[acp-drive] attempt ${attempt}/${maxRetries} (${harness}) workdir=${workdir}`);
      log({ event: "attempt", attempt, taskPath });

      const r = await runOnce();
      console.log(`[acp-drive] attempt ${attempt} → ${r.outcome} after ${Math.round(r.ms / 1000)}s`);
      log({ event: "attempt-end", attempt, outcome: r.outcome, ms: r.ms });
      if (r.outcome === "spawn-error") {
        // No worker at all (launcher missing/unexecutable): retrying the same
        // spawn cannot help, so say it once and fail the run.
        console.error(`[acp-drive] ✗ 无法启动 worker（${launcher}）：${r.reason}`);
        log({ event: "spawn-error", attempt, reason: r.reason });
        return 3;
      }

      if (r.outcome === "timeout") {
        corrective = `上次运行超时（${Math.round(r.ms / 1000)}s）。缩小范围，只做 --task 里最小的一片，别装依赖/别跑全量。`;
        continue;
      }
      // exited or stalled: judge by the OUTPUT gate, never by the worker's word.
      const g = checkPasses();
      log({ event: "check", attempt, ok: g.ok, why: g.why });
      if (r.outcome === "exited" && g.ok) {
        console.log(`[acp-drive] ✓ done (attempt ${attempt}): ${g.why}`);
        log({ event: "done", attempt });
        return 0;
      }
      corrective = r.outcome === "stalled"
        ? `上次在 ${Math.round(r.ms / 1000)}s 后卡住（0% CPU 无产出）——很可能在跑 npm install / 等网络 / 读整仓。别做这些：用已存在的 node_modules、只碰 --task 指定的文件、跑 --task 里给的命令。输出检查未过：${g.why}`
        : `运行结束了但输出检查没过：${g.why}。把这条当成未完成，补上缺失的文件/命令产出。`;
      console.log(`[acp-drive] attempt ${attempt} not accepted: ${g.why}`);
    }

    console.error(
      keepTmp()
        ? `[acp-drive] ✗ exhausted ${maxRetries} attempts; ledger kept at ${ledger} (FACET_KEEP_TMP=1)`
        : `[acp-drive] ✗ exhausted ${maxRetries} attempts; ledger removed with the run dir (FACET_KEEP_TMP=1 keeps it)`,
    );
    log({ event: "exhausted", maxRetries });
    return 1;
  },
  { prefix: "acp-drive-" },
);
// The per-attempt log belongs to this tag only; left behind, the NEXT run reads
// it as a fresh "real progress" count and cannot see a stall on its first tick.
if (!keepTmp()) {
  try {
    rmSync(outPath, { force: true });
  } catch {
    /* nothing to remove */
  }
}
process.exit(exitCode);
