// Real baseline-arm execution for cross-mode benchmarks.
//
// Tide arms are real sprint runs tagged with `benchmark:{benchmarkId,taskId,arm}`.
// Baseline arms run a single coding-agent session in an isolated git worktree of
// the task repo, commit the resulting diff, run the task verify command, and
// persist a strict sprint-shaped record so the same evaluator can judge both.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const BASELINE_RECORD_SCHEMA = "tide-benchmark-baseline-record/1";
export const RUNTIME_ARTIFACT_FILES = new Set([".facet-acp-sessions.json", ".facet-chat-session.json"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function safeName(value) {
  return String(value ?? "").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 120);
}

export function benchmarkStoreDir(planId, { dir = null, env = process.env } = {}) {
  const base = text(dir) || text(env.TIDE_BENCHMARK_DIR) || path.join(env.HOME || os.homedir(), ".facet", "benchmarks");
  return path.join(path.resolve(base), safeName(planId));
}

export function benchmarkRecordsDir(planId, opts = {}) {
  return path.join(benchmarkStoreDir(planId, opts), "records");
}

export function benchmarkBaseDir({ dir = null, env = process.env } = {}) {
  const base = text(dir) || text(env.TIDE_BENCHMARK_DIR) || path.join(env.HOME || os.homedir(), ".facet", "benchmarks");
  return path.resolve(base);
}

export function benchmarkPlansDir(opts = {}) {
  return path.join(benchmarkBaseDir(opts), "plans");
}

export function benchmarkReportsDir(opts = {}) {
  return path.join(benchmarkBaseDir(opts), "reports");
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

/** Persist a benchmark plan under ~/.facet/benchmarks/plans/<id>.json. */
export function saveBenchmarkPlan(plan, opts = {}) {
  const id = text(plan?.id);
  if (!id) throw Object.assign(new Error("benchmark plan id is required"), { code: "BENCHMARK_PLAN_INVALID" });
  const file = path.join(benchmarkPlansDir(opts), `${safeName(id)}.json`);
  writeJsonAtomic(file, plan);
  return file;
}

export function listBenchmarkPlans(opts = {}) {
  const dir = benchmarkPlansDir(opts);
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const name of files) {
    const file = path.join(dir, name);
    try {
      const plan = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!plan || typeof plan !== "object") continue;
      out.push({ file, plan, updatedAt: fs.statSync(file).mtimeMs });
    } catch { /* ignore corrupt plan file */ }
  }
  return out.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
}

/** Save the latest computed report snapshot for a plan (readable by UI/API). */
export function saveBenchmarkReport(report, opts = {}) {
  const id = text(report?.planId);
  if (!id) throw Object.assign(new Error("benchmark report planId is required"), { code: "BENCHMARK_PLAN_INVALID" });
  const file = path.join(benchmarkReportsDir(opts), `${safeName(id)}.json`);
  writeJsonAtomic(file, report);
  return file;
}

export function loadBenchmarkReport(planId, opts = {}) {
  const file = path.join(benchmarkReportsDir(opts), `${safeName(planId)}.json`);
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

export function loadBenchmarkRecords(planId, opts = {}) {
  const dir = benchmarkRecordsDir(planId, opts);
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const file of files) {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      if (record?.benchmark?.benchmarkId === planId) out.push(record);
    } catch { /* ignore corrupt record */ }
  }
  return out.sort((a, b) => Number(a.updatedAt ?? 0) - Number(b.updatedAt ?? 0));
}

export function saveBenchmarkRecord(record, opts = {}) {
  const dir = benchmarkRecordsDir(record.benchmark.benchmarkId, opts);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${safeName(record.sprintId)}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  return file;
}

export function selectBenchmarkRows(plan, { task = null, arm = null, sample = null, limit = null } = {}) {
  return (plan.rows ?? []).filter((row) => {
    if (task && row.taskId !== String(task)) return false;
    if (arm && row.armId !== String(arm)) return false;
    if (sample !== null && sample !== undefined && Number(row.sample) !== Number(sample)) return false;
    return true;
  }).slice(0, limit && Number(limit) > 0 ? Number(limit) : undefined);
}

export function baselineSprintId(planId, row) {
  return `benchmark-${safeName(planId)}-${safeName(row.taskId)}-${safeName(row.armId)}-s${row.sample}`;
}

export function buildBaselinePrompt(task, arm) {
  const acceptance = task.acceptance ? `\n验收要求（必须满足）：\n${JSON.stringify(task.acceptance, null, 2)}` : "";
  const lead = arm.id === "single-agent-plan-first" || /plan-first/i.test(arm.id)
    ? "先在心里做简短计划，然后直接完成实现；不要把计划单独交差。"
    : "直接完成实现。";
  return [
    "你是单智能体开发基线（不使用 Tide 多阶段编排）。",
    `任务：${task.title || task.goal}`,
    `目标：${task.goal}`,
    `工作目录就是任务仓库的干净 worktree；直接在当前目录修改代码并运行可用测试。${lead}`,
    "只做任务要求的最小必要改动，不要修改任务无关文件；结束后简要汇报改动与执行过的验证。",
    acceptance,
  ].filter(Boolean).join("\n");
}

export function buildBaselineRecord({
  plan,
  task,
  row,
  startedAt = Date.now(),
  finishedAt = Date.now(),
  commitSha = null,
  changedFiles = [],
  verify = null,
  chat = null,
  usage = null,
  error = null,
} = {}) {
  const passed = Boolean(commitSha && verify?.passed === true && !error);
  const sprintId = baselineSprintId(plan.id, row);
  const packetStatus = passed ? "landed" : (chat?.ok && changedFiles.length === 0 ? "no_changes" : "failed");
  const lastError = passed ? null : (text(error) || (verify && verify.passed === false ? `verify failed (exit ${verify.exitCode ?? "?"})` : "baseline agent produced no verified change"));
  return {
    schema: BASELINE_RECORD_SCHEMA,
    sprintId,
    workstreamId: "benchmark-baseline",
    mode: "baseline",
    status: passed ? "integrated" : "failed",
    baseSha: text(task.baseRevision) || null,
    createdAt: startedAt,
    updatedAt: finishedAt,
    finishedAt,
    packets: [{
      id: "pkt-001",
      title: task.title || task.goal,
      status: packetStatus,
      attempts: 1,
      startedAt,
      finishedAt,
      assignedAt: startedAt,
      commitSha: commitSha ?? null,
      landedSha: passed ? commitSha : null,
      changedFiles,
      lastError,
      ...(usage ? { usage } : {}),
      summary: text(chat?.textTail).slice(-600) || null,
    }],
    integration: commitSha ? { head: commitSha, ...(passed ? { landedSha: commitSha } : {}) } : {},
    ciRuns: passed ? [{
      id: `baseline-local:${commitSha}`,
      provider: "baseline-local",
      status: "passed",
      sha: commitSha,
      integrationSha: commitSha,
      startedAt: verify?.startedAt ?? finishedAt,
      finishedAt,
      command: verify?.command ?? null,
    }] : [],
    usage: usage ?? null,
    benchmark: {
      benchmarkId: plan.id,
      taskId: row.taskId,
      arm: row.armId,
      sample: row.sample,
    },
    baseline: {
      armId: row.armId,
      taskId: row.taskId,
      harness: chat?.harness ?? null,
      sessionId: chat?.sessionId ?? null,
      exitCode: chat?.exitCode ?? null,
      verifyCommand: verify?.command ?? null,
      verifyPassed: verify?.passed ?? null,
      verifyExitCode: verify?.exitCode ?? null,
      verifyOutputTail: text(verify?.outputTail).slice(-1000) || null,
      error: text(error) || null,
    },
  };
}

function runCommandCapture(command, { cwd, timeoutMs, env }) {
  return new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 5000).unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (d) => { stdout += d.toString(); if (stdout.length > 2 * 1024 * 1024) stdout = stdout.slice(-1024 * 1024); });
    child.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 2 * 1024 * 1024) stderr = stderr.slice(-1024 * 1024); });
    child.on("error", (err) => { clearTimeout(timer); resolve({ ok: false, exitCode: null, output: `${stdout}${stderr}\n${err?.message ?? err}`, timedOut }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0 && !timedOut, exitCode: code, output: `${stdout}${stderr}`, timedOut });
    });
  });
}

async function defaultRunChat({ facetScript, worktree, prompt, harness, timeoutMs, env }) {
  const args = ["chat", "--harness", harness, "--mode", "solo", "--json", "--work", worktree, "--prompt", prompt];
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(process.execPath, [facetScript, ...args], { cwd: worktree, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* ignore */ } }, 5000).unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (d) => { stdout += d.toString(); if (stdout.length > 32 * 1024 * 1024) stdout = stdout.slice(-16 * 1024 * 1024); });
    child.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 32 * 1024 * 1024) stderr = stderr.slice(-16 * 1024 * 1024); });
    child.on("error", (err) => { clearTimeout(timer); resolve({ ok: false, result: null, stdout, stderr: `${stderr}\n${err?.message ?? err}`, exitCode: null, timedOut }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      let result = null;
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try { const parsed = JSON.parse(lines[i]); if (parsed && typeof parsed === "object") { result = parsed; break; } } catch { /* not json */ }
      }
      resolve({ ok: code === 0 && Boolean(result) && result.ok !== false && !timedOut, result, stdout, stderr, exitCode: code, timedOut });
    });
  });
}

/**
 * Run a batch of benchmark rows with bounded concurrency. Rows are validated
 * upfront (baseline arms only) so a late invalid arm never aborts a batch that
 * is already running; each row is isolated, and results keep input order.
 */
export async function runBenchmarkBatch({ plan, rows = [], concurrency = 1, runRow = runBaselineRow, onResult = null } = {}) {
  const list = Array.isArray(rows) ? [...rows] : [];
  if (!list.length) return [];
  const armById = new Map((plan?.arms ?? []).map((a) => [a.id, a]));
  for (const row of list) {
    const arm = armById.get(row.armId);
    if (!arm || arm.kind !== "baseline") {
      throw Object.assign(new Error(`benchmark run only executes baseline arms; tide arm ${row.armId} must run as a real sprint and be tagged with mode benchmark tag`), { code: "BENCHMARK_TIDE_ARM_MANUAL" });
    }
  }
  const raw = Math.floor(Number(concurrency));
  const limit = Math.max(1, Math.min(16, Number.isFinite(raw) && raw > 0 ? raw : 1));
  const results = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= list.length) return;
      const row = list[index];
      try {
        const record = await runRow({ plan, row });
        results[index] = {
          rowId: row.rowId,
          runId: record?.sprintId ?? null,
          status: record?.status ?? "unknown",
          verifyPassed: record?.baseline?.verifyPassed ?? null,
          error: record?.baseline?.error ?? null,
        };
      } catch (err) {
        results[index] = { rowId: row.rowId, runId: null, status: "error", verifyPassed: null, error: String(err?.message ?? err) };
      }
      if (typeof onResult === "function") onResult(results[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, () => worker()));
  return results;
}

export async function runBaselineRow({
  plan,
  row,
  harness = plan?.controls?.harness && plan.controls.harness !== "same-harness" ? plan.controls.harness : "doubao",
  timeoutMs = 30 * 60 * 1000,
  verifyTimeoutMs = 10 * 60 * 1000,
  verifyCommand = null,
  benchDir = null,
  facetScript = null,
  env = process.env,
  deps = {},
} = {}) {
  const task = (plan.tasks ?? []).find((t) => t.id === row.taskId);
  const arm = (plan.arms ?? []).find((a) => a.id === row.armId);
  if (!task) throw Object.assign(new Error(`benchmark task not found: ${row.taskId}`), { code: "BENCHMARK_TASK_NOT_FOUND" });
  if (!arm) throw Object.assign(new Error(`benchmark arm not found: ${row.armId}`), { code: "BENCHMARK_ARM_NOT_FOUND" });
  if (arm.kind !== "baseline") throw Object.assign(new Error(`runBaselineRow only executes baseline arms; tide arm ${arm.id} must be run as a real sprint run and tagged with mode benchmark tag`), { code: "BENCHMARK_ARM_NOT_BASELINE" });
  if (!text(task.repo)) throw Object.assign(new Error(`benchmark task ${task.id} is missing repo`), { code: "BENCHMARK_TASK_REPO_MISSING" });
  const repo = path.resolve(text(task.repo));
  const baseRevision = text(task.baseRevision) || execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const store = benchmarkStoreDir(plan.id, { dir: benchDir, env });
  const worktree = path.join(store, "worktrees", safeName(`${row.taskId}-${row.armId}-s${row.sample}-${Date.now()}`));
  fs.mkdirSync(path.dirname(worktree), { recursive: true });
  const startedAt = Date.now();
  const script = facetScript || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "facet", "cli", "facet.js");
  const runChat = deps.runChat ?? ((args) => defaultRunChat({ ...args, facetScript: script, env }));
  const verifyEnv = { ...env, PATH: [path.dirname(process.execPath), env.PATH || "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"].filter(Boolean).join(path.delimiter) };
  const runShell = deps.runCommand ?? ((command, opts) => runCommandCapture(command, { ...opts, env: verifyEnv }));
  let error = null;
  let chat = null;
  let verify = null;
  let commitSha = null;
  let changedFiles = [];
  try {
    execFileSync("git", ["-C", repo, "worktree", "add", "--detach", worktree, baseRevision], { stdio: "ignore" });
    chat = await runChat({ worktree, prompt: buildBaselinePrompt(task, arm), harness, timeoutMs });
    const result = chat?.result ?? null;
    const usage = result?.usage ?? result?.turnUsage ?? null;
    const statusLine = execFileSync("git", ["-C", worktree, "status", "--porcelain", "-uall"], { encoding: "utf8" });
    changedFiles = statusLine.split(/\r?\n/).filter(Boolean).map((line) => line.slice(3).trim())
      .filter((file) => !RUNTIME_ARTIFACT_FILES.has(file));
    if (!changedFiles.length) {
      error = chat?.ok ? "baseline agent made no file changes" : (text(chat?.stderr).slice(-500) || "baseline chat failed");
    } else {
      execFileSync("git", ["-C", worktree, "add", "-A", "--", ".", ...Array.from(RUNTIME_ARTIFACT_FILES, (file) => `:(exclude)${file}`)], { stdio: "ignore" });
      execFileSync("git", ["-C", worktree, "-c", "user.name=Tide Benchmark", "-c", "user.email=benchmark@local", "commit", "-m", `benchmark baseline: ${row.taskId}/${row.armId}/s${row.sample}`, "--no-verify"], { stdio: "ignore" });
      commitSha = execFileSync("git", ["-C", worktree, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      const command = verifyCommand || text(task.verifyCommand) || text(plan?.controls?.acceptance?.verifyCommand) || "";
      if (command) {
        const verifyStartedAt = Date.now();
        const out = await runShell(command, { cwd: worktree, timeoutMs: verifyTimeoutMs });

        verify = { command, passed: out.ok, exitCode: out.exitCode, outputTail: text(out.output).slice(-1500), startedAt: verifyStartedAt };
      } else {
        verify = { command: null, passed: Boolean(commitSha), exitCode: 0, outputTail: "no verify command configured; baseline counted as failed without independent verification", startedAt: Date.now() };
        verify.passed = false;
        error = "no verify command configured for task; independent verification required";
      }
    }
    const record = buildBaselineRecord({
      plan, task, arm, row, startedAt, finishedAt: Date.now(), commitSha, changedFiles,
      verify, chat: { ok: Boolean(chat?.ok), harness, sessionId: result?.sessionId ?? null, exitCode: chat?.exitCode ?? null, textTail: result?.text ?? result?.output ?? chat?.stdout?.slice(-600) ?? "" }, usage, error,
    });
    record.file = saveBenchmarkRecord(record, { dir: benchDir, env });
    return record;
  } catch (err) {
    const record = buildBaselineRecord({
      plan, task, arm, row, startedAt, finishedAt: Date.now(), commitSha, changedFiles, verify, chat, error: String(err?.message ?? err),
    });
    record.file = saveBenchmarkRecord(record, { dir: benchDir, env });
    return record;
  } finally {
    try { execFileSync("git", ["-C", repo, "worktree", "remove", "--force", worktree], { stdio: "ignore" }); } catch { /* ignore cleanup failure */ }
    try { fs.rmSync(path.dirname(worktree), { recursive: false, force: false }); } catch { /* ignore */ }
  }
}
