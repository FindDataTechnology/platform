#!/usr/bin/env node
// Tide pump — Fast Sprint supervisor (single mode).
//
// The legacy pump reads Tide PG `changes` / `task_ledger`; Fast Sprint scans the
// live blueprint gap scanner directly and runs independent doubao-acp sessions
// per packet. This supervisor lets the same launchd-managed pump plane run the
// Fast Sprint mode without a second daemon:
//
//   mode = TIDE_PUMP_MODE env, else <dispatch>/pump-mode file, else "sprint"
//   - mode=sprint: keep one `facet sprint loop` alive; resume unfinished
//     sprints (same worktree + session), or plan a new one when the last
//     sprint has no queued/interrupted/awaiting packets left.
//   - mode=tide: stay idle; the legacy launcher/slot-supervisor take over.
//
// Development mode plugin (`facet mode use <id>`):
//   devMode = TIDE_DEV_MODE / TIDE_SPRINT_DEV_MODE env, else <dispatch>/dev-mode
//   file, else "fast-sprint". The special value "auto" (from `facet mode use auto`
//   or `mode experiment start --activate`) lets `sprint loop` run the active mode
//   experiment or recommendation per batch. The supervisor launches `sprint loop --mode <id>`
//   and mirrors it in heartbeat.devMode / sprint-runner.json so the /sprint board
//   and agents can see which planning/materials contract the current batch uses.
//
// Single instance is enforced by <dispatch>/sprint-supervisor.pid. The child
// runner is detached from supervisor lifetime: a supervisor restart re-attaches
// via <dispatch>/sprint-runner.json instead of spawning a duplicate 18-slot loop.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pruneDoubaoAcpLocalStorage } from "../facet/cli/doubao-storage.mjs";
import { clampConcurrency, resolveSlotTarget, resolveSprintCapacityLimit } from "../lib/tide-concurrency.js";
import { hostSlotTotal, liveRunnerSprintIds } from "../lib/tide-slot-pool.js";
import { withTideAcpStartupTimeout } from "../lib/tide-acp-env.js";
import { sweepOrphanLeases } from "../lib/tide-worktree-lease.js";

const env = process.env;
const repo = path.resolve(env.TIDE_DRIVE_REPO || path.join(os.homedir(), "finddata", "paas-tide-pump-wt"));
const dispatchDir = path.resolve(env.TIDE_DISPATCH_DIR || path.join(os.homedir(), ".facet", "dispatch"));
const storeDir = env.FACET_SPRINT_DIR ? path.resolve(env.FACET_SPRINT_DIR) : path.join(os.homedir(), ".facet", "sprint");
const supervisorPidFile = path.join(dispatchDir, "sprint-supervisor.pid");
const runnerPidFile = path.join(dispatchDir, "sprint-runner.pid");
const runnerStateFile = path.join(dispatchDir, "sprint-runner.json");
// workstream 冷却（harness 熔断 10 分钟等）要跨 supervisor 重启存活：runtime
// 滚版 / launchd 重起 supervisor 后 state 内存清空，以前就立刻又拉起 loop
// （实测 2027-01-02 01:24 滚版后冷却被无视）。落盘在 dispatchDir 里。
const cooldownStateFile = path.join(dispatchDir, "sprint-supervisor-cooldown.json");
const runnersStateFile = path.join(dispatchDir, "sprint-runners.json");
const workstreamRunnerFile = path.join(dispatchDir, "workstream-runners.json");
const workstreamsDir = path.join(dispatchDir, "workstreams");
const heartbeatFile = path.join(dispatchDir, "sprint.heartbeat");
const loopLogFile = env.TIDE_SPRINT_LOOP_LOG || "/tmp/tide-sprint-loop.log";
const facetCli = env.TIDE_FACET_CLI || path.join(repo, "facet", "cli", "facet.js");
const intervalMs = Math.max(5, Number(env.TIDE_SPRINT_SUPERVISOR_INTERVAL || 15)) * 1000;
const slotTarget = resolveSlotTarget(env);
const capacityLimit = resolveSprintCapacityLimit(env);
const capacity = clampConcurrency(env.TIDE_SPRINT_CAPACITY ?? env.TIDE_SLOT_TARGET, capacityLimit);
const limit = Math.max(1, Math.min(200, Number(env.TIDE_SPRINT_LIMIT || 200)));
const landRemote = String(env.TIDE_SPRINT_LAND_REMOTE || "gitee");
const minFreeMb = Math.max(0, Number(env.FACET_SPRINT_MIN_FREE_MB ?? 3000));
const verifyCommand = env.TIDE_SPRINT_VERIFY_COMMAND || "";
// Storage maintenance: finished runs' workbenches are reclaimed by the sprint
// loop itself; the supervisor adds the two safety nets a long-lived pump needs
// — sweeping runs whose runner died before the lifecycle hook could fire, and
// collecting old merged dev worktrees (`~/finddata/*-wt`) that no run owns.
const runGcIntervalMs = Math.max(60_000, Number(env.FACET_RUN_GC_INTERVAL_MS || 10 * 60 * 1000));
const worktreeGcIntervalMs = Math.max(60_000, Number(env.FACET_WORKTREE_GC_INTERVAL_MS || 6 * 60 * 60 * 1000));
const worktreeGcRoot = env.FACET_WORKTREE_GC_ROOT || path.join(os.homedir(), "finddata");
const worktreeGcProtect = [repo, path.join(os.homedir(), "finddata", "paas-snap-wt")];
// Maintenance clocks survive supervisor restarts (release switches restart the
// supervisor several times a day). Keeping them in memory alone reset both
// clocks on every start, so the first tick after a restart ran the synchronous
// multi-minute worktree gc and blocked dispatch for up to its 10 minute timeout.
const maintenanceStateFile = path.join(dispatchDir, "sprint-supervisor-maintenance.json");
const maintenance = (() => {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(maintenanceStateFile, "utf8")); } catch { /* first start */ }
  return {
    lastRunGcAt: Number(saved?.lastRunGcAt) || 0,
    lastWorktreeGcAt: Number(saved?.lastWorktreeGcAt) || 0,
    lastRunGc: saved?.lastRunGc ?? null,
    lastWorktreeGc: saved?.lastWorktreeGc ?? null,
  };
})();
function persistMaintenance() {
  try {
    writeJsonAtomic(maintenanceStateFile, {
      lastRunGcAt: maintenance.lastRunGcAt || null,
      lastWorktreeGcAt: maintenance.lastWorktreeGcAt || null,
      lastRunGc: maintenance.lastRunGc,
      lastWorktreeGc: maintenance.lastWorktreeGc,
      supervisorPid: process.pid,
      updatedAt: Date.now(),
    });
  } catch { /* best effort */ }
}
// `interrupted` is resumable but must not pin the pump to a drained sprint:
// if a batch ends with only quota/timeout-interrupted packets, rotate to a
// fresh live scan (those gaps are replanned because plan dedupe ignores
// `interrupted`) so all 18 slots can stay busy.
const UNFINISHED = new Set(["queued", "running", "awaiting_integration"]);

const state = {
  runnerPid: null,
  runnerSprintId: null,
  cooldownUntil: 0,
  lastMode: null,
  lastTickAt: null,
  workstreamCooldown: loadWorkstreamCooldowns(),
};

/** 读回落盘的 workstream 冷却（只保留还没过期的）；文件不存在/坏了 → {}。 */
function loadWorkstreamCooldowns() {
  try {
    const saved = JSON.parse(fs.readFileSync(cooldownStateFile, "utf8"));
    const raw = saved?.workstreamCooldown && typeof saved.workstreamCooldown === "object" ? saved.workstreamCooldown : {};
    const now = Date.now();
    const out = {};
    for (const [id, until] of Object.entries(raw)) {
      const n = Number(until);
      if (n > now) out[id] = n;
    }
    return out;
  } catch {
    return {};
  }
}

/** 设一个 workstream 的冷却（写到该时刻的 epoch ms）并落盘。 */
function setWorkstreamCooldown(wsId, until) {
  if (!wsId) return;
  const now = Date.now();
  const next = {};
  for (const [id, t] of Object.entries(state.workstreamCooldown || {})) {
    if (Number(t) > now) next[id] = Number(t);
  }
  next[wsId] = until;
  state.workstreamCooldown = next;
  try {
    writeJsonAtomic(cooldownStateFile, { workstreamCooldown: next, supervisorPid: process.pid, updatedAt: now });
  } catch { /* best effort */ }
}

function log(line) {
  console.log(`${new Date().toISOString()} [sprint-supervisor] ${line}`);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if (e?.code !== "EPERM") return false; }
  // A killed child that its parent never reaped is a zombie: `kill(pid, 0)`
  // still succeeds for it, so without this check a dead runner entry would
  // keep blocking a re-spawn until the zombie's parent exits.
  if (process.platform !== "win32") {
    try {
      const out = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", timeout: 5000 });
      const stat = String(out.stdout || "").trim().toUpperCase();
      if (stat.startsWith("Z")) return false;
    } catch { /* ignore */ }
  }
  return true;
}

function readText(file) {
  try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; }
}

function readMode() {
  if (env.TIDE_PUMP_MODE && String(env.TIDE_PUMP_MODE).trim()) return String(env.TIDE_PUMP_MODE).trim().toLowerCase();
  const fileMode = readText(path.join(dispatchDir, "pump-mode")).toLowerCase();
  return fileMode || "sprint";
}

function readDevMode() {
  const fromEnv = env.TIDE_DEV_MODE || env.TIDE_SPRINT_DEV_MODE;
  if (fromEnv && String(fromEnv).trim()) return String(fromEnv).trim();
  return readText(path.join(dispatchDir, "dev-mode")) || "fast-sprint";
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function writeJsonAtomic(file, value) {
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, file);
  } catch { /* heartbeat is best-effort */ }
}

// All live single-mode sprint loop processes. The legacy single-runner file
// (`sprint-runner.json`) remains as a compatibility/primary pointer; this file
// lets the supervisor fill free slots at a sprint tail with an overlapping
// successor batch instead of dropping from 18 to a handful until the last
// packet of the old batch exits.
function activeSprintRunners() {
  const raw = readJson(runnersStateFile);
  const map = new Map();
  for (const r of Array.isArray(raw?.runners) ? raw.runners : []) {
    const pid = Number(r?.pid);
    if (!Number.isInteger(pid) || pid <= 0 || !pidAlive(pid)) continue;
    map.set(pid, {
      ...r,
      pid,
      sprintId: r.sprintId || null,
      capacity: clampConcurrency(r.capacity, capacityLimit, capacity),
      startedAt: Number(r.startedAt) || Date.now(),
    });
  }
  // Adopt a live runner started by an older supervisor build (or before a
  // supervisor restart) that has not been written to sprint-runners.json yet.
  const legacy = readJson(runnerStateFile);
  const legacyPid = Number(legacy?.pid || 0);
  if (legacyPid > 0 && pidAlive(legacyPid) && !map.has(legacyPid)) {
    map.set(legacyPid, {
      pid: legacyPid,
      sprintId: legacy.sprintId || state.runnerSprintId || null,
      capacity,
      startedAt: Number(legacy.startedAt) || Date.now(),
      logFile: legacy.logFile || loopLogFile,
      legacy: true,
    });
  }
  return [...map.values()].sort((a, b) => Number(a.startedAt || 0) - Number(b.startedAt || 0));
}

function writeSprintRunners(list) {
  writeJsonAtomic(runnersStateFile, { runners: list, updatedAt: Date.now(), supervisorPid: process.pid });
}

// How many of the global 18 slots this runner is actually committed to use.
// A runner with queued packets will grow up to its capacity; a tail runner
// (0 queued) will never exceed its current running packets, so its remaining
// slots are genuinely free for the next batch. A runner that has not written
// its sprint record yet reserves its full capacity while planning.
function sprintRunnerLoad(entry) {
  const rec = entry.sprintId ? readJson(path.join(storeDir, `${entry.sprintId}.json`)) : null;
  const cap = clampConcurrency(entry.capacity, capacityLimit, capacity);
  if (!rec) return { load: cap, rec: null, running: 0, queued: 0, awaiting: 0 };
  if (rec.status === "paused_low_disk" || rec.status === "paused_systemic_acp") {
    return { load: 0, rec, running: 0, queued: 0, awaiting: 0 };
  }
  const packets = Array.isArray(rec.packets) ? rec.packets : [];
  if (packets.length === 0) return { load: cap, rec, running: 0, queued: 0, awaiting: 0 };
  let running = 0;
  let queued = 0;
  let awaiting = 0;
  for (const p of packets) {
    if (p?.status === "running") running += 1;
    else if (p?.status === "queued") queued += 1;
    else if (p?.status === "awaiting_integration") awaiting += 1;
  }
  return { load: Math.min(cap, running + queued), rec, running, queued, awaiting };
}

function pruneAndReadSprintRunners() {
  const list = activeSprintRunners();
  writeSprintRunners(list);
  return list;
}

function diskFreeMb(dir) {
  try {
    const s = fs.statfsSync(dir);
    return Math.floor((Number(s.bavail) * Number(s.bsize)) / (1024 * 1024));
  } catch { return null; }
}

function readRecords() {
  let names = [];
  try { names = fs.readdirSync(storeDir).filter((f) => f.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const name of names) {
    const file = path.join(storeDir, name);
    const rec = readJson(file);
    if (!rec || rec.schema !== "facet-sprint/1") continue;
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(file).mtimeMs; } catch { /* ignore */ }
    out.push({ ...rec, _file: file, _mtimeMs: mtimeMs });
  }
  out.sort((a, b) => (b._mtimeMs || 0) - (a._mtimeMs || 0));
  return out;
}

function isUnfinished(rec) {
  return (rec?.packets ?? []).some((p) => UNFINISHED.has(p.status));
}

function summarize(rec) {
  const by = {};
  for (const p of rec?.packets ?? []) by[p.status] = (by[p.status] || 0) + 1;
  return {
    sprintId: rec?.sprintId ?? null,
    status: rec?.status ?? null,
    mode: rec?.mode ?? null,
    total: (rec?.packets ?? []).length,
    byStatus: by,
    cleanup: rec?.cleanup ?? null,
  };
}

function makeSprintId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const base = `sprint-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  let id = base;
  for (let i = 2; i < 100 && fs.existsSync(path.join(storeDir, `${id}.json`)); i += 1) id = `${base}-${i}`;
  return id;
}

function heartbeat(extra = {}) {
  writeJsonAtomic(heartbeatFile, {
    at: Date.now(),
    supervisorPid: process.pid,
    mode: readMode(),
    devMode: readDevMode(),
    repo,
    storeDir,
    capacity,
    limit,
    freeMb: diskFreeMb(fs.existsSync(repo) ? repo : dispatchDir),
    minFreeMb,
    cooldownUntil: state.cooldownUntil || null,
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// Workstream plane: multiple pinned-mode workstreams run concurrently.
// Legacy single-Sprint pump above remains untouched when no workstreams exist.
// ---------------------------------------------------------------------------

function readWorkstreamRecords() {
  let names = [];
  try { names = fs.readdirSync(workstreamsDir).filter((n) => n.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const name of names) {
    const rec = readJson(path.join(workstreamsDir, name));
    if (rec?.schema === "tide-workstream/1") out.push(rec);
  }
  // Higher priority workstreams are ticked first; older workstreams win ties
  // so a steady queue makes progress without explicit priority tuning.
  out.sort((a, b) => (Number(b.priority ?? 0) - Number(a.priority ?? 0))
    || (Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0))
    || String(a.id).localeCompare(String(b.id)));
  return out;
}

function readWorkstreamRunners() {
  const raw = readJson(workstreamRunnerFile);
  const map = new Map();
  const entries = Array.isArray(raw?.runners) ? raw.runners : [];
  for (const r of entries) {
    if (!r?.runId || !r?.pid) continue;
    if (!pidAlive(Number(r.pid))) continue;
    map.set(r.runId, r);
  }
  return map;
}

function writeWorkstreamRunners(map) {
  writeJsonAtomic(workstreamRunnerFile, { runners: [...map.values()], updatedAt: Date.now(), supervisorPid: process.pid });
}

// Async child runner for supervisor-side helper commands (git sync, cleanup,
// worktree gc, workstream tick). Everything the tick loop shells out to must
// stay off the event loop: spawnSync here used to freeze the supervisor for up
// to 600s while gc ran, so heartbeats stopped, dead runners were never
// re-spawned and the whole pump looked stuck in `starting`.
function runCommandAsync(command, args, { cwd = null, env: childEnv = process.env, timeoutMs = 180000, maxBuffer = 16 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let child;
    try {
      child = spawn(command, args, { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ status: null, signal: null, timedOut: false, stdout: "", stderr: "", error: err });
      return;
    }
    const append = (current, chunk) => {
      const next = current + chunk.toString("utf8");
      return next.length > maxBuffer ? next.slice(-maxBuffer) : next;
    };
    const finish = (code, signal, error = null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ status: code, signal, timedOut, stdout, stderr, error });
    };
    const timer = timeoutMs > 0
      ? setTimeout(() => {
        timedOut = true;
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }, timeoutMs)
      : null;
    child.stdout?.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr?.on("data", (chunk) => { stderr = append(stderr, chunk); });
    child.on("error", (err) => finish(null, null, err));
    child.on("close", (code, signal) => finish(code, signal));
  });
}

async function syncRepoMainAt(repoDir) {
  if (!repoDir || !fs.existsSync(path.join(repoDir, ".git"))) return;
  if (String(env.TIDE_SPRINT_SYNC_BEFORE_PLAN ?? "1") === "0") return;
  const refspec = `+refs/heads/main:refs/remotes/${landRemote}/main`;
  const fetched = await runCommandAsync("git", ["-C", repoDir, "fetch", landRemote, refspec], { timeoutMs: 60000 });
  if (fetched.status !== 0) return;
  const shaRes = await runCommandAsync("git", ["-C", repoDir, "rev-parse", "--verify", `refs/remotes/${landRemote}/main`], { timeoutMs: 10000 });
  const sha = String(shaRes.stdout || "").trim();
  if (!sha) return;
  const reset = await runCommandAsync("git", ["-C", repoDir, "reset", "--hard", sha], { timeoutMs: 60000 });
  if (reset.status === 0) log(`workstream repo synced ${repoDir} -> ${landRemote}/main ${sha.slice(0, 10)}`);
}

function spawnWorkstreamRunner({ runId, workstreamId, repoDir, mode, capacity: runCapacity, limit: runLimit, workstream }) {
  fs.mkdirSync(dispatchDir, { recursive: true });
  const wsLogFile = env.TIDE_WORKSTREAM_LOOP_LOG
    ? path.join(path.dirname(env.TIDE_WORKSTREAM_LOOP_LOG), `${runId}.log`)
    : path.join(dispatchDir, "logs", `${runId}.log`);
  fs.mkdirSync(path.dirname(wsLogFile), { recursive: true });
  const args = [
    facetCli,
    "sprint",
    "loop",
    "--repo", repoDir || repo,
    "--id", runId,
    "--workstream-id", workstreamId,
    "--mode", mode || "fast-sprint",
    "--limit", String(Math.max(1, Math.min(200, Number(runLimit) || 200))),
    "--capacity", String(clampConcurrency(runCapacity, capacityLimit, capacity)),
    "--harness", "doubao-acp",
    "--auto-integrate",
    ...(workstream?.scope?.includeChanges ? ["--include-changes"] : []),
    "--dir", storeDir,
  ];
  const runVerifyCommand = String(workstream?.verifyCommand ?? verifyCommand ?? "").trim();
  if (runVerifyCommand) args.push("--verify-command", runVerifyCommand);
  if (workstream?.packetVerifyCommand) args.push("--packet-verify-command", String(workstream.packetVerifyCommand));
  const logStream = fs.createWriteStream(wsLogFile, { flags: "a" });
  const child = spawn(process.execPath, args, {
    cwd: repoDir || repo,
    env: { ...withTideAcpStartupTimeout(process.env), TIDE_DRIVE_REPO: repoDir || repo },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const startedAt = Date.now();
  const runners = readWorkstreamRunners();
  const entry = { runId, workstreamId, pid: child.pid, mode: mode || null, startedAt, logFile: wsLogFile, supervisorPid: process.pid, verifyCommand: runVerifyCommand || null };
  runners.set(runId, entry);
  writeWorkstreamRunners(runners);
  let tail = "";
  const onData = (chunk) => {
    try { logStream.write(chunk); } catch { /* ignore */ }
    tail = (tail + chunk.toString("utf8")).slice(-256 * 1024);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  log(`spawned workstream runner workstream=${workstreamId} run=${runId} mode=${mode} pid=${child.pid} capacity=${runCapacity}`);
  const settle = (code, signal) => {
    try { logStream.end(); } catch { /* ignore */ }
    const current = readWorkstreamRunners();
    const cur = current.get(runId);
    if (cur && Number(cur.pid) === Number(child.pid)) {
      current.delete(runId);
      writeWorkstreamRunners(current);
    }
    const elapsed = Date.now() - startedAt;
    // 冷却不能只看退出码：loop 最后一行 JSON 里的 systemicPause（harness 级熔断，
    // 例 doubao 共享 js-service 起不来的 10 分钟冷却）得照它等，否则一退出就
    // 2 秒重起，把冷却吃光、整轮空转（实测 2027-01-02 06:49–08:46 空转了几十轮）。
    const parsed = parseJsonLine(tail);
    const rec = readJson(path.join(storeDir, `${runId}.json`));
    let cooldownMs = code === 0 ? 2000 : 30000;
    let reason = code === 0 ? "completed" : `exit_${code ?? signal ?? "unknown"}`;
    const pauseCd = systemicPauseCooldown(parsed, rec);
    if (pauseCd) { cooldownMs = pauseCd.cooldownMs; reason = pauseCd.reason; }
    log(`workstream runner exited workstream=${workstreamId} run=${runId} code=${code ?? signal} elapsed=${Math.round(elapsed / 1000)}s reason=${reason} cooldown=${Math.round(cooldownMs / 1000)}s`);
    if (workstream?.id) setWorkstreamCooldown(workstream.id, Date.now() + cooldownMs);
  };
  child.on("error", (err) => settle(null, String(err?.message || "error")));
  child.on("close", (code, signal) => settle(code, signal));
  return entry;
}

function parseJsonLine(stdout) {
  let parsed = null;
  const lines = String(stdout || "").split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { parsed = JSON.parse(lines[i]); break; } catch { /* keep looking */ }
  }
  return parsed;
}

// sprint loop 退出时的 systemPause 冷却（tide / workstream 两条路径共用）。
// harness_unavailable（例 doubao 共享 js-service 起不来）按 loop 给的 harness
// 级 cooldownMs（默认 10 分钟，夹 60s..1h）；其它 systemic 熔断 60s。
// 返回 null 表示不是熔断退出。
function systemicPauseCooldown(parsed, rec) {
  const pause = parsed?.systemicPause ?? null;
  if (!pause && rec?.status !== "paused_systemic_acp") return null;
  const wanted = Number(pause?.cooldownMs);
  if (pause?.reason === "harness_unavailable" && Number.isFinite(wanted) && wanted > 0) {
    return { cooldownMs: Math.min(Math.max(wanted, 60000), 60 * 60 * 1000), reason: "paused_harness_unavailable" };
  }
  return { cooldownMs: 60000, reason: "paused_systemic_acp" };
}

async function runFacetJson(args, timeoutMs = 180000, { cwd = null, env: childEnv = null } = {}) {
  if (!fs.existsSync(facetCli)) return { ok: false, error: "facet CLI missing", parsed: null };
  const res = await runCommandAsync(process.execPath, [facetCli, ...args], {
    cwd: cwd || (fs.existsSync(repo) ? repo : dispatchDir),
    env: childEnv || process.env,
    timeoutMs,
  });
  const parsed = parseJsonLine(res.stdout);
  const errText = res.timedOut
    ? `timeout after ${timeoutMs}ms`
    : (String(res.stderr || "").trim().slice(-300) || (res.error ? String(res.error?.message ?? res.error) : null));
  return { ok: res.status === 0 && Boolean(parsed?.ok), code: res.status, parsed, error: errText || null };
}

// Finished-run sweep: `cleanup --all-sprints` skips every run with unfinished
// packets or a live runner lock, so this only reclaims runs whose runner died
// (or that predate the loop's own finalizer) and prunes merged sprint branches.
async function runFinishedRunCleanup(reason) {
  maintenance.lastRunGcAt = Date.now();
  const out = await runFacetJson(["sprint", "cleanup", "--all-sprints", "--dir", storeDir, "--prune-branches"]);
  maintenance.lastRunGc = {
    at: maintenance.lastRunGcAt,
    reason,
    ok: out.ok,
    removed: out.parsed?.removed ?? null,
    skipped: out.parsed?.skipped ?? null,
    prunedBranches: out.parsed?.prunedBranches ?? null,
    error: out.ok ? null : (out.error || "no output"),
  };
  persistMaintenance();
  if (!out.ok) log(`run cleanup (${reason}) skipped/failed: ${out.error || "no output"}`);
  else if (out.parsed?.removed || out.parsed?.prunedBranches) log(`run cleanup (${reason}): removed=${out.parsed.removed} skipped=${out.parsed.skipped ?? 0} prunedBranches=${out.parsed.prunedBranches ?? 0}`);
  return out;
}

// Merged dev-worktree sweep: only clean, merged, idle and unprotected checkouts
// are collected; the CLI is report-only unless `--apply` is passed.
async function runMergedWorktreeGc(reason) {
  maintenance.lastWorktreeGcAt = Date.now();
  persistMaintenance();
  const args = ["sprint", "worktree", "gc", "--root", worktreeGcRoot, "--apply", "--json", "--protect", worktreeGcProtect.join(path.delimiter)];
  const out = await runFacetJson(args, 600000);
  maintenance.lastWorktreeGc = {
    at: maintenance.lastWorktreeGcAt,
    reason,
    ok: out.ok,
    removed: Array.isArray(out.parsed?.removed) ? out.parsed.removed.length : null,
    candidates: Array.isArray(out.parsed?.candidates) ? out.parsed.candidates.length : null,
    skipped: out.parsed?.skipped ?? null,
    error: out.ok ? null : (out.error || "no output"),
  };
  persistMaintenance();
  if (!out.ok) log(`merged worktree gc (${reason}) skipped/failed: ${out.error || "no output"}`);
  else if (out.parsed?.removed?.length) log(`merged worktree gc (${reason}): removed=${out.parsed.removed.length} skipped=${JSON.stringify(out.parsed.skipped ?? {})}`);
  return out;
}

const maintenanceInFlight = new Set();

// Starts a sweep in the background (one in flight per kind) and returns its
// promise, or null when a sweep of that kind is already running.
function startMaintenanceTask(kind, factory) {
  if (maintenanceInFlight.has(kind)) return null;
  maintenanceInFlight.add(kind);
  let task;
  try { task = Promise.resolve(factory()); } catch (err) { task = Promise.reject(err); }
  task
    .catch((err) => log(`maintenance ${kind} failed: ${err?.message ?? err}`))
    .finally(() => maintenanceInFlight.delete(kind));
  return task;
}

function runPeriodicMaintenance(reason = "tick") {
  const now = Date.now();
  if (now - maintenance.lastRunGcAt >= runGcIntervalMs) startMaintenanceTask("runGc", () => runFinishedRunCleanup(reason));
  if (now - maintenance.lastWorktreeGcAt >= worktreeGcIntervalMs) startMaintenanceTask("worktreeGc", () => runMergedWorktreeGc(reason));
}

async function runLowDiskMaintenance() {
  // Throttle the forced pass: the tick runs every ~15s and both sweeps can
  // take seconds; one pass per minute is enough to notice recovered space.
  // Low-disk ticks await the sweeps so the pause decision sees their result,
  // while the sweeps themselves run asynchronously (no event-loop stall).
  if (Date.now() - maintenance.lastRunGcAt >= 60_000) {
    const task = startMaintenanceTask("runGc", () => runFinishedRunCleanup("low_disk"));
    if (task) await Promise.allSettled([task]);
  }
  if (Date.now() - maintenance.lastWorktreeGcAt >= 60_000) {
    const task = startMaintenanceTask("worktreeGc", () => runMergedWorktreeGc("low_disk"));
    if (task) await Promise.allSettled([task]);
  }
}

function maintenanceSnapshot() {
  return {
    lastRunGcAt: maintenance.lastRunGcAt || null,
    lastWorktreeGcAt: maintenance.lastWorktreeGcAt || null,
    lastRunGc: maintenance.lastRunGc,
    lastWorktreeGc: maintenance.lastWorktreeGc,
  };
}

async function tickWorkstreams(workstreams) {
  runPeriodicMaintenance("tick");
  const freeMb = diskFreeMb(fs.existsSync(repo) ? repo : dispatchDir);
  if (freeMb !== null && freeMb < minFreeMb) {
    // Self-heal before pausing: workstream mode used to just park here, so a
    // finished run's workbenches or a pile of merged dev worktrees kept disk
    // below the guard until someone cleaned by hand.
    await runLowDiskMaintenance();
    const after = diskFreeMb(fs.existsSync(repo) ? repo : dispatchDir);
    if (after === null || after < minFreeMb) {
      const cooldownUntil = Date.now() + 60000;
      heartbeat({
        phase: "paused_low_disk",
        workstreamMode: true,
        freeMb: after,
        needMb: minFreeMb,
        cooldownUntil,
        maintenance: maintenanceSnapshot(),
      });
      log(`workstream paused: free disk ${after}MB < ${minFreeMb}MB`);
      return { workstreams: [], runners: [], pausedLowDisk: true, freeMb: after };
    }
    log(`low disk recovered in workstream mode: ${freeMb}MB -> ${after}MB`);
  }
  const runners = readWorkstreamRunners();
  const records = readRecords();
  // 本机槽位总量归 FACET：已经在跑的 runner 原样占着额度，本 tick 要新起的
  // run 只领剩余额度，几条 workstream 不会各自领到同一份空闲。
  const hostSlots = hostSlotTotal(process.env);
  // 只有「有活着的 runner 在带」的 run 里标 running 的包才真的占着 ACP 会话：
  // 死掉的 runner / 没有 workstream 认领的孤儿 sprint 留下的 running 是陈旧标记，
  // 不能一直吃本机额度（否则整台机器看起来永远派满，别的 workstream 永远领不到额度）。
  const liveRunnerIds = liveRunnerSprintIds(dispatchDir);
  const activeWorkstreamIds = new Set(workstreams.filter((w) => w.status === "active").map((w) => w.id));
  const liveRecords = records.filter((r) => isUnfinished(r) && (liveRunnerIds.has(r.sprintId) || activeWorkstreamIds.has(r.workstreamId)));
  // 占额度的是「此刻真在跑」的包（每个 running 包就是一个 ACP 会话），
  // 不是 run 的名义 capacity：名义值是这条 run 自己的池子上限。
  const runningOf = (rec) => (rec.packets ?? []).filter((p) => p?.status === "running").length;
  const occupiedOf = (rec) => (liveRunnerIds.has(rec.sprintId) ? runningOf(rec) : 0);
  const capacityOf = (rec) => Math.max(1, Math.floor(Number(rec.capacity) || (rec.runKind === "item" ? 1 : slotTarget)));
  let runningNow = liveRecords.reduce((sum, r) => sum + occupiedOf(r), 0);
  let grantedNow = 0;
  const grantedByRun = new Map();
  for (const rec of liveRecords) {
    if (runners.has(rec.sprintId)) { grantedByRun.set(rec.sprintId, capacityOf(rec)); continue; }
    const remaining = Math.max(0, hostSlots.total - runningNow - grantedNow);
    const granted = Math.min(capacityOf(rec), Math.max(1, remaining));
    grantedByRun.set(rec.sprintId, granted);
    grantedNow += granted;
  }
  const slotSummary = { total: hostSlots.total, source: hostSlots.source, ceiling: hostSlots.ceiling, requested: hostSlots.requested, clamped: hostSlots.clamped, running: runningNow, granted: grantedNow };
  // 总量派满（此刻在跑的会话已经等于本机总量）时不再新开 run。
  const slotsSaturated = runningNow >= hostSlots.total;
  const summaries = [];
  const syncedRepos = new Set();
  for (const ws of workstreams) {
    if (ws.status !== "active") {
      summaries.push({ id: ws.id, mode: ws.mode, strategy: ws.strategy, status: ws.status, activeRuns: 0, running: 0 });
      continue;
    }
    const active = records.filter((r) => r.workstreamId === ws.id && isUnfinished(r));
    // 冷却期（harness 熔断 10 分钟 / 无缺口等）里不重起 unfinished run 的
    // runner：以前只在 needsMore 分支看 workstreamCooldown，这条「有 run 没
    // runner」的路径不看，熔断退出后 2 秒就又拉起一轮，冷却形同虚设。
    const coolingUntil = Number(state.workstreamCooldown?.[ws.id] || 0);
    const cooling = Date.now() < coolingUntil;
    for (const rec of active) {
      if (runners.has(rec.sprintId)) continue;
      if (cooling) break;
      const baseCapacity = ws.strategy === "per-item" || rec.runKind === "item"
        ? 1
        : clampConcurrency(ws.maxSlots, slotTarget, slotTarget);
      // A refill batch is planned with only the headroom left under maxSlots;
      // keep that tighter capacity when its runner is (re)spawned.
      const recordedCapacity = Number(rec.capacity);
      const capacityForRun = Number.isFinite(recordedCapacity) && recordedCapacity >= 1 ? Math.min(baseCapacity, recordedCapacity) : baseCapacity;
      const grantedCapacity = grantedByRun.get(rec.sprintId);
      // 已经存在的 run 不能不跑：额度被别的 workstream 占满时按最小额度起 runner，
      // 只是不能再按原来的大额度铺开（否则等于绕开本机总量）。
      const effectiveCapacity = Number.isFinite(grantedCapacity) && grantedCapacity >= 1 ? Math.min(capacityForRun, grantedCapacity) : Math.min(capacityForRun, 1);
      if (Number.isFinite(grantedCapacity) && grantedCapacity < 1) {
        log(`slot budget saturated: ${rec.sprintId} starts with capacity=1 (total=${slotSummary.total} running=${runningNow})`);
      }
      const limitForRun = ws.strategy === "per-item" ? 1 : Math.max(1, Math.min(200, Number(ws.maxItems) || 200));
      spawnWorkstreamRunner({
        runId: rec.sprintId,
        workstreamId: ws.id,
        repoDir: ws.repo,
        mode: rec.mode || ws.mode,
        capacity: effectiveCapacity,
        limit: limitForRun,
        workstream: ws,
      });
    }
    let createdNow = [];
    const maxRuns = ws.strategy === "per-item" ? clampConcurrency(ws.maxSlots, slotTarget, 1) : 1;
    // Batch runs stop dispatching once their queue drains even while packets are
    // still running; tick the workstream at that point so the next batch can
    // refill freed slots instead of idling until the run fully drains. The
    // refill never exceeds the workstream's own maxSlots budget: once the
    // packets already running fill it, the next tick waits instead of stacking
    // another parallel batch run that would eat the global slot pool.
    const activePacketCount = (status) => active.reduce((sum, r) => sum + (Array.isArray(r.packets) ? r.packets : []).filter((p) => p?.status === status).length, 0);
    const maxSlotsBudget = clampConcurrency(ws.maxSlots, slotTarget, slotTarget);
    const batchRefill = ws.strategy !== "per-item" && active.length >= 1 && activePacketCount("queued") === 0 && activePacketCount("running") > 0 && activePacketCount("running") < maxSlotsBudget;
    const needsMore = active.length === 0 || (ws.strategy === "per-item" && active.length < maxRuns) || batchRefill;
    if (needsMore && slotsSaturated) {
      // 本机额度已派满：不再 tick，等已有 run 交回额度。
      summaries.push({ id: ws.id, mode: ws.mode, strategy: ws.strategy, status: ws.status, activeRuns: active.length, running: [...runners.values()].filter((r) => r.workstreamId === ws.id).length, slotBudgetExhausted: true });
      continue;
    }
    if (needsMore) {
      const until = Number(state.workstreamCooldown?.[ws.id] || 0);
      if (Date.now() < until) {
        summaries.push({ id: ws.id, mode: ws.mode, strategy: ws.strategy, status: ws.status, activeRuns: active.length, running: [...runners.values()].filter((r) => r.workstreamId === ws.id).length, cooldownUntil: until });
        continue;
      }
      if (ws.repo && !syncedRepos.has(ws.repo)) {
        syncedRepos.add(ws.repo);
        await syncRepoMainAt(ws.repo);
      }
      const res = await runFacetJson(["workstream", "tick", "--id", ws.id], 180000, {
        cwd: ws.repo,
        env: { ...withTideAcpStartupTimeout(process.env), TIDE_DISPATCH_DIR: dispatchDir, FACET_SPRINT_DIR: storeDir },
      });
      const parsed = res.parsed;
      if (!res.ok) {
        setWorkstreamCooldown(ws.id, Date.now() + 60000);
        log(`workstream tick failed ${ws.id}: ${res.error || "no output"}`);
      } else if (!parsed.created?.length) {
        const wait = parsed.reason === "no_gaps" ? 600000 : 30000;
        setWorkstreamCooldown(ws.id, Date.now() + wait);
      } else {
        for (const c of parsed.created) {
          spawnWorkstreamRunner({
            runId: c.runId,
            workstreamId: ws.id,
            repoDir: ws.repo,
            mode: c.mode || ws.mode,
            capacity: c.capacity ?? (ws.strategy === "per-item" ? 1 : clampConcurrency(ws.maxSlots, slotTarget, slotTarget)),
            limit: ws.strategy === "per-item" ? 1 : (ws.maxItems || 200),
            workstream: ws,
          });
          createdNow.push(c.runId);
        }
      }
    }
    const liveNow = readWorkstreamRunners();
    summaries.push({
      id: ws.id,
      name: ws.name,
      mode: ws.mode,
      strategy: ws.strategy,
      label: ws.label,
      status: ws.status,
      activeRuns: active.length + createdNow.length,
      running: [...liveNow.values()].filter((r) => r.workstreamId === ws.id).length,
      verifyCommand: ws.verifyCommand ?? null,
      createdNow,
    });
  }
  const liveRunners = [...readWorkstreamRunners().values()].map((r) => ({ runId: r.runId, workstreamId: r.workstreamId, pid: r.pid, mode: r.mode, startedAt: r.startedAt }));
  heartbeat({
    phase: "running",
    workstreamMode: true,
    slotBudget: slotSummary,
    workstreams: summaries,
    runners: liveRunners,
    workstreamRunnerFile,
    maintenance: maintenanceSnapshot(),
  });
  return { workstreams: summaries, runners: liveRunners, slotBudget: slotSummary };
}

async function syncRepoMain() {
  if (!fs.existsSync(path.join(repo, ".git"))) return;
  if (String(env.TIDE_SPRINT_SYNC_BEFORE_PLAN ?? "1") === "0") return;
  const refspec = `+refs/heads/main:refs/remotes/${landRemote}/main`;
  const fetched = await runCommandAsync("git", ["-C", repo, "fetch", landRemote, refspec], { timeoutMs: 60000 });
  if (fetched.status !== 0) {
    log(`sync ${landRemote}/main failed (continuing on current tree): ${String(fetched.stderr || fetched.stdout || "").trim().slice(-200)}`);
    return;
  }
  const shaRes = await runCommandAsync("git", ["-C", repo, "rev-parse", "--verify", `refs/remotes/${landRemote}/main`], { timeoutMs: 10000 });
  const sha = String(shaRes.stdout || "").trim();
  if (!sha) return;
  const reset = await runCommandAsync("git", ["-C", repo, "reset", "--hard", sha], { timeoutMs: 60000 });
  if (reset.status === 0) log(`synced repo to ${landRemote}/main ${sha.slice(0, 10)} before planning new sprint`);
  else log(`sync reset ${sha.slice(0, 10)} failed (continuing): ${String(reset.stderr || reset.stdout || "").trim().slice(-200)}`);
}

function spawnRunner({ sprintId, reuse, runCapacity = capacity }) {
  fs.mkdirSync(dispatchDir, { recursive: true });
  const slotCapacity = clampConcurrency(runCapacity, capacityLimit, capacity);
  try {
    const pruned = pruneDoubaoAcpLocalStorage({ env: process.env, sprintRoot: storeDir });
    if (pruned.pruned > 0) log(`doubao storage prune: files=${pruned.pruned} removedKeys=${pruned.removedKeys} saved=${pruned.savedBytes}B`);
  } catch (err) {
    log(`doubao storage prune failed: ${err?.message ?? err}`);
  }
  const devMode = readDevMode();
  const args = [
    facetCli,
    "sprint",
    "loop",
    "--repo", repo,
    "--id", sprintId,
    "--mode", devMode,
    "--limit", String(limit),
    "--capacity", String(slotCapacity),
    "--harness", "doubao-acp",
    "--auto-integrate",
    "--include-changes",
  ];
  if (verifyCommand) args.push("--verify-command", verifyCommand);
  if (env.FACET_SPRINT_DIR) args.push("--dir", storeDir);

  fs.mkdirSync(path.dirname(loopLogFile), { recursive: true });
  const logStream = fs.createWriteStream(loopLogFile, { flags: "a" });
  logStream.write(`\n=== ${new Date().toISOString()} start sprint loop id=${sprintId} mode=${devMode} reuse=${reuse} capacity=${slotCapacity} limit=${limit} repo=${repo} ===\n`);
  const child = spawn(process.execPath, args, {
    cwd: repo,
    env: { ...withTideAcpStartupTimeout(process.env), TIDE_DRIVE_REPO: repo },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const startedAt = Date.now();
  let tail = "";
  const onData = (chunk) => {
    logStream.write(chunk);
    tail = (tail + chunk.toString("utf8")).slice(-2 * 1024 * 1024);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const active = activeSprintRunners().filter((r) => Number(r.pid) !== Number(child.pid));
  active.push({ pid: child.pid, sprintId, capacity: slotCapacity, startedAt, logFile: loopLogFile, supervisorPid: process.pid, reuse: !!reuse });
  writeSprintRunners(active);
  state.runnerPid = child.pid;
  state.runnerSprintId = sprintId;
  try { fs.writeFileSync(runnerPidFile, String(child.pid) + "\n", "utf8"); } catch { /* ignore */ }
  writeJsonAtomic(runnerStateFile, { pid: child.pid, sprintId, devMode, reuse, startedAt, logFile: loopLogFile, capacity: slotCapacity, supervisorPid: process.pid });
  log(`spawned sprint loop id=${sprintId} mode=${devMode} reuse=${reuse} pid=${child.pid} capacity=${slotCapacity} limit=${limit}`);
  heartbeat({ phase: "running", runnerPid: child.pid, sprintId, startedAt, reuse, capacity: slotCapacity });

  let settled = false;
  const settle = (code, signal, err) => {
    if (settled) return;
    settled = true;
    try { logStream.end(); } catch { /* ignore */ }
    const elapsedMs = Date.now() - startedAt;
    let parsed = null;
    const lines = tail.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try { parsed = JSON.parse(lines[i]); break; } catch { /* keep looking */ }
    }
    const stats = parsed?.stats ? { total: parsed.stats.total, byStatus: parsed.stats.byStatus } : null;
    const rec = readJson(path.join(storeDir, `${sprintId}.json`));
    let cooldownMs = 5000;
    let reason = "completed";
    if (err) { cooldownMs = 60000; reason = "spawn_error"; }
    else if (code !== 0) { cooldownMs = 60000; reason = `exit_${code ?? signal ?? "unknown"}`; }
    else if (parsed?.lowDisk || rec?.status === "paused_low_disk") { cooldownMs = 180000; reason = "paused_low_disk"; }
    else if (systemicPauseCooldown(parsed, rec)) {
      // harness 运行时不可用（例：doubao 共享服务起不来）：runner 在 systemicPause
      // 里给了 cooldownMs（harness 级停顿），按它等，不再 60s 就重启试探。
      const pauseCd = systemicPauseCooldown(parsed, rec);
      cooldownMs = pauseCd.cooldownMs;
      reason = pauseCd.reason;
    }
    else if (parsed?.skipped && parsed?.reason === "no runnable packets") {
      const hasWork = (rec?.packets ?? []).some((p) => ["queued", "running", "interrupted", "awaiting_integration"].includes(p.status));
      cooldownMs = hasWork ? 30000 : 600000;
      reason = hasWork ? "skipped_retry" : "no_remaining_work";
    } else if (parsed?.planned && Number(parsed.planned.total) === 0) {
      cooldownMs = 600000;
      reason = "no_gaps";
    } else if (elapsedMs < 10000) {
      cooldownMs = 30000;
      reason = "quick_exit";
    }
    const remaining = activeSprintRunners().filter((r) => Number(r.pid) !== Number(child.pid));
    writeSprintRunners(remaining);
    const isPrimary = Number(state.runnerPid) === Number(child.pid);
    log(`sprint loop exited id=${sprintId} code=${code ?? signal} elapsed=${Math.round(elapsedMs / 1000)}s reason=${reason} capacity=${slotCapacity} activeRunners=${remaining.length} stats=${JSON.stringify(stats)}`);
    if (!isPrimary) return;
    if (remaining.length > 0) {
      // Promote another live overlapping runner to the primary pointer. Only
      // no_gaps / error exits pause slot refilling; normal completion lets the
      // tick immediately fill slots freed by this runner.
      const next = remaining[remaining.length - 1];
      state.runnerPid = Number(next.pid);
      state.runnerSprintId = next.sprintId || null;
      state.cooldownUntil = reason === "completed"
        ? 0
        : Date.now() + Math.min(cooldownMs, 30000);
      try { fs.writeFileSync(runnerPidFile, String(next.pid) + "\n", "utf8"); } catch { /* ignore */ }
      writeJsonAtomic(runnerStateFile, { pid: next.pid, sprintId: next.sprintId || null, devMode, reuse: !!next.reuse, startedAt: next.startedAt, logFile: next.logFile || loopLogFile, capacity: next.capacity, promotedAfter: sprintId, supervisorPid: process.pid });
      heartbeat({ phase: "running", runnerPid: next.pid, sprintId: next.sprintId || null, startedAt: next.startedAt || null, activeRunners: remaining.length });
      return;
    }
    state.cooldownUntil = Date.now() + cooldownMs;
    state.runnerPid = null;
    state.runnerSprintId = null;
    try { fs.rmSync(runnerPidFile, { force: true }); } catch { /* ignore */ }
    writeJsonAtomic(runnerStateFile, { pid: null, sprintId, finishedAt: Date.now(), exitCode: code, signal: signal ?? null, elapsedMs, reason, stats });
    log(`cooldown=${Math.round(cooldownMs / 1000)}s stats=${JSON.stringify(stats)}`);
    heartbeat({ phase: "cooldown", lastSprintId: sprintId, lastExitReason: reason, lastExitCode: code, lastStats: stats, elapsedMs, cooldownUntil: state.cooldownUntil });
  };
  child.on("error", (error) => settle(null, null, error));
  child.on("close", (code, signal) => settle(code, signal, null));
}

let tickInFlight = false;

async function tick() {
  if (tickInFlight) return;
  tickInFlight = true;
  try {
    await runTick();
  } catch (err) {
    log(`tick failed: ${err?.stack || err}`);
  } finally {
    tickInFlight = false;
  }
}

function supervisorRuntimeReleaseDir() {
  const script = path.resolve(process.argv[1] || fileURLToPath(import.meta.url));
  const m = script.match(/^(.*\/\.facet\/runtime\/releases\/[^/]+)\//);
  return m ? path.resolve(m[1]) : null;
}

function runtimeCurrentReleaseDir() {
  try {
    const root = env.FACET_RUNTIME_DIR || path.join(os.homedir(), ".facet", "runtime");
    return path.resolve(fs.realpathSync(path.join(root, "current")));
  } catch { return null; }
}

async function runTick() {
  state.lastTickAt = Date.now();
  // A supervisor pinned by the launcher guard while a sprint was busy must not
  // roll into the next sprint after its old release stops being active: retire
  // at the first idle moment so the launcher starts the current release.
  const ownRelease = supervisorRuntimeReleaseDir();
  const currentRelease = runtimeCurrentReleaseDir();
  if (ownRelease && currentRelease && path.resolve(ownRelease) !== currentRelease) {
    const liveRunners = pruneAndReadSprintRunners().length + readWorkstreamRunners().size;
    const trackedAlive = state.runnerPid ? pidAlive(Number(state.runnerPid)) : false;
    if (liveRunners === 0 && !trackedAlive) {
      log(`release switched ${path.basename(ownRelease)} -> ${path.basename(currentRelease)}; no live runner, exiting so launcher starts the new supervisor`);
      try { cleanupPid(); } catch { /* best effort */ }
      process.exit(0);
    }
  }
  const mode = readMode();
  if (mode !== state.lastMode) {
    log(`mode=${mode}`);
    state.lastMode = mode;
  }
  const workstreams = readWorkstreamRecords();
  if (mode === "sprint" && workstreams.length > 0) {
    await tickWorkstreams(workstreams);
    return;
  }
  const active = pruneAndReadSprintRunners();
  if (active.length) {
    const details = active.map((entry) => ({ ...entry, ...sprintRunnerLoad(entry) }));
    const totalLoad = details.reduce((sum, d) => sum + Number(d.load || 0), 0);
    const freeSlots = Math.max(0, capacity - totalLoad);
    const primary = details.find((d) => Number(d.pid) === Number(state.runnerPid)) || details[details.length - 1];
    const rec = primary.rec;
    if (Number(primary.pid) !== Number(state.runnerPid)) {
      state.runnerPid = Number(primary.pid);
      state.runnerSprintId = primary.sprintId || null;
    }
    heartbeat({
      phase: "running",
      runnerPid: primary.pid,
      sprintId: primary.sprintId || null,
      startedAt: primary.startedAt || null,
      record: summarize(rec),
      cleanup: rec?.cleanup ?? null,
      activeRunners: details.map((d) => ({
        pid: d.pid,
        sprintId: d.sprintId || null,
        capacity: d.capacity,
        load: d.load,
        running: d.running,
        queued: d.queued,
        awaiting: d.awaiting,
      })),
      totalLoad,
      freeSlots,
    });
    if (mode !== "sprint" || freeSlots <= 0) return;
    if (Date.now() < state.cooldownUntil) return;
    const freeMb = diskFreeMb(fs.existsSync(repo) ? repo : dispatchDir);
    if (freeMb !== null && freeMb < minFreeMb) {
      log(`skip overlapping sprint: free disk ${freeMb}MB < ${minFreeMb}MB (active=${details.length} freeSlots=${freeSlots})`);
      return;
    }
    if (!fs.existsSync(facetCli)) return;
    // Tail overlap: the active runner(s) have no more queued work, so their
    // unused slots are safe to fill with a fresh batch now instead of waiting
    // for the last running packet to exit.
    await syncRepoMain();
    spawnRunner({ sprintId: makeSprintId(), reuse: false, runCapacity: freeSlots });
    return;
  }
  if (mode !== "sprint") {
    heartbeat({ phase: "idle_mode", reason: `pump mode is ${mode}`, lastSprintId: state.runnerSprintId });
    return;
  }
  if (Date.now() < state.cooldownUntil) {
    heartbeat({ phase: "cooldown", cooldownUntil: state.cooldownUntil, remainingSec: Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000)) });
    return;
  }
  let free = diskFreeMb(fs.existsSync(repo) ? repo : dispatchDir);
  if (free !== null && free < minFreeMb) {
    // Self-heal before pausing: the loop may not be running (e.g. it just
    // exited or crashed), so reclaim terminal/orphan worktrees right here
    // instead of sitting in paused_low_disk until someone cleans manually.
    const latest = readRecords()[0];
    let after = free;
    if (fs.existsSync(facetCli)) {
      try {
        let cleaned = await runFacetJson(["sprint", "cleanup", "--all-sprints", "--dir", storeDir], 180000);
        if (!cleaned.ok && latest) {
          // Rolling back to a release without --all-sprints: keep the latest
          // sprint as a safe fallback instead of leaving disk unreclaimed.
          cleaned = await runFacetJson(["sprint", "cleanup", "--id", latest.sprintId, "--dir", storeDir], 180000);
        }
        after = diskFreeMb(fs.existsSync(repo) ? repo : dispatchDir);
        log(`low disk ${free}MB < ${minFreeMb}MB: sprint cleanup --all-sprints ok=${cleaned.ok} code=${cleaned.code ?? null} -> ${after}MB`);
      } catch (err) {
        log(`low disk ${free}MB < ${minFreeMb}MB: sprint cleanup failed: ${err?.message ?? err}`);
      }
    }
    if (after !== null && after >= minFreeMb) {
      free = after;
    } else {
      state.cooldownUntil = Date.now() + 60000;
      heartbeat({ phase: "paused_low_disk", freeMb: after, needMb: minFreeMb, cooldownUntil: state.cooldownUntil });
      log(`paused: free disk ${after}MB < ${minFreeMb}MB`);
      return;
    }
  }
  if (!fs.existsSync(facetCli)) {
    state.cooldownUntil = Date.now() + 60000;
    heartbeat({ phase: "facet_cli_missing", facetCli });
    log(`facet CLI missing at ${facetCli}`);
    return;
  }
  const records = readRecords();
  const unfinished = records.find(isUnfinished);
  if (unfinished) {
    spawnRunner({ sprintId: unfinished.sprintId, reuse: true });
    return;
  }
  // New batch: plan from the latest remote main, not a stale pump checkout.
  await syncRepoMain();
  spawnRunner({ sprintId: makeSprintId(), reuse: false });
}

// single instance
fs.mkdirSync(dispatchDir, { recursive: true });
const existingPid = Number(readText(supervisorPidFile) || 0);
if (pidAlive(existingPid) && existingPid !== process.pid) {
  log(`already running pid=${existingPid}, exiting`);
  process.exit(0);
}
fs.writeFileSync(supervisorPidFile, String(process.pid) + "\n", "utf8");
const cleanupPid = () => {
  try {
    if (Number(readText(supervisorPidFile) || 0) === process.pid) fs.rmSync(supervisorPidFile, { force: true });
  } catch { /* ignore */ }
};
process.on("exit", cleanupPid);
process.on("SIGINT", () => { cleanupPid(); process.exit(0); });
process.on("SIGTERM", () => { cleanupPid(); process.exit(0); });
process.on("uncaughtException", (err) => { log(`uncaught: ${err?.stack || err}`); });
process.on("unhandledRejection", (err) => { log(`unhandled: ${err?.stack || err}`); });

log(`up pid=${process.pid} repo=${repo} store=${storeDir} mode=${readMode()} devMode=${readDevMode()} capacity=${capacity} limit=${limit} facetCli=${facetCli}`);
try {
  // Supervisor startup must NEVER delete a checkout. Even non-resumable
  // statuses may still own uncommitted WIP/human evidence; disk reclamation is
  // an explicit `sprint cleanup` action, not a crash-recovery side effect.
  const keepWorktrees = new Set();
  const resumable = new Set(["running", "queued", "interrupted", "verify_failed", "blocked", "needs_attention", "awaiting_integration", "merge_conflict", "failed"]);
  for (const rec of readRecords()) {
    for (const pkt of rec?.packets ?? []) {
      if (!pkt?.worktree) continue;
      if (resumable.has(pkt.status)) keepWorktrees.add(path.resolve(pkt.worktree));
    }
  }
  const swept = sweepOrphanLeases({ dispatchDir, removeWorktrees: false, keepWorktrees });
  if (swept.swept.length) log(`startup worktree lease sweep: released=${swept.swept.length} kept=${swept.swept.filter((l) => l.worktreeKept).length} active=${swept.active} worktreesRemoved=0`);
} catch (err) {
  log(`startup worktree lease sweep failed: ${err?.message ?? err}`);
}
heartbeat({ phase: "starting" });

tick();
setInterval(tick, intervalMs);