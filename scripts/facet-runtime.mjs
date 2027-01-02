#!/usr/bin/env node
// ── Local FACET runtime release manager ──────────────────────────────────────
//
// Keeps local canonical FACET services on an immutable release of origin/main:
//   fetch -> build release in ~/.facet/runtime/releases/<sha> -> smoke ->
//   atomic switch of ~/.facet/runtime/current -> restart launchd -> health
//   verify (buildSha must match) -> rollback on failure -> prune old releases.
//
// Commands:
//   facet-runtime.mjs status [--json]
//   facet-runtime.mjs sync [--force] [--no-restart]
//   facet-runtime.mjs activate <sha> [--no-restart]
//   facet-runtime.mjs gc
//   facet-runtime.mjs init [--repo <checkout>] [--shared-node-modules <dir>] [--shared-web-node-modules <dir>]
//
// Config lives in $FACET_RUNTIME_DIR/config.json (default ~/.facet/runtime);
// state in state.json; logs in logs/sync.log. All mutating commands take
// $FACET_RUNTIME_DIR/sync.lock so only one writer can update/restart at once.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const RELEASE_META_FILE = ".facet-release.json";

// Cross-version contract for the local runtime files (release metadata,
// state.json, leases). New managers understand every version listed here; an
// unknown/newer version is reported as unhealthy and the manager refuses to
// overwrite state instead of silently corrupting it.
export const RUNTIME_CONTRACT = {
  name: "facet-local-runtime",
  version: 1,
  stateVersion: 1,
  releaseMetaVersion: 1,
  leaseVersion: 1,
  supportedStateVersions: [0, 1],
};

export const DEFAULT_CONFIG = {
  repo: null,
  remote: "origin",
  branch: "main",
  keepReleases: 2,
  debounceSec: 45,
  maxDebounceSec: 180,
  retryDelaySec: 300,
  healthTimeoutSec: 60,
  healthPollMs: 1000,
  // Self-protection: refuse to build when the runtime volume drops below this
  // watermark. 1 GiB is enough here because **releases are built in GitHub CI**
  // (snapshot pump → facet-image → ccr) and this lane only materialises a
  // release; the 4 GiB default was from when the local lane also built images,
  // and it wedged the sync on a machine whose volume hovers at 1.5–3 GiB
  // (measured 2027-01-02: "disk free 1.5 GiB < 4.0 GiB watermark; skipping build").
  // Raise it (config or --min-free-bytes) if you re-enable local image builds.
  minFreeBytes: 1024 * 1024 * 1024,
  leaseTtlMs: 45000,
  leaseHeartbeatMs: 10000,
  rollbackHistoryLimit: 10,
  sharedNodeModules: null,
  sharedWebNodeModules: null,
  sharedHostWebNodeModules: null,
  restartLabels: [
    "cloud.finddata.facet-broker",
    "cloud.finddata.facet-capability-tick",
    "cloud.finddata.facet-work-steward",
    "cloud.finddata.facet-goal-continue",
    "cloud.finddata.facet-metrics",
  ],
  healthChecks: [
    { name: "facet-api-health", url: "http://127.0.0.1:3155/api/health", expectBuildSha: true },
  ],
};

const FLAG_KEYS = new Map([
  ["--runtime-dir", "runtimeDir"],
  ["--repo", "repo"],
  ["--remote", "remote"],
  ["--branch", "branch"],
  ["--keep", "keepReleases"],
  ["--debounce-sec", "debounceSec"],
  ["--max-debounce-sec", "maxDebounceSec"],
  ["--retry-delay-sec", "retryDelaySec"],
  ["--health-timeout-sec", "healthTimeoutSec"],
  ["--health-poll-ms", "healthPollMs"],
  ["--min-free-bytes", "minFreeBytes"],
  ["--lease-ttl-ms", "leaseTtlMs"],
  ["--lease-heartbeat-ms", "leaseHeartbeatMs"],
  ["--shared-node-modules", "sharedNodeModules"],
  ["--shared-web-node-modules", "sharedWebNodeModules"],
  ["--shared-host-web-node-modules", "sharedHostWebNodeModules"],
  ["--release", "release"],
]);

const BOOL_FLAGS = new Map([
  ["--json", "json"],
  ["--force", "force"],
  ["--no-restart", "noRestart"],
  ["--help", "help"],
  ["-h", "help"],
]);

export function shortSha(sha) {
  return String(sha || "").slice(0, 12);
}

export function defaultRuntimeDir(env = process.env) {
  return path.resolve(env.FACET_RUNTIME_DIR || path.join(os.homedir(), ".facet", "runtime"));
}

export function parseArgs(argv = []) {
  // A leading flag (e.g. `--help`) is not a command; keep the default
  // command so manager smoke validation (`node facet-runtime.mjs --help`)
  // works like every other CLI.
  const hasCommand = argv.length > 0 && !String(argv[0]).startsWith("-");
  const command = hasCommand ? argv[0] : "status";
  const rest = hasCommand ? argv.slice(1) : argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (BOOL_FLAGS.has(arg)) {
      flags[BOOL_FLAGS.get(arg)] = true;
      continue;
    }
    if (FLAG_KEYS.has(arg)) {
      const value = rest[i + 1];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      const key = FLAG_KEYS.get(arg);
      flags[key] = [
        "keepReleases",
        "debounceSec",
        "maxDebounceSec",
        "retryDelaySec",
        "healthTimeoutSec",
        "healthPollMs",
        "minFreeBytes",
        "leaseTtlMs",
        "leaseHeartbeatMs",
      ].includes(key)
        ? Number(value)
        : value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`unknown flag: ${arg}`);
    positional.push(arg);
  }
  return { command, flags, positional };
}

export function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

export function loadConfig({ runtimeDir, flags = {} } = {}) {
  const file = path.join(runtimeDir, "config.json");
  const fromFile = readJson(file) || {};
  const config = { ...DEFAULT_CONFIG, ...fromFile };
  for (const [key, value] of Object.entries(flags)) {
    if (["runtimeDir", "json", "force", "noRestart", "help", "release"].includes(key)) continue;
    if (value !== undefined && !Number.isNaN(value)) config[key] = value;
  }
  if (!config.repo) config.repo = process.env.FACET_RUNTIME_REPO || null;
  config.sharedNodeModules =
    config.sharedNodeModules || (config.repo ? path.join(config.repo, "node_modules") : null);
  config.sharedWebNodeModules =
    config.sharedWebNodeModules || (config.repo ? path.join(config.repo, "facet", "web", "node_modules") : null);
  config.sharedHostWebNodeModules =
    config.sharedHostWebNodeModules || (config.repo ? path.join(config.repo, "web", "node_modules") : null);
  return config;
}

export function readState(runtimeDir) {
  return readJson(path.join(runtimeDir, "state.json")) || {};
}

export function writeState(runtimeDir, state) {
  const next =
    state && state.runtimeSchemaVersion == null
      ? { ...state, runtimeSchemaVersion: RUNTIME_CONTRACT.stateVersion }
      : state;
  atomicWriteJson(path.join(runtimeDir, "state.json"), next);
}

export function createLogger(runtimeDir, fileName = "sync.log") {
  const logDir = path.join(runtimeDir, "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const file = path.join(logDir, fileName);
  const eventsFile = path.join(logDir, "events.jsonl");
  const log = (message) => {
    const line = `[${new Date().toISOString()}] ${message}`;
    console.log(line);
    fs.appendFileSync(file, `${line}\n`);
  };
  log.event = (event, fields = {}) => {
    const record = { ts: new Date().toISOString(), event, pid: process.pid, ...fields };
    try {
      fs.appendFileSync(eventsFile, `${JSON.stringify(record)}\n`);
    } catch {
      // event logging is observability only; never fail the sync over it
    }
    return record;
  };
  return log;
}

export function readRecentEvents(runtimeDir, limit = 50) {
  try {
    const text = fs.readFileSync(path.join(runtimeDir, "logs", "events.jsonl"), "utf8");
    return text
      .split("\n")
      .filter(Boolean)
      .slice(-Math.max(1, limit))
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function nearestExistingDir(dir) {
  let cur = path.resolve(dir);
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return process.cwd();
    cur = parent;
  }
  return cur;
}

export function humanBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n)) return "?";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function diskStatus(dir, { statfs = fs.statfsSync, now = new Date() } = {}) {
  const target = nearestExistingDir(dir);
  try {
    if (typeof statfs !== "function") throw new Error("statfs unavailable");
    const s = statfs(target) || {};
    const bsize = Number(s.bsize || 0);
    const freeBytes = Number(s.bavail ?? s.bfree ?? 0) * bsize;
    const totalBytes = Number(s.blocks ?? 0) * bsize;
    return {
      supported: true,
      dir: target,
      checkedAt: now instanceof Date ? now.toISOString() : new Date(now).toISOString(),
      freeBytes,
      totalBytes,
      freeGb: Math.round((freeBytes / 1024 ** 3) * 100) / 100,
      totalGb: Math.round((totalBytes / 1024 ** 3) * 100) / 100,
    };
  } catch (err) {
    return {
      supported: false,
      dir: target,
      checkedAt: now instanceof Date ? now.toISOString() : new Date(now).toISOString(),
      freeBytes: null,
      totalBytes: null,
      freeGb: null,
      totalGb: null,
      error: err.message,
    };
  }
}

export function evaluateDiskGuard({ runtimeDir, config = {}, statfs = fs.statfsSync, now = new Date() } = {}) {
  const disk = diskStatus(runtimeDir, { statfs, now });
  const minFreeBytes = Number(config.minFreeBytes ?? DEFAULT_CONFIG.minFreeBytes);
  const ok = !disk.supported || (disk.freeBytes != null && disk.freeBytes >= minFreeBytes);
  return {
    ...disk,
    ok,
    minFreeBytes,
    minFreeGb: Math.round((minFreeBytes / 1024 ** 3) * 100) / 100,
    reason: ok ? null : `disk free ${humanBytes(disk.freeBytes)} < ${humanBytes(minFreeBytes)} watermark`,
  };
}

export function releaseContract(meta) {
  const c = meta && typeof meta.contract === "object" && meta.contract ? meta.contract : {};
  return {
    name: typeof c.name === "string" ? c.name : RUNTIME_CONTRACT.name,
    version: Number(c.version ?? 0) || 0,
    stateVersion: Number(c.stateVersion ?? 0) || 0,
    releaseMetaVersion: Number(c.releaseMetaVersion ?? 0) || 0,
    leaseVersion: Number(c.leaseVersion ?? 0) || 0,
  };
}

export function checkRuntimeCompatibility({ runtimeDir = null, state = runtimeDir ? readState(runtimeDir) : {}, releases = [] } = {}) {
  const issues = [];
  const stateVersion = Number(state.runtimeSchemaVersion ?? 0);
  if (!RUNTIME_CONTRACT.supportedStateVersions.includes(stateVersion)) {
    issues.push(`state.json schema v${stateVersion} is not supported by manager v${RUNTIME_CONTRACT.version}`);
  }
  for (const key of ["activeSha", "activePath", "pendingSha", "previousSha", "lastError", "failedSha"]) {
    if (state[key] != null && typeof state[key] !== "string") issues.push(`state.${key} must be a string or null`);
  }
  if (state.rollbackHistory != null && !Array.isArray(state.rollbackHistory)) issues.push("state.rollbackHistory must be an array");
  const checkedReleases = [];
  for (const r of releases) {
    if (!r || !r.meta) continue;
    const c = releaseContract(r.meta);
    checkedReleases.push({ sha: r.sha, contract: c });
    if (c.version > RUNTIME_CONTRACT.version) {
      issues.push(`release ${shortSha(r.sha)} requires runtime contract v${c.version} > manager v${RUNTIME_CONTRACT.version}`);
    }
    if (!RUNTIME_CONTRACT.supportedStateVersions.includes(c.stateVersion)) {
      issues.push(`release ${shortSha(r.sha)} declares state schema v${c.stateVersion}, unsupported by manager v${RUNTIME_CONTRACT.version}`);
    }
  }
  return {
    ok: issues.length === 0,
    manager: RUNTIME_CONTRACT,
    stateVersion,
    releases: checkedReleases,
    issues,
  };
}

export function readLeaseFiles(runtimeDir) {
  const dir = path.join(runtimeDir, "leases");
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  const leases = [];
  for (const name of names) {
    const parsed = readJson(path.join(dir, name));
    if (parsed && typeof parsed === "object") leases.push({ ...parsed, file: path.join(dir, name) });
  }
  return leases;
}

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function liveLeases(runtimeDir, { now = Date.now(), pidAlive = isPidAlive } = {}) {
  return readLeaseFiles(runtimeDir).filter((lease) => {
    const expires = Date.parse(lease.expiresAt || 0);
    if (!Number.isFinite(expires) || expires <= now) return false;
    return pidAlive(lease.pid) || (lease.childPid && pidAlive(lease.childPid));
  });
}

/** Is a pid recorded in the lock still a live process? EPERM means alive-but-other-user. */
function lockHolderAlive(lockDir) {
  let pid;
  try {
    pid = Number.parseInt(fs.readFileSync(path.join(lockDir, "pid"), "utf8").trim(), 10);
  } catch {
    return null; // no pid file: fall back to the mtime rule
  }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function acquireLock(runtimeDir, { staleMs = 30 * 60 * 1000 } = {}) {
  const lockDir = path.join(runtimeDir, "sync.lock");
  fs.mkdirSync(runtimeDir, { recursive: true });
  try {
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, "pid"), `${process.pid}\n`);
    return {
      path: lockDir,
      release() {
        fs.rmSync(lockDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    try {
      const stat = fs.statSync(lockDir);
      // A lock whose holder pid is GONE is stale immediately, not in 30 minutes:
      // a sync killed mid-run (SIGKILL, terminal closed) otherwise blocks every
      // later sync with "another sync holds the lock" for half an hour while
      // nothing holds it at all (2026-12-30, lock left by a dead pid).
      const alive = lockHolderAlive(lockDir);
      if (alive === false || Date.now() - stat.mtimeMs > staleMs) {
        fs.rmSync(lockDir, { recursive: true, force: true });
        return acquireLock(runtimeDir, { staleMs });
      }
    } catch {
      // lock disappeared between calls; try once more
      return acquireLock(runtimeDir, { staleMs });
    }
    return null;
  }
}

export function readReleaseMeta(releaseDir) {
  const meta = readJson(path.join(releaseDir, RELEASE_META_FILE));
  return meta || {};
}

export function resolveWebAsset(releaseDir) {
  try {
    const html = fs.readFileSync(path.join(releaseDir, "facet", "web", "dist", "index.html"), "utf8");
    const assets = [...html.matchAll(/(?:src|href)\s*=\s*["']\/?((?:assets\/)?[^"']+\.js)["']/g)].map(
      (m) => m[1],
    );
    return assets.find((asset) => /(?:^|\/)index-[^/]+\.js$/.test(asset)) || assets[0] || null;
  } catch {
    return null;
  }
}

export function readActiveRelease(runtimeDir) {
  const currentPath = path.join(runtimeDir, "current");
  try {
    const releaseDir = fs.realpathSync(currentPath);
    const meta = readReleaseMeta(releaseDir);
    const sha = meta.sha || path.basename(releaseDir);
    return { currentPath, path: releaseDir, sha, meta };
  } catch {
    return null;
  }
}

export function atomicSymlink(target, linkPath) {
  const tmp = `${linkPath}.next-${process.pid}-${Date.now()}`;
  try {
    fs.unlinkSync(tmp);
  } catch {
    // best-effort cleanup of a stale temp link
  }
  fs.symlinkSync(target, tmp);
  fs.renameSync(tmp, linkPath);
}

export function updatePendingDebounce({
  state,
  targetSha,
  now = Date.now(),
  debounceSec = 0,
  maxDebounceSec = 180,
  force = false,
}) {
  const clear = { ...state, pendingSha: null, pendingSince: null, pendingFirstAt: null };
  if (force || !debounceSec || debounceSec <= 0) {
    return { wait: false, nextState: clear };
  }
  if (state.activeSha === targetSha) {
    return { wait: false, nextState: clear };
  }
  const nowIso = new Date(now).toISOString();
  const firstAt = Date.parse(state.pendingFirstAt || state.pendingSince || "");
  const maxWaitMs = maxDebounceSec > 0 ? maxDebounceSec * 1000 : Number.POSITIVE_INFINITY;
  const maxWaitReached = Number.isFinite(firstAt) && now - firstAt >= maxWaitMs;
  let nextState = state;
  if (state.pendingSha !== targetSha) {
    nextState = {
      ...state,
      pendingSha: targetSha,
      pendingSince: nowIso,
      pendingFirstAt: Number.isFinite(firstAt) ? state.pendingFirstAt || state.pendingSince : nowIso,
    };
  }
  if (maxWaitReached) {
    return { wait: false, nextState: { ...clear } };
  }
  const since = Date.parse(nextState.pendingSince || "");
  if (!Number.isFinite(since) || now - since >= debounceSec * 1000) {
    return { wait: false, nextState: { ...clear } };
  }
  return { wait: true, nextState };
}

export function selectReleasesToPrune(releases, { activeSha, previousSha, keepReleases = 2 } = {}) {
  const sorted = [...releases].sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
  const keep = new Set([activeSha, previousSha].filter(Boolean));
  for (const release of sorted) {
    if (keep.size >= keepReleases) break;
    keep.add(release.sha);
  }
  return sorted.filter((release) => !keep.has(release.sha));
}

export function listReleases(runtimeDir) {
  const root = path.join(runtimeDir, "releases");
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => {
        const dir = path.join(root, entry.name);
        const meta = readReleaseMeta(dir);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(path.join(dir, RELEASE_META_FILE)).mtimeMs;
        } catch {
          try {
            mtimeMs = fs.statSync(dir).mtimeMs;
          } catch {
            mtimeMs = 0;
          }
        }
        return { sha: meta.sha || entry.name, dir, mtimeMs, meta };
      });
  } catch {
    return [];
  }
}

export function git(repo, args, { log = () => {}, allowFailure = false } = {}) {
  const result = spawnSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    const detail = (result.stderr || result.stdout || "").trim().split("\n").slice(-6).join("\n");
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${detail}`);
  }
  if (result.status !== 0) log(`git ${args.join(" ")} -> exit ${result.status}`);
  return (result.stdout || "").trim();
}

export function runtimeTrackingRef(branch) {
  return `refs/facet-runtime/remotes/${branch}`;
}

export function fetchLatest({ repo, remote, branch, log = () => {}, attempts = 3, retryDelayMs = 1000 } = {}) {
  const ref = runtimeTrackingRef(branch);
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      // Fetch into a runtime-private ref: Tide fetches update
      // refs/remotes/<remote>/<branch> concurrently, which makes a shared-ref
      // fetch fail with "incorrect old value provided".
      git(repo, ["fetch", "--no-tags", remote, `+refs/heads/${branch}:${ref}`], { log });
      const sha = git(repo, ["rev-parse", "--verify", `${ref}^{commit}`], { log });
      return { ref, sha };
    } catch (err) {
      lastError = err;
      if (attempt < attempts) {
        log(
          `fetch ${remote}/${branch} failed (attempt ${attempt}/${attempts}): ${String(err.message).split("\n")[0]}; retrying`,
        );
        spawnSync("sleep", [String((retryDelayMs * attempt) / 1000)]);
      }
    }
  }
  throw lastError;
}

function removeWorktree(repo, dir, log) {
  if (!fs.existsSync(dir)) return;
  const insideReleases = path.resolve(dir).includes(`${path.sep}releases${path.sep}`);
  if (!insideReleases) throw new Error(`refusing to remove non-release directory: ${dir}`);
  // Clonefile-materialized releases have no .git metadata; only ask git to
  // unregister legacy worktree-backed releases.
  if (fs.existsSync(path.join(dir, ".git"))) {
    git(repo, ["worktree", "remove", "--force", dir], { log, allowFailure: true });
  }
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  git(repo, ["worktree", "prune"], { log, allowFailure: true });
}

const CLONEFILE_PY = [
  "import ctypes,sys,os",
  "libc=ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)",
  "fn=libc.clonefile",
  "fn.argtypes=[ctypes.c_char_p,ctypes.c_char_p,ctypes.c_int]",
  "fn.restype=ctypes.c_int",
  "r=fn(sys.argv[1].encode(), sys.argv[2].encode(), 0)",
  "if r != 0:",
  "    e=ctypes.get_errno()",
  "    print(os.strerror(e), file=sys.stderr)",
  "    sys.exit(1)",
].join("\n");

/** APFS directory clone (one clonefile(2) syscall): ~1s for a 27k-file repo
 * tree vs ~5s+ for `git worktree add`, and much less metadata contention under
 * 18-lane load. Falls back to a normal worktree everywhere else. */
export function cloneTreeWithClonefile(src, dst, { platform = process.platform, spawnFn = spawnSync, timeoutMs = 180000 } = {}) {
  if (platform !== "darwin") return { ok: false, method: "clonefile", error: "clonefile is macOS-only" };
  if (!fs.existsSync(src)) return { ok: false, method: "clonefile", error: `source missing: ${src}` };
  if (fs.existsSync(dst)) return { ok: false, method: "clonefile", error: `destination exists: ${dst}` };
  const res = spawnFn("/usr/bin/python3", ["-c", CLONEFILE_PY, src, dst], { encoding: "utf8", timeout: timeoutMs });
  if (res?.error || res?.status !== 0) {
    return {
      ok: false,
      method: "clonefile",
      error: String(res?.stderr || res?.error?.message || res?.stdout || `exit ${res?.status}`).trim().slice(0, 300),
    };
  }
  return { ok: true, method: "clonefile" };
}

function ensureStagingWorktree({ repo, stagingDir, sha, log, gitFn = git }) {
  const inside = () => {
    if (!fs.existsSync(path.join(stagingDir, ".git"))) return false;
    try {
      return gitFn(stagingDir, ["rev-parse", "--is-inside-work-tree"], { allowFailure: true }) === "true";
    } catch {
      return false;
    }
  };
  const update = () => {
    gitFn(stagingDir, ["reset", "--hard", "--no-recurse-submodules", sha], { log });
    gitFn(stagingDir, ["clean", "-ffdqx"], { log });
  };
  if (inside()) {
    try {
      update();
      return;
    } catch (err) {
      log(`staging worktree update failed (${String(err.message).split("\n")[0]}); recreating`);
      gitFn(repo, ["worktree", "remove", "--force", stagingDir], { log, allowFailure: true });
      fs.rmSync(stagingDir, { recursive: true, force: true });
      gitFn(repo, ["worktree", "prune"], { log, allowFailure: true });
    }
  } else if (fs.existsSync(stagingDir)) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(stagingDir), { recursive: true });
  gitFn(repo, ["worktree", "add", "--detach", stagingDir, sha], { log });
  gitFn(stagingDir, ["clean", "-ffdqx"], { log, allowFailure: true });
}

export function materializeReleaseTree({
  runtimeDir,
  repo,
  sha,
  releaseDir,
  log = () => {},
  platform = process.platform,
  spawnFn = spawnSync,
  gitFn = git,
} = {}) {
  const started = Date.now();
  if (platform === "darwin") {
    const stagingDir = path.join(runtimeDir, "staging");
    try {
      const stagingStarted = Date.now();
      ensureStagingWorktree({ repo, stagingDir, sha, log, gitFn });
      const stagingMs = Date.now() - stagingStarted;
      const cloneStarted = Date.now();
      const res = cloneTreeWithClonefile(stagingDir, releaseDir, { platform, spawnFn });
      if (!res.ok) throw new Error(res.error || "clonefile failed");
      // Never leave staging's .git pointer in a release: running git in the
      // release would otherwise mutate the shared staging worktree.
      fs.rmSync(path.join(releaseDir, ".git"), { recursive: true, force: true });
      const cloneMs = Date.now() - cloneStarted;
      const ms = Date.now() - started;
      log(`materialized ${shortSha(sha)} via staging + APFS clonefile (staging=${stagingMs}ms clone=${cloneMs}ms total=${ms}ms)`);
      return { method: "clonefile", stagingDir, ms, stagingMs, cloneMs };
    } catch (err) {
      log(`clonefile materialization unavailable (${err.message}); falling back to git worktree add`);
      try {
        if (fs.existsSync(releaseDir)) fs.rmSync(releaseDir, { recursive: true, force: true });
      } catch {
        // best effort before fallback
      }
    }
  }
  const start = Date.now();
  gitFn(repo, ["worktree", "add", "--detach", releaseDir, sha], { log });
  const ms = Date.now() - start;
  log(`created release worktree ${shortSha(sha)} via git worktree add in ${ms}ms`);
  return { method: "worktree", ms };
}

function ensureSymlink(linkPath, target, label) {
  if (!target || !fs.existsSync(target)) {
    throw new Error(`${label} not found: ${target || "(not configured)"}`);
  }
  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink() || stat.isDirectory()) fs.rmSync(linkPath, { recursive: true, force: true });
  } catch {
    // nothing to replace
  }
  fs.symlinkSync(target, linkPath, "dir");
}

// facet/web/node_modules contains relative workspace links (e.g.
// @platform/core -> ../../../packages/core) that must resolve inside the
// *release* checkout, not inside a shared dependency directory. Materialize a
// tiny per-release node_modules directory whose entries link to shared deps,
// except @platform/core which points at this release's facet/packages/core.
export function materializeWebNodeModules(releaseDir, sharedWebNodeModules) {
  const target = path.join(releaseDir, "facet", "web", "node_modules");
  if (!sharedWebNodeModules || !fs.existsSync(sharedWebNodeModules)) {
    throw new Error(`shared web node_modules not found: ${sharedWebNodeModules || "(not configured)"}`);
  }
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // absent
  }
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(sharedWebNodeModules, { withFileTypes: true })) {
    const src = path.join(sharedWebNodeModules, entry.name);
    const dest = path.join(target, entry.name);
    if (entry.name === "@platform") {
      fs.mkdirSync(dest, { recursive: true });
      let scoped = [];
      try {
        scoped = fs.readdirSync(src, { withFileTypes: true });
      } catch {
        scoped = [];
      }
      for (const sub of scoped) {
        if (sub.name === "core") {
          fs.symlinkSync("../../../packages/core", path.join(dest, "core"), "dir");
        } else {
          fs.symlinkSync(path.join(src, sub.name), path.join(dest, sub.name), "dir");
        }
      }
      continue;
    }
    fs.symlinkSync(src, dest, entry.isDirectory() ? "dir" : "file");
  }
  return target;
}

export function materializeRootNodeModules(
  releaseDir,
  sharedNodeModules,
  { overrideNodeModules = null, required = ["pg", "@anthropic-ai/sandbox-runtime"] } = {},
) {
  const target = path.join(releaseDir, "node_modules");
  if (!sharedNodeModules || !fs.existsSync(sharedNodeModules)) {
    throw new Error(`shared root node_modules not found: ${sharedNodeModules || "(not configured)"}`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  const linkEntry = (src, dest, kind = "dir") => {
    fs.rmSync(dest, { recursive: true, force: true });
    fs.symlinkSync(src, dest, kind);
  };
  for (const entry of fs.readdirSync(sharedNodeModules, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    linkEntry(
      path.join(sharedNodeModules, entry.name),
      path.join(target, entry.name),
      entry.isDirectory() ? "dir" : "file",
    );
  }
  // Runtime-critical dependencies are kept in a runtime-owned directory so a
  // mutable checkout's `npm ci`/partial install cannot break an already
  // validated release (e.g. missing `pg` -> broker exits after activation).
  if (overrideNodeModules && fs.existsSync(overrideNodeModules)) {
    for (const entry of fs.readdirSync(overrideNodeModules, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue;
      linkEntry(
        path.join(overrideNodeModules, entry.name),
        path.join(target, entry.name),
        entry.isDirectory() ? "dir" : "file",
      );
    }
  }
  const missing = required.filter((name) => !fs.existsSync(path.join(target, name)));
  if (missing.length) {
    throw new Error(
      `missing required runtime root dependencies: ${missing.join(", ")} ` +
        `(shared=${sharedNodeModules}, overrides=${overrideNodeModules || "(none)"})`,
    );
  }
  return target;
}

export function isReadyRelease(releaseDir, sha) {
  const meta = readReleaseMeta(releaseDir);
  return (
    meta.sha === sha &&
    Boolean(meta.webAsset) &&
    fs.existsSync(path.join(releaseDir, "facet", "index.js")) &&
    fs.existsSync(path.join(releaseDir, "facet", "web", "dist", "index.html"))
  );
}

// Web build cache: most Tide main commits are docs/openspec/server-only and do
// not change the Vite source tree. Rebuilding dist for every commit takes
// 10-15 min under 18-lane load, so the runtime cannot keep up with main.
// Cache key covers facet/web + packages/core + locale checker + shared web
// dependency install identity; cache entries are copied (never symlinked) into
// the immutable release so pruning the cache can never break an active release.
function listPublicFiles(publicDir, base = publicDir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(publicDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(publicDir, entry.name);
    if (entry.isDirectory()) listPublicFiles(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

export function webBuildCacheKey({ repo, sha, config, gitFn = git, stat = fs.statSync } = {}) {
  const parts = [];
  // Frontend sources excluding public/: public files are copied verbatim by
  // Vite, so they are overlaid from the new release on every cache hit and de-
  // overlayed before storing the cache. That way a public/*.html tweak never
  // forces a 10+ minute rebuild.
  let webSources = "missing";
  try {
    // Real build inputs: facet/web (Vite config, tsconfig, package/lock, src),
    // the shared web/src tree pulled in through the @ alias, every workspace
    // package (core / chat-kit / facet-components / tokens ... are resolved to
    // source by vite.config), and the locale check script run before vite.
    // Public directories are excluded: they are overlaid on every cache hit.
    const listed = String(
      gitFn(
        repo,
        [
          "ls-tree",
          "-r",
          "--full-tree",
          sha,
          "--",
          "facet/web",
          "web/src",
          "packages",
          "scripts/check-locales.js",
        ],
        { allowFailure: true },
      ) || "",
    );
    const relevant = listed
      .split("\n")
      .filter((line) => line && !line.includes("\tfacet/web/public/") && !line.includes("\tweb/public/"))
      .sort()
      .join("\n");
    if (relevant) webSources = crypto.createHash("sha256").update(relevant).digest("hex").slice(0, 24);
  } catch {
    // keep missing marker
  }
  parts.push(`sources=${webSources}`);
  let depMtime = "none";
  try {
    depMtime = String(stat(path.join(config.sharedWebNodeModules || "", ".package-lock.json")).mtimeMs);
  } catch {
    // no lock metadata
  }
  parts.push(`depsDir=${config.sharedWebNodeModules || ""}`, `depsLockMtime=${depMtime}`, `node=${process.version}`);
  return crypto.createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 24);
}

export function pruneWebBuildCache(cacheRoot, keep = 3, keepKey = null) {
  let entries = [];
  try {
    entries = fs
      .readdirSync(cacheRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => {
        const dir = path.join(cacheRoot, e.name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(dir).mtimeMs;
        } catch {
          // ignore
        }
        return { name: e.name, dir, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
  const keepNames = new Set(entries.slice(0, keep).map((e) => e.name));
  if (keepKey) keepNames.add(keepKey);
  const removed = [];
  for (const entry of entries) {
    if (keepNames.has(entry.name)) continue;
    try {
      fs.rmSync(entry.dir, { recursive: true, force: true });
      removed.push(entry.name);
    } catch {
      // best effort
    }
  }
  return removed;
}

// ── GitHub-built web dist (user rule 2027-01-02) ─────────────────────────────
//
// The dev machine must not run the large vite production build (~36 min under
// 18 sprint lanes). The dist is built by .github/workflows/facet-web-dist.yml
// on the public snapshot repo and published as a content-addressed artifact
// `facet-web-dist-<id>` (id from scripts/facet-web-dist-id.mjs — identical for
// a gitee commit and its snapshot commit because it hashes git tree ids, not
// commit shas). The runtime looks the artifact up through the authenticated gh
// CLI and unpacks it into ~/.facet/runtime/web-dist-cache/<id>.
//
// A missing artifact is NOT a failure: sync records
// lastSkip.reason="waiting-github-web-dist" and keeps polling until the GitHub
// build lands (no failedSha backoff). config.localWebBuild === true restores
// the old local `npm run build` path as an emergency escape hatch; the default
// is GitHub-only.

export const DEFAULT_GITHUB_WEB_DIST_REPO = "FindDataTechnology/platform";

// Artifact naming: .github/workflows/facet-web-dist.yml runs on the public
// snapshot repo and uploads `facet-web-dist-<gitee-sha>`, where <gitee-sha> is
// parsed from the snapshot commit message ("snapshot: paas gitee/main <sha>")
// — the snapshot tree is NOT byte-identical to gitee (the snapshot scrubber
// rewrites strings and can be a commit ahead), so hashing the tree cannot match
// across the two repos. Naming by the gitee sha lets the runtime verify
// coverage on gitee's own history: artifact applies to <sha> iff artifact-sha
// is an ancestor and `git diff --quiet artifact-sha sha -- <web inputs>` is
// clean (webDistArtifactCovers).
//
// WEB_DIST_INPUT_PATHS must stay in sync with the paths: filter in
// .github/workflows/facet-web-dist.yml (a path here but not in the filter
// would change the inputs without ever triggering a rebuild).
export const WEB_DIST_ARTIFACT_PREFIX = "facet-web-dist-";
export const WEB_DIST_INPUT_PATHS = [
  "facet/web",
  "web/src",
  "packages/core",
  "packages/chat-kit",
  "packages/facet-components",
  "packages/facet-tokens",
  "packages/ds",
  "scripts/check-locales.js",
];

export function parseWebDistArtifactSha(name) {
  if (!name || !name.startsWith(WEB_DIST_ARTIFACT_PREFIX)) return null;
  const sha = name.slice(WEB_DIST_ARTIFACT_PREFIX.length).trim();
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha : null;
}

export function githubWebDistEnabled(config = {}) {
  return config.localWebBuild !== true;
}

export function githubWebDistRepo(config = {}) {
  return String(config.githubWebDistRepo || DEFAULT_GITHUB_WEB_DIST_REPO).trim();
}

export class WebDistPendingError extends Error {
  constructor({ id, sha, detail = "" }) {
    super(
      id
        ? `facet web dist artifact facet-web-dist-${id} unavailable for ${shortSha(sha)}${detail ? ` (${detail})` : ""}`
        : `no facet-web-dist artifact on GitHub covers ${shortSha(sha)} yet${detail ? ` (${detail})` : ""}`,
    );
    this.name = "WebDistPendingError";
    this.code = "WEB_DIST_PENDING";
    this.webDistId = id;
    this.sha = sha;
  }
}

function ghCli(args, { encoding = "utf8" } = {}) {
  const bin = process.env.FACET_RUNTIME_GH_BIN || "gh";
  return spawnSync(bin, args, {
    encoding,
    maxBuffer: 256 * 1024 * 1024,
    env: {
      ...process.env,
      PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
    },
  });
}

// Newest non-expired facet-web-dist-* artifacts of the public repo, newest first.
export function listGithubWebDistArtifacts({ repo = DEFAULT_GITHUB_WEB_DIST_REPO, ghFn = ghCli, pages = 2 } = {}) {
  const out = [];
  for (let page = 1; page <= pages; page += 1) {
    const res = ghFn(["api", `repos/${repo}/actions/artifacts?per_page=100&page=${page}`]);
    if (!res || res.error || res.status !== 0) break;
    let data;
    try {
      data = JSON.parse(String(res.stdout || "{}"));
    } catch {
      break;
    }
    const arts = data.artifacts || [];
    for (const a of arts) {
      if (!a || a.expired === true) continue;
      const sha = parseWebDistArtifactSha(a.name);
      if (sha) out.push({ id: a.id, name: a.name, sha, createdAt: a.created_at || null });
    }
    if (arts.length < 100) break;
  }
  return out.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

function gitExitOk(repo, args) {
  const res = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return !res.error && res.status === 0;
}

// Does the dist built for gitee commit <artifactSha> still describe <sha>'s
// web inputs? True when artifactSha is an ancestor of sha and nothing under
// WEB_DIST_INPUT_PATHS changed in between.
export function webDistArtifactCovers({ repo, artifactSha, sha, gitOk = gitExitOk } = {}) {
  if (!artifactSha) return false;
  if (!gitOk(repo, ["rev-parse", "--verify", `${artifactSha}^{commit}`])) return false;
  if (artifactSha !== sha && !gitOk(repo, ["merge-base", "--is-ancestor", artifactSha, sha])) return false;
  return gitOk(repo, ["diff", "--quiet", artifactSha, sha, "--", ...WEB_DIST_INPUT_PATHS]);
}

export function downloadGithubWebDistArtifact({
  artifactId,
  repo = DEFAULT_GITHUB_WEB_DIST_REPO,
  destDir,
  ghFn = ghCli,
  log = () => {},
} = {}) {
  const res = ghFn(["api", `repos/${repo}/actions/artifacts/${artifactId}/zip`], { encoding: "buffer" });
  const buf = res && Buffer.isBuffer(res.stdout) ? res.stdout : null;
  if (!res || res.error || res.status !== 0 || !buf || !buf.length) {
    const detail = res?.error?.message || String(res?.stderr || "").trim().slice(0, 200) || "empty response";
    throw new Error(`gh api artifact ${artifactId} zip failed: ${detail}`);
  }
  const zipFile = `${destDir}.zip-${process.pid}`;
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.writeFileSync(zipFile, buf);
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  const unzip = spawnSync("unzip", ["-q", "-o", zipFile, "-d", destDir], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  fs.rmSync(zipFile, { force: true });
  if (unzip.error) throw unzip.error;
  if (unzip.status !== 0) {
    throw new Error(`unzip artifact ${artifactId} failed (exit ${unzip.status}): ${(unzip.stderr || "").trim().slice(0, 200)}`);
  }
  if (!fs.existsSync(path.join(destDir, "index.html"))) {
    throw new Error(`artifact ${artifactId} has no index.html at its root`);
  }
  log(`downloaded GitHub-built web dist artifact ${artifactId} (${humanBytes(buf.length)}) → web-dist-cache/${path.basename(destDir)}`);
  return destDir;
}

// Decides where this sha's dist comes from:
//   { need:false, localCache:true }   legacy web-build-cache hit — use as-is
//   { need:false, localBuild:true }   config.localWebBuild escape hatch
//   { need:true, id, distCacheDir, cached, artifact, available }
// id is the gitee sha whose artifact covers this target (== web-dist-cache dir).
export function probeGithubWebDist({ runtimeDir, repo, sha, config = {}, ghFn = ghCli } = {}) {
  if (!githubWebDistEnabled(config)) return { need: false, localBuild: true };
  const cacheKey = webBuildCacheKey({ repo, sha, config });
  const cacheDir = path.join(runtimeDir, "web-build-cache", cacheKey);
  if (fs.existsSync(path.join(cacheDir, "index.html"))) return { need: false, localCache: true, cacheKey };

  // 1) local web-dist-cache first: no network needed, survives gh outages.
  const distCacheRoot = path.join(runtimeDir, "web-dist-cache");
  let cachedNames = [];
  try {
    cachedNames = fs
      .readdirSync(distCacheRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch {
    // no cache yet
  }
  for (const name of cachedNames) {
    if (!fs.existsSync(path.join(distCacheRoot, name, "index.html"))) continue;
    if (webDistArtifactCovers({ repo, artifactSha: name, sha })) {
      return { need: true, id: name, distCacheDir: path.join(distCacheRoot, name), cached: true, artifact: null, available: true };
    }
  }

  // 2) GitHub artifacts: newest covering artifact wins.
  const artifacts = listGithubWebDistArtifacts({ repo: githubWebDistRepo(config), ghFn });
  for (const a of artifacts) {
    if (webDistArtifactCovers({ repo, artifactSha: a.sha, sha })) {
      return { need: true, id: a.sha, distCacheDir: path.join(distCacheRoot, a.sha), cached: false, artifact: a, available: true };
    }
  }
  return { need: true, id: null, distCacheDir: null, cached: false, artifact: null, available: false };
}

export function buildRelease({ runtimeDir, repo, sha, config, log }) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const releaseDir = path.join(runtimeDir, "releases", sha);
  if (isReadyRelease(releaseDir, sha)) {
    const meta = readReleaseMeta(releaseDir);
    log(`release ${shortSha(sha)} already built`);
    return {
      releaseDir,
      meta,
      build: {
        sha,
        startedAt,
        finishedAt: startedAt,
        totalMs: 0,
        materialize: meta.materialize || "existing",
        materializeMs: 0,
        webMs: 0,
        cacheKey: null,
        cacheHit: true,
        reusedRelease: true,
        webAsset: meta.webAsset || null,
        builtAt: meta.builtAt || null,
      },
    };
  }
  // Where the web dist comes from is decided BEFORE materializing the release
  // tree: a GitHub-only runtime waiting on the facet-web-dist artifact must not
  // leave a half-built release dir or a build_start event behind on every poll.
  const webDist = probeGithubWebDist({ runtimeDir, repo, sha, config });
  if (webDist.need && !webDist.available) {
    throw new WebDistPendingError({ id: webDist.id, sha });
  }
  fs.mkdirSync(path.join(runtimeDir, "releases"), { recursive: true });
  if (fs.existsSync(releaseDir)) removeWorktree(repo, releaseDir, log);
  log.event?.("build_start", { sha: shortSha(sha) });

  let materialize = null;
  try {
    materialize = materializeReleaseTree({ runtimeDir, repo, sha, releaseDir, log });
    materializeRootNodeModules(releaseDir, config.sharedNodeModules, {
      overrideNodeModules: path.join(runtimeDir, "deps", "root", "node_modules"),
    });
    ensureSymlink(
      path.join(releaseDir, "web", "node_modules"),
      config.sharedHostWebNodeModules,
      "shared host web node_modules",
    );
    materializeWebNodeModules(releaseDir, config.sharedWebNodeModules);

    const cacheRoot = path.join(runtimeDir, "web-build-cache");
    const cacheKey = webBuildCacheKey({ repo, sha, config });
    const cacheDir = path.join(cacheRoot, cacheKey);
    const distDir = path.join(releaseDir, "facet", "web", "dist");
    const webStarted = Date.now();
    let builtWeb = false;
    let cacheHit = false;
    let webSource = "local-build";
    if (fs.existsSync(path.join(cacheDir, "index.html"))) {
      cacheHit = true;
      webSource = "local-cache";
      fs.rmSync(distDir, { recursive: true, force: true });
      fs.cpSync(cacheDir, distDir, { recursive: true });
      // Overlay the release's own public/ verbatim (cache stores dist without public/).
      const publicDir = path.join(releaseDir, "facet", "web", "public");
      for (const entry of fs.existsSync(publicDir) ? fs.readdirSync(publicDir) : []) {
        fs.cpSync(path.join(publicDir, entry), path.join(distDir, entry), { recursive: true, force: true });
      }
      log(`reusing cached web dist for ${shortSha(sha)} (${cacheKey.slice(0, 12)})`);
    } else if (webDist.need) {
      // GitHub-built dist (facet-web-dist-<id>), fetched once and cached in
      // web-dist-cache/<id>. No local build: user rule 2027-01-02.
      if (!fs.existsSync(path.join(webDist.distCacheDir, "index.html"))) {
        downloadGithubWebDistArtifact({
          artifactId: webDist.artifact.id,
          repo: githubWebDistRepo(config),
          destDir: webDist.distCacheDir,
          log,
        });
        pruneWebBuildCache(path.join(runtimeDir, "web-dist-cache"), 3, webDist.id);
      } else {
        log(`reusing GitHub-built web dist for ${shortSha(sha)} (${webDist.id})`);
      }
      cacheHit = true;
      webSource = "github-dist";
      fs.rmSync(distDir, { recursive: true, force: true });
      fs.cpSync(webDist.distCacheDir, distDir, { recursive: true });
    } else {
      const buildLog = path.join(runtimeDir, "logs", `build-${shortSha(sha)}.log`);
      fs.mkdirSync(path.dirname(buildLog), { recursive: true });
      log(`building web dist for ${shortSha(sha)} (cache miss ${cacheKey.slice(0, 12)})`);
      // surface migration 之后 facet/web 的 vite 直接编译 packages/core 与
      // packages/facet-components 的源码：core 要 packages/core/node_modules→web/node_modules
      // （postinstall 做的，但共享依赖是快照、没跑过 postinstall），facet-components 的
      // peer（react-markdown / remark-gfm / echarts / @xyflow/react / shiki）只在 web 与
      // facet/web 的 node_modules 里。不补这两步，rollup 会在解析阶段炸
      // （实测：Rollup failed to resolve import "remark-gfm" from packages/core/.../markdown-engine.tsx）。
      // 与 Dockerfile.facet 同口径；link-adapter-peers 对未装的可选 peer（codemirror）以 1 退出但链接已完成。
      const repairLog = [];
      for (const script of ["scripts/postinstall-web.js", "scripts/link-adapter-peers.mjs"]) {
        const repair = spawnSync(process.execPath, [path.join(releaseDir, script)], {
          cwd: releaseDir,
          env: {
            ...process.env,
            PLATFORM_SKIP_WEB_BUILD: "1",
            PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
          },
          encoding: "utf8",
          maxBuffer: 32 * 1024 * 1024,
        });
        repairLog.push(`$ node ${script} -> exit ${repair.status ?? "?"}\n${(repair.stdout || "").trim()}\n${(repair.stderr || "").trim()}`);
      }
      const build = spawnSync("npm", ["run", "build"], {
        cwd: path.join(releaseDir, "facet", "web"),
        env: {
          ...process.env,
          PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
        },
        encoding: "utf8",
        maxBuffer: 128 * 1024 * 1024,
      });
      fs.writeFileSync(
        buildLog,
        `${repairLog.join("\n")}\n\n$ npm run build\n\n--- stdout ---\n${build.stdout || ""}\n--- stderr ---\n${build.stderr || ""}\n`,
      );
      if (build.error) throw build.error;
      if (build.status !== 0) {
        throw new Error(`web build failed (exit ${build.status}); see ${buildLog}`);
      }
      builtWeb = true;
    }
    const webMs = Date.now() - webStarted;

    for (const rel of ["facet/index.js", "facet/cli/facet.js"]) {
      const check = spawnSync(process.execPath, ["--check", path.join(releaseDir, rel)], {
        encoding: "utf8",
      });
      if (check.status !== 0) {
        throw new Error(`${rel} syntax check failed: ${(check.stderr || "").trim().slice(0, 300)}`);
      }
    }

    if (builtWeb) {
      fs.mkdirSync(cacheRoot, { recursive: true });
      const tmp = path.join(cacheRoot, `.tmp-${cacheKey}-${process.pid}`);
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.cpSync(distDir, tmp, { recursive: true });
      for (const rel of listPublicFiles(path.join(releaseDir, "facet", "web", "public"))) {
        fs.rmSync(path.join(tmp, rel), { recursive: true, force: true });
      }
      fs.rmSync(cacheDir, { recursive: true, force: true });
      fs.renameSync(tmp, cacheDir);
      pruneWebBuildCache(cacheRoot, 3, cacheKey);
    }

    const webAsset = resolveWebAsset(releaseDir);
    if (!webAsset) throw new Error("web dist index.html has no index-*.js asset");
    const builtAt = new Date().toISOString();
    const buildDisk = diskStatus(runtimeDir);
    const loadAvg = os.loadavg().map((n) => Number(n.toFixed(2)));
    const meta = {
      sha,
      builtAt,
      webAsset,
      node: process.version,
      sourceRepo: repo,
      materialize: materialize.method,
      materializeMs: materialize.ms,
      stagingMs: materialize.stagingMs ?? null,
      cloneMs: materialize.cloneMs ?? null,
      webBuildMs: webMs,
      cacheKey,
      cacheHit,
      webSource,
      webDistId: webDist.need ? webDist.id : null,
      freeBytesAtBuild: buildDisk.freeBytes ?? null,
      loadAvgAtBuild: loadAvg,
      contract: {
        name: RUNTIME_CONTRACT.name,
        version: RUNTIME_CONTRACT.version,
        stateVersion: RUNTIME_CONTRACT.stateVersion,
        releaseMetaVersion: RUNTIME_CONTRACT.releaseMetaVersion,
        leaseVersion: RUNTIME_CONTRACT.leaseVersion,
      },
      sharedNodeModules: config.sharedNodeModules,
      sharedWebNodeModules: config.sharedWebNodeModules,
      sharedHostWebNodeModules: config.sharedHostWebNodeModules,
    };
    atomicWriteJson(path.join(releaseDir, RELEASE_META_FILE), meta);
    const build = {
      sha,
      startedAt,
      finishedAt: builtAt,
      totalMs: Date.now() - started,
      materialize: materialize.method,
      materializeMs: materialize.ms,
      stagingMs: materialize.stagingMs ?? null,
      cloneMs: materialize.cloneMs ?? null,
      webMs,
      cacheKey,
      cacheHit,
      webSource,
      webDistId: webDist.need ? webDist.id : null,
      webBuilt: builtWeb,
      webAsset,
      builtAt,
      freeBytesAtBuild: buildDisk.freeBytes ?? null,
      loadAvgAtBuild: loadAvg,
    };
    log.event?.("build_done", build);
    log(`release ${shortSha(sha)} built in ${build.totalMs}ms (materialize=${build.materialize} ${build.materializeMs}ms, web=${webMs}ms ${cacheHit ? `cache-hit(${webSource})` : "cache-miss(local-build)"}, webAsset=${webAsset}, free=${buildDisk.freeBytes != null ? humanBytes(buildDisk.freeBytes) : "unknown"}, load=${loadAvg.join("/")})`);
    return { releaseDir, meta, build };
  } catch (err) {
    log.event?.("build_failed", { sha: shortSha(sha), error: err.message, materialize: materialize?.method || null });
    removeWorktree(repo, releaseDir, log);
    throw err;
  }
}

export function restartServices(config, log) {
  const failures = [];
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  for (const label of config.restartLabels || []) {
    const attempts = uid === null ? [label] : [`gui/${uid}/${label}`, label];
    let restarted = false;
    let detail = "";
    for (const target of attempts) {
      // A service that was kicked seconds earlier can transiently drop out of
      // the domain while launchd re-materializes it; the first attempt then
      // answers "Could not find service … in domain for user gui: 501" and the
      // whole release gets rolled back over a healthy service (seen
      // 2026-12-30: broker failed, the other four labels restarted fine, a
      // manual kickstart of the same label succeeded immediately). Retry
      // briefly, and fall back to the bare label for non-GUI audit sessions.
      for (let attempt = 1; attempt <= 3 && !restarted; attempt += 1) {
        const result = spawnSync("launchctl", ["kickstart", "-k", target], { encoding: "utf8" });
        if (!result.error && result.status === 0) {
          restarted = true;
          break;
        }
        detail = (result.stderr || result.stdout || result.error?.message || "").trim() || `exit ${result.status}`;
        if (attempt < 3) spawnSync("/bin/sleep", ["1"]);
      }
      if (restarted) break;
    }
    if (!restarted) {
      failures.push(`${label}: ${detail}`);
      log(`restart failed: ${label} (${detail})`);
    } else {
      log(`restarted ${label}`);
    }
  }
  return failures;
}

export async function probeHealthCheck(check, expectedSha, log = () => {}) {
  let res;
  try {
    res = await fetch(check.url, { signal: AbortSignal.timeout(3000) });
  } catch (err) {
    return { ok: false, reason: `unreachable: ${err.message}` };
  }
  if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
  if (!check.expectBuildSha) return { ok: true };
  let body;
  try {
    body = await res.json();
  } catch {
    return { ok: false, reason: "response is not JSON" };
  }
  if (!body || body.ok !== true) return { ok: false, reason: "ok !== true" };
  if (expectedSha && body.buildSha !== expectedSha) {
    log(`health ${check.name}: buildSha=${body.buildSha || "(missing)"} expected=${shortSha(expectedSha)}`);
    return { ok: false, reason: `buildSha=${body.buildSha || "(missing)"}` };
  }
  return { ok: true, body };
}

export async function waitForHealth(config, expectedSha, log, timeoutSec = config.healthTimeoutSec) {
  const checks = config.healthChecks || [];
  if (!checks.length) return { ok: true };
  const deadline = Date.now() + Math.max(1, timeoutSec) * 1000;
  let lastFailure = "not checked";
  while (Date.now() <= deadline) {
    let allOk = true;
    for (const check of checks) {
      const result = await probeHealthCheck(check, expectedSha, log);
      if (!result.ok) {
        allOk = false;
        lastFailure = `${check.name}: ${result.reason}`;
        break;
      }
    }
    if (allOk) return { ok: true };
    await new Promise((resolve) => setTimeout(resolve, config.healthPollMs || 1000));
  }
  return { ok: false, reason: lastFailure };
}

function atomicCopyFile(src, target, mode = 0o755) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.next-${process.pid}-${Date.now()}`;
  fs.copyFileSync(src, tmp);
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, target);
}

function validateNodeScript(file, { help = false } = {}) {
  const args = help ? [file, "--help"] : ["--check", file];
  const res = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 5000 });
  if (res.error) return { ok: false, reason: res.error.message };
  if (res.status !== 0) return { ok: false, reason: (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 300) };
  return { ok: true };
}

/** Refresh the launchd-facing wrapper scripts from a release.
 *
 * - facet-service.mjs is syntax-checked before atomic replacement (a bad
 *   wrapper would take every service down; activation health still guards it).
 * - facet-runtime.mjs (the manager) is NEVER executed straight from a release:
 *   it is staged as bin/manager.mjs only after `--help` smoke validation, the
 *   previous manager is kept as bin/manager.previous.mjs, and the stable
 *   bin/facet-runtime.mjs bootstrap falls back to it if a future manager dies.
 */
export function syncWrapperScripts({ runtimeDir, releaseDir, log = () => {} } = {}) {
  const binDir = path.join(runtimeDir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const copied = [];
  const releaseMeta = readReleaseMeta(releaseDir);
  const releaseSha = releaseMeta.sha || path.basename(releaseDir);

  // 1) service launcher wrapper
  const serviceSrc = path.join(releaseDir, "scripts", "facet-service.mjs");
  if (fs.existsSync(serviceSrc)) {
    const serviceTarget = path.join(binDir, "facet-service.mjs");
    try {
      const same = fs.existsSync(serviceTarget) && fs.readFileSync(serviceSrc).equals(fs.readFileSync(serviceTarget));
      if (!same) {
        const candidate = path.join(binDir, `.facet-service.candidate-${process.pid}.mjs`);
        fs.copyFileSync(serviceSrc, candidate);
        fs.chmodSync(candidate, 0o755);
        const check = validateNodeScript(candidate);
        if (!check.ok) {
          fs.rmSync(candidate, { force: true });
          log(`warning: rejected facet-service.mjs from ${shortSha(releaseSha)}: ${check.reason}`);
          log.event?.("wrapper_rejected", { script: "facet-service.mjs", sha: shortSha(releaseSha), reason: check.reason });
        } else {
          if (fs.existsSync(serviceTarget)) {
            atomicCopyFile(serviceTarget, path.join(binDir, "facet-service.previous.mjs"));
          }
          fs.renameSync(candidate, serviceTarget);
          copied.push("facet-service.mjs");
          log(`updated wrapper script facet-service.mjs from release ${shortSha(releaseSha)}`);
          log.event?.("wrapper_updated", { script: "facet-service.mjs", sha: shortSha(releaseSha) });
        }
      }
    } catch (err) {
      log(`warning: failed to update wrapper script facet-service.mjs: ${err.message}`);
    }
  }

  // 2) stable bootstrap -> bin/facet-runtime.mjs
  const bootstrapSrc = path.join(releaseDir, "scripts", "facet-runtime-bootstrap.mjs");
  const bootstrapTarget = path.join(binDir, "facet-runtime.mjs");
  if (fs.existsSync(bootstrapSrc)) {
    try {
      const same = fs.existsSync(bootstrapTarget) && fs.readFileSync(bootstrapSrc).equals(fs.readFileSync(bootstrapTarget));
      if (!same) {
        const candidate = path.join(binDir, `.bootstrap.candidate-${process.pid}.mjs`);
        fs.copyFileSync(bootstrapSrc, candidate);
        fs.chmodSync(candidate, 0o755);
        const check = validateNodeScript(candidate);
        if (!check.ok) {
          fs.rmSync(candidate, { force: true });
          log(`warning: rejected runtime bootstrap from ${shortSha(releaseSha)}: ${check.reason}`);
          log.event?.("wrapper_rejected", { script: "facet-runtime-bootstrap.mjs", sha: shortSha(releaseSha), reason: check.reason });
        } else {
          if (fs.existsSync(bootstrapTarget)) {
            atomicCopyFile(bootstrapTarget, path.join(binDir, "facet-runtime-bootstrap.previous.mjs"));
          }
          fs.renameSync(candidate, bootstrapTarget);
          copied.push("facet-runtime-bootstrap.mjs");
          log(`updated stable runtime bootstrap from release ${shortSha(releaseSha)}`);
        }
      }
    } catch (err) {
      log(`warning: failed to update runtime bootstrap: ${err.message}`);
    }
  }

  // 3) manager candidate -> bin/manager.mjs (validated, previous kept)
  const managerSrc = path.join(releaseDir, "scripts", "facet-runtime.mjs");
  const managerTarget = path.join(binDir, "manager.mjs");
  const managerPrevious = path.join(binDir, "manager.previous.mjs");
  const managerStateFile = path.join(binDir, ".manager-state.json");
  if (fs.existsSync(managerSrc) && fs.existsSync(bootstrapSrc)) {
    try {
      const same = fs.existsSync(managerTarget) && fs.readFileSync(managerSrc).equals(fs.readFileSync(managerTarget));
      if (!same) {
        const candidate = path.join(binDir, `.manager.candidate-${process.pid}.mjs`);
        fs.copyFileSync(managerSrc, candidate);
        fs.chmodSync(candidate, 0o755);
        const check = validateNodeScript(candidate, { help: true });
        if (!check.ok) {
          fs.rmSync(candidate, { force: true });
          log(`warning: rejected runtime manager from ${shortSha(releaseSha)}: ${check.reason}`);
          log.event?.("manager_rejected", { sha: shortSha(releaseSha), reason: check.reason });
        } else {
          const prior = readJson(managerStateFile) || {};
          if (fs.existsSync(managerTarget)) {
            atomicCopyFile(managerTarget, managerPrevious);
          }
          fs.renameSync(candidate, managerTarget);
          atomicWriteJson(managerStateFile, {
            current: { path: managerTarget, sha: releaseSha, updatedAt: new Date().toISOString() },
            previous: fs.existsSync(managerPrevious)
              ? { path: managerPrevious, sha: prior.current?.sha || null }
              : null,
            bootstrap: bootstrapTarget,
          });
          copied.push("facet-runtime.mjs");
          log(`updated runtime manager candidate from release ${shortSha(releaseSha)} (previous kept at ${path.basename(managerPrevious)})`);
          log.event?.("manager_updated", { sha: shortSha(releaseSha), previousSha: prior.current?.sha || null });
        }
      }
    } catch (err) {
      log(`warning: failed to update runtime manager: ${err.message}`);
    }
  } else if (fs.existsSync(managerSrc) && !fs.existsSync(bootstrapSrc)) {
    log("warning: release has no facet-runtime-bootstrap.mjs; leaving runtime manager unchanged");
  }
  return copied;
}

/**
 * sprint 现在正跑着吗？——release 自动切换前的静默检查。
 *
 * 切换 release 会重启 launchd 服务，连带动把 runner 正在带的 ACP 会话掐断：
 * 现象是「18 个会话突然清零、包回到 running/queued、runner 变孤儿」。所以自动
 * 同步在 sprint 忙的时候只登记 pending，不构建也不激活，等这一批跑完再切。
 * 判定用派发心跳（phase/slotBudget.running/runners）并核对 runner pid 是否真活着，
 * 避免陈旧心跳把同步永久挡在门外。**sprint 活跃期间永远不自动强切**（以前
 * sprintQuiesceMaxSec 到点 `activating ... anyway` 会在跑满 30 分钟时直接掐断
 * 18 个会话）；要立即切版只能显式传 --force。
 */
export function sprintBusy({ env = process.env, now = Date.now(), staleAfterMs = 180000, isAlive = defaultPidAlive } = {}) {
  const dir = env.TIDE_DISPATCH_DIR || env.FACET_DISPATCH_DIR || path.join(os.homedir(), ".facet", "dispatch");
  let hb = null;
  try {
    hb = JSON.parse(fs.readFileSync(path.join(dir, "sprint.heartbeat"), "utf8"));
  } catch {
    return { busy: false, running: 0, liveRunners: 0, phase: null, reason: "no-heartbeat" };
  }
  const at = Number(hb?.at) || 0;
  if (!at || now - at > staleAfterMs) return { busy: false, running: 0, liveRunners: 0, phase: hb?.phase ?? null, reason: "stale-heartbeat" };
  const running = Number(hb?.slotBudget?.running) || 0;
  const phase = hb?.phase ?? null;
  const runners = Array.isArray(hb?.runners) ? hb.runners : [];
  const liveRunners = runners.filter((r) => isAlive(Number(r?.pid))).length;
  // phase=running 且 runner 活着的整段时间都算忙：即使 18 个槽位此刻恰好空着
  // （正在判审/收尾下一个包），loop 进程仍然活着，换 release 依然会把它和它
  // 的会话一起掐断。
  const activeLoop = phase === "running" && liveRunners > 0;
  return { busy: liveRunners > 0 && (running > 0 || activeLoop), running, liveRunners, phase, reason: null };
}

// Auto-activation is deferred for as long as a sprint is busy — no time-based
// escape hatch. Only an explicit --force may switch releases mid-sprint.
export function shouldDeferRuntimeActivation({ sprintState = null, flags = {} } = {}) {
  return Boolean(sprintState?.busy && !flags?.force);
}

function defaultPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export async function activateRelease({
  runtimeDir,
  config,
  releaseDir,
  sha,
  log,
  noRestart = false,
  state = readState(runtimeDir),
  buildInfo = null,
}) {
  const previous = readActiveRelease(runtimeDir);
  const currentPath = path.join(runtimeDir, "current");
  const meta = readReleaseMeta(releaseDir);
  const priorPreviousSha = state.previousSha || null;
  const priorPreviousPath = state.previousPath || null;
  const reusingCurrent = Boolean(previous?.sha && previous.sha === sha);
  log.event?.("activate_start", { sha: shortSha(sha), previous: previous ? shortSha(previous.sha) : null });
  log(`activating release ${shortSha(sha)} (previous ${previous ? shortSha(previous.sha) : "none"})`);
  atomicSymlink(releaseDir, currentPath);
  syncWrapperScripts({ runtimeDir, releaseDir, log });

  const nextState = {
    ...state,
    runtimeSchemaVersion: RUNTIME_CONTRACT.stateVersion,
    activeSha: sha,
    activePath: releaseDir,
    // Re-activating the same release (e.g. repair/restart) must not erase the
    // real previous release used for rollback and release retention.
    previousSha: reusingCurrent ? priorPreviousSha : previous?.sha || priorPreviousSha,
    previousPath: reusingCurrent ? priorPreviousPath : previous?.path || priorPreviousPath,
    activatedAt: new Date().toISOString(),
    pendingSha: null,
    pendingSince: null,
    pendingFirstAt: null,
    failedSha: null,
    failedAt: null,
    lastError: null,
    lastSkip: null,
  };
  writeState(runtimeDir, nextState);

  if (noRestart) {
    log("activation complete (--no-restart: skipped launchd restart and health verification)");
    log.event?.("activate_done", { sha: shortSha(sha), verified: false, noRestart: true });
    return { ok: true, state: nextState };
  }

  const restartFailures = restartServices(config, log);
  let failure = restartFailures.length ? `restart failed: ${restartFailures.join("; ")}` : null;
  if (!failure) {
    const health = await waitForHealth(config, sha, log);
    if (!health.ok) failure = `health check failed: ${health.reason}`;
  }
  if (!failure) {
    nextState.lastSuccessAt = new Date().toISOString();
    nextState.lastVerifiedAt = nextState.lastSuccessAt;
    nextState.lastError = null;
    nextState.lastBuild = buildInfo || { sha, builtAt: meta.builtAt || null, webAsset: meta.webAsset || null };
    nextState.cache = buildInfo
      ? { cacheKey: buildInfo.cacheKey || null, cacheHit: Boolean(buildInfo.cacheHit), webMs: buildInfo.webMs ?? null, materialize: buildInfo.materialize || null, materializeMs: buildInfo.materializeMs ?? null, updatedAt: nextState.lastSuccessAt }
      : state.cache || null;
    writeState(runtimeDir, nextState);
    log.event?.("activate_done", { sha: shortSha(sha), verified: true });
    log(`activated ${shortSha(sha)} and health verified`);
    return { ok: true, state: nextState };
  }

  log.event?.("health_failed", { sha: shortSha(sha), reason: failure });
  log(`activation of ${shortSha(sha)} failed: ${failure}`);
  const failedAt = new Date().toISOString();
  nextState.lastError = failure;
  nextState.lastErrorAt = failedAt;
  const rollback = {
    at: failedAt,
    fromSha: sha,
    fromShort: shortSha(sha),
    toSha: previous?.sha || null,
    toShort: previous?.sha ? shortSha(previous.sha) : null,
    reason: failure,
  };
  const limit = Math.max(1, Number(config.rollbackHistoryLimit ?? 10));
  nextState.rollbackHistory = [...(Array.isArray(state.rollbackHistory) ? state.rollbackHistory : []), rollback].slice(-limit);
  if (previous?.path && fs.existsSync(previous.path)) {
    atomicSymlink(previous.path, currentPath);
    syncWrapperScripts({ runtimeDir, releaseDir: previous.path, log });
    nextState.activeSha = previous.sha;
    nextState.activePath = previous.path;
    nextState.previousSha = priorPreviousSha;
    nextState.previousPath = priorPreviousPath;
    nextState.rolledBackAt = failedAt;
    writeState(runtimeDir, nextState);
    log(`rolled back current -> ${shortSha(previous.sha)}`);
    log.event?.("rollback", rollback);
    if (!noRestart) {
      const rollbackRestart = restartServices(config, log);
      if (rollbackRestart.length) {
        log(`rollback restart failures: ${rollbackRestart.join("; ")}`);
        log.event?.("rollback_restart_failed", { failures: rollbackRestart });
      }
    }
  } else {
    try {
      fs.unlinkSync(currentPath);
    } catch {
      // already absent
    }
    nextState.activeSha = null;
    nextState.activePath = null;
    nextState.rolledBackAt = failedAt;
    writeState(runtimeDir, nextState);
    log("no previous release available to roll back to; removed current link");
    log.event?.("rollback_no_previous", rollback);
  }
  throw new Error(failure);
}

/** Return pids whose argv still references this release dir (e.g. a detached
 * sprint runner or launcher re-execing). We cannot delete a release that a
 * long-lived process was started from: Node may lazily import chunks later. */
export function releaseProcessesUsing(releaseDir, { pgrep = spawnSync } = {}) {
  const res = pgrep("pgrep", ["-f", releaseDir], { encoding: "utf8", timeout: 5000 });
  if (res?.status !== 0) return [];
  return String(res.stdout || "").trim().split(/\s+/).filter(Boolean);
}

export function pruneReleases({
  runtimeDir,
  config,
  log,
  state = readState(runtimeDir),
  releaseInUse = null,
  leases = null,
  now = Date.now(),
  quietPinned = false,
  home = os.homedir(),
}) {
  const releases = listReleases(runtimeDir);
  const activeSha = state.activeSha || readActiveRelease(runtimeDir)?.sha || null;
  const previousSha = state.previousSha || null;
  const removable = selectReleasesToPrune(releases, {
    activeSha,
    previousSha,
    keepReleases: config.keepReleases,
  });
  const live = leases || liveLeases(runtimeDir, { now });
  const removed = [];
  for (const release of removable) {
    const pids = releaseInUse ? releaseInUse(release.dir) : releaseProcessesUsing(release.dir);
    const usingLeases = live.filter((lease) => lease.releaseDir && path.resolve(lease.releaseDir) === path.resolve(release.dir));
    if (pids.length || usingLeases.length) {
      const leaseIds = usingLeases.map((lease) => lease.id || path.basename(lease.file || ""));
      if (!quietPinned) {
        log(
          `keeping old release ${shortSha(release.sha)}: still in use` +
            `${pids.length ? ` by pid(s) ${pids.join(",")}` : ""}` +
            `${leaseIds.length ? ` by lease(s) ${leaseIds.join(",")}` : ""}`,
        );
        log.event?.("prune_kept", { sha: shortSha(release.sha), pids, leaseIds });
      }
      continue;
    }
    log(`pruning old release ${shortSha(release.sha)}`);
    removeWorktree(config.repo, release.dir, log);
    removed.push(release.sha);
    log.event?.("prune_removed", { sha: shortSha(release.sha) });
  }
  if (removed.length) repairCoreEnvReleasePointers({ runtimeDir, home, log });
  return removed;
}

/**
 * `facet core install` snapshots the CLI env into ~/.facet/core-env.json,
 * including FACET_PACKS_DIR / FACET_PROFILES_DIR. When that install ran inside a
 * runtime release those values name the release directory itself — so the next
 * prune deletes them and every `facet` command on the box inherits a packs dir
 * that no longer exists (found 2026-12-30: core-env pinned releases/aa9c3fcd…,
 * GC had kept only two newer releases). After a prune, retarget any such value
 * that points into runtimeDir/releases/<gone sha>/ onto runtimeDir/current/.
 */
export function repairCoreEnvReleasePointers({ runtimeDir, home = os.homedir(), log = () => {} } = {}) {
  const file = path.join(home, ".facet", "core-env.json");
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  const env = doc?.env;
  if (!env || typeof env !== "object" || Array.isArray(env)) return false;
  const releasesRoot = `${path.join(runtimeDir, "releases")}${path.sep}`;
  const currentRoot = path.join(runtimeDir, "current");
  let changed = 0;
  for (const key of ["FACET_PACKS_DIR", "FACET_PROFILES_DIR"]) {
    const value = env[key];
    if (typeof value !== "string" || !value.startsWith(releasesRoot) || fs.existsSync(value)) continue;
    const rest = value.slice(releasesRoot.length).split(path.sep);
    rest.shift(); // the pruned sha
    const target = path.join(currentRoot, ...rest);
    if (!fs.existsSync(target)) continue;
    env[key] = target;
    changed += 1;
    log(`core-env ${key} repointed to current release`);
  }
  if (!changed) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  return true;
}

export function runtimeStatus({
  runtimeDir,
  config = null,
  now = Date.now(),
  statfs = fs.statfsSync,
  pidAlive = isPidAlive,
  pgrep = spawnSync,
  gitFn = git,
} = {}) {
  const cfg = config || loadConfig({ runtimeDir });
  const state = readState(runtimeDir);
  const active = readActiveRelease(runtimeDir);
  const releases = listReleases(runtimeDir);
  const allLeases = readLeaseFiles(runtimeDir);
  const leases = allLeases.filter((lease) => {
    const expires = Date.parse(lease.expiresAt || 0);
    if (!Number.isFinite(expires) || expires <= now) return false;
    return pidAlive(lease.pid) || (lease.childPid && pidAlive(lease.childPid));
  });
  const disk = evaluateDiskGuard({ runtimeDir, config: cfg, statfs, now });
  const ref = runtimeTrackingRef(cfg.branch);
  const origin = {
    ref,
    targetSha: null,
    behind: null,
    behindKnown: false,
    lastCheckAt: state.lastCheckAt || null,
    upToDate: null,
  };
  try {
    if (cfg.repo && fs.existsSync(cfg.repo)) {
      const target = gitFn(cfg.repo, ["rev-parse", "--verify", `${ref}^{commit}`], { allowFailure: true });
      if (target) {
        origin.targetSha = target;
        if (active?.sha) {
          const count = gitFn(cfg.repo, ["rev-list", "--count", `${active.sha}..${target}`], { allowFailure: true });
          const n = Number(count);
          if (Number.isFinite(n)) {
            origin.behind = n;
            origin.behindKnown = true;
            origin.upToDate = n === 0;
          }
        }
      }
    }
  } catch (err) {
    origin.error = err.message;
  }
  const compat = checkRuntimeCompatibility({ state, releases: releases.map((r) => ({ ...r, meta: r.meta || {} })) });
  const activeSha = active?.sha || state.activeSha || null;
  const previousSha = state.previousSha || null;
  const annotated = releases
    .sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
    .map((release) => {
      let pids = [];
      try {
        pids = releaseProcessesUsing(release.dir, { pgrep });
      } catch {
        pids = [];
      }
      const usingLeases = leases.filter((lease) => lease.releaseDir && path.resolve(lease.releaseDir) === path.resolve(release.dir));
      return {
        sha: release.sha,
        short: shortSha(release.sha),
        dir: release.dir,
        builtAt: release.meta?.builtAt || null,
        webAsset: release.meta?.webAsset || null,
        mtimeMs: release.mtimeMs || null,
        active: release.sha === activeSha,
        previous: release.sha === previousSha,
        contract: releaseContract(release.meta || {}),
        materialize: release.meta?.materialize || null,
        inUse: {
          pids,
          leaseIds: usingLeases.map((lease) => lease.id || path.basename(lease.file || "")),
          inUse: pids.length > 0 || usingLeases.length > 0,
        },
      };
    });
  const managerStateFile = path.join(runtimeDir, "bin", ".manager-state.json");
  const manager = {
    ...(readJson(managerStateFile) || {}),
    bootstrapPath: path.join(runtimeDir, "bin", "facet-runtime.mjs"),
    managerPath: path.join(runtimeDir, "bin", "manager.mjs"),
    previousManagerPath: path.join(runtimeDir, "bin", "manager.previous.mjs"),
    bootstrapExists: fs.existsSync(path.join(runtimeDir, "bin", "facet-runtime.mjs")),
    managerExists: fs.existsSync(path.join(runtimeDir, "bin", "manager.mjs")),
  };
  const cleanLeases = leases.map(({ file, ...lease }) => lease);
  return {
    ok: true,
    runtimeDir,
    generatedAt: new Date(now).toISOString(),
    contract: RUNTIME_CONTRACT,
    config: {
      repo: cfg.repo,
      remote: cfg.remote,
      branch: cfg.branch,
      keepReleases: cfg.keepReleases,
      debounceSec: cfg.debounceSec,
      maxDebounceSec: cfg.maxDebounceSec,
      retryDelaySec: cfg.retryDelaySec,
      healthTimeoutSec: cfg.healthTimeoutSec,
      healthPollMs: cfg.healthPollMs,
      minFreeBytes: cfg.minFreeBytes,
      leaseTtlMs: cfg.leaseTtlMs,
      leaseHeartbeatMs: cfg.leaseHeartbeatMs,
      restartLabels: cfg.restartLabels,
      healthChecks: (cfg.healthChecks || []).map((check) => check.url),
    },
    active: active
      ? {
          sha: active.sha,
          short: shortSha(active.sha),
          path: active.path,
          builtAt: active.meta?.builtAt || null,
          webAsset: active.meta?.webAsset || null,
          materialize: active.meta?.materialize || null,
          contract: releaseContract(active.meta || {}),
        }
      : null,
    previous: state.previousSha
      ? { sha: state.previousSha, short: shortSha(state.previousSha), path: state.previousPath || null }
      : null,
    pending: state.pendingSha
      ? {
          sha: state.pendingSha,
          short: shortSha(state.pendingSha),
          since: state.pendingSince || null,
          firstAt: state.pendingFirstAt || state.pendingSince || null,
        }
      : null,
    origin,
    disk,
    schema: compat,
    leases: cleanLeases,
    staleLeases: allLeases.length - leases.length,
    releases: annotated,
    lastSuccessAt: state.lastSuccessAt || null,
    lastVerifiedAt: state.lastVerifiedAt || null,
    lastCheckAt: state.lastCheckAt || null,
    lastBuild: state.lastBuild || null,
    lastBuildAttempt: state.lastBuildAttempt || null,
    lastError: state.lastError || null,
    lastErrorAt: state.lastErrorAt || null,
    failedSha: state.failedSha || null,
    rolledBackAt: state.rolledBackAt || null,
    rollbackHistory: Array.isArray(state.rollbackHistory) ? state.rollbackHistory : [],
    cache: state.cache || null,
    lastSkip: state.lastSkip || null,
    manager,
    events: readRecentEvents(runtimeDir, 40),
  };
}

export function cmdStatus({ runtimeDir, config, flags }) {
  const out = runtimeStatus({ runtimeDir, config });
  if (flags.json) {
    console.log(JSON.stringify(out, null, 2));
    return 0;
  }
  console.log(`runtime: ${runtimeDir}`);
  console.log(`active:  ${out.active ? `${out.active.short} (${out.active.webAsset || "no web asset"})` : "(none)"}`);
  console.log(`previous:${out.previous ? ` ${out.previous.short}` : " (none)"}`);
  console.log(`pending: ${out.pending ? `${out.pending.short} since ${out.pending.since}` : "(none)"}`);
  if (out.origin.behindKnown) console.log(`origin/${config.branch}: ${out.origin.behind} commit(s) behind ${shortSha(out.origin.targetSha)}`);
  console.log(
    `disk:    ${out.disk.supported ? `${humanBytes(out.disk.freeBytes)} free / ${humanBytes(out.disk.totalBytes)} total` : "unknown"}` +
      ` (watermark ${out.disk.minFreeGb} GiB)${out.disk.ok ? "" : ` — ${out.disk.reason}`}`,
  );
  console.log(`schema:  ${out.schema.ok ? "ok" : `unhealthy: ${out.schema.issues.join("; ")}`}`);
  console.log(`leases:  ${out.leases.length} live${out.staleLeases ? `, ${out.staleLeases} stale` : ""}`);
  if (out.lastBuild) {
    console.log(
      `lastBuild: ${shortSha(out.lastBuild.sha)} in ${out.lastBuild.totalMs ?? "?"}ms` +
        `${out.lastBuild.materialize ? ` (materialize=${out.lastBuild.materialize} ${out.lastBuild.materializeMs ?? "?"}ms, web=${out.lastBuild.webMs ?? "?"}ms, ${out.lastBuild.cacheHit ? "cache-hit" : "cache-miss"})` : ""}`,
    );
  }
  console.log(`lastSuccessAt: ${out.lastSuccessAt || "(never)"}`);
  if (out.lastError) console.log(`lastError: ${out.lastError} @ ${out.lastErrorAt || "?"}`);
  console.log(`releases: ${out.releases.map((r) => r.short).join(", ") || "(none)"}`);
  const healthUrl = (out.config.healthChecks || [])[0];
  if (healthUrl) {
    try {
      console.log(`dashboard: ${new URL("/runtime", healthUrl).toString()}`);
    } catch {
      // non-URL health check; omit dashboard hint
    }
  }
  return 0;
}

export async function cmdSync({ runtimeDir, config, flags, log }) {
  const lock = acquireLock(runtimeDir);
  if (!lock) {
    log("sync skipped: another sync holds the lock");
    return { code: 0, action: "locked" };
  }
  try {
    if (!config.repo) throw new Error("runtime config missing repo (run init or set --repo)");
    const state = readState(runtimeDir);
    const preCompat = checkRuntimeCompatibility({ state, releases: [] });
    if (!preCompat.ok) {
      log(`sync refused: runtime schema incompatible (${preCompat.issues.join("; ")})`);
      log.event?.("schema_incompatible", { issues: preCompat.issues });
      return { code: 1, action: "incompatible", error: preCompat.issues.join("; ") };
    }
    const now = Date.now();
    state.lastCheckAt = new Date(now).toISOString();

    // Self-protection: never start a build on a nearly-full runtime volume.
    let disk = evaluateDiskGuard({ runtimeDir, config, now: new Date(now) });
    if (!disk.ok) {
      let pruned = [];
      try {
        pruned = pruneReleases({ runtimeDir, config, log, state, now });
      } catch (err) {
        log(`disk guard prune failed: ${err.message}`);
      }
      const recheck = evaluateDiskGuard({ runtimeDir, config, now: new Date(now) });
      if (!recheck.ok) {
        state.lastSkip = {
          reason: "disk_low",
          at: new Date(now).toISOString(),
          freeBytes: recheck.freeBytes,
          minFreeBytes: recheck.minFreeBytes,
          pruned,
        };
        writeState(runtimeDir, state);
        log(`disk guard: ${recheck.reason}; skipping build`);
        log.event?.("sync_skipped", { reason: "disk_low", freeBytes: recheck.freeBytes, minFreeBytes: recheck.minFreeBytes, pruned });
        return { code: 0, action: "disk-low", disk: recheck };
      }
      disk = recheck;
      log(`disk guard passed after pruning ${pruned.length} old release(s): ${humanBytes(disk.freeBytes)} free`);
    }

    const { sha } = fetchLatest({ repo: config.repo, remote: config.remote, branch: config.branch, log });
    log.event?.("fetch_ok", { sha: shortSha(sha) });
    const active = readActiveRelease(runtimeDir);

    if (active?.sha === sha && isReadyRelease(active.path, sha)) {
      state.runtimeSchemaVersion = RUNTIME_CONTRACT.stateVersion;
      state.pendingSha = null;
      state.pendingSince = null;
      state.pendingFirstAt = null;
      state.activeSha = sha;
      state.activePath = active.path;
      state.lastSkip = null;
      writeState(runtimeDir, state);
      // A release kept earlier because an old detached runner/lease still
      // referenced it must be collected once that process exits, even if no
      // new commit arrives (previously the no-op path skipped pruning forever).
      let pruned = [];
      try {
        pruned = pruneReleases({ runtimeDir, config, log, state, quietPinned: true });
      } catch (err) {
        log(`prune on no-op failed: ${err.message}`);
      }
      log(`already on latest ${shortSha(sha)}; no-op${pruned.length ? ` (pruned ${pruned.map(shortSha).join(", ")})` : ""}`);
      log.event?.("sync_noop", { sha: shortSha(sha), pruned });
      return { code: 0, action: "noop", sha, pruned };
    }

    if (
      !flags.force &&
      state.lastError &&
      state.failedSha === sha &&
      state.failedAt &&
      now - Date.parse(state.failedAt) < (config.retryDelaySec || 300) * 1000
    ) {
      log(`retry backoff for failed ${shortSha(sha)} (set --force to retry now)`);
      writeState(runtimeDir, state);
      log.event?.("sync_backoff", { sha: shortSha(sha) });
      return { code: 0, action: "backoff", sha };
    }

    const debounce = updatePendingDebounce({
      state,
      targetSha: sha,
      now,
      debounceSec: config.debounceSec,
      maxDebounceSec: config.maxDebounceSec ?? 180,
      force: flags.force,
    });
    Object.assign(state, debounce.nextState);
    writeState(runtimeDir, state);
    if (debounce.wait) {
      log(`debouncing ${shortSha(sha)} until ${state.pendingSince} + ${config.debounceSec}s`);
      log.event?.("sync_debounced", { sha: shortSha(sha), pendingSince: state.pendingSince });
      return { code: 0, action: "debounced", sha };
    }

    const sprintState = config.sprintQuiesce === true ? sprintBusy({}) : { busy: false, running: 0, liveRunners: 0 };
    if (shouldDeferRuntimeActivation({ sprintState, flags })) {
      const prev = state.sprintBusyDefer && state.sprintBusyDefer.sha === shortSha(sha) ? state.sprintBusyDefer : null;
      const firstAt = prev?.firstAt ?? new Date(now).toISOString();
      const waitedMs = now - Date.parse(firstAt);
      state.sprintBusyDefer = { sha: shortSha(sha), firstAt, count: (prev?.count ?? 0) + 1, ...sprintState };
      state.lastSkip = { at: new Date(now).toISOString(), reason: "sprint-busy", sha: shortSha(sha), ...sprintState };
      writeState(runtimeDir, state);
      log(`deferring ${shortSha(sha)}: sprint busy (${sprintState.running} packets running, ${sprintState.liveRunners} live runners, phase=${sprintState.phase}) — 自动切版不会打断在跑的 sprint，已等待 ${Math.round(waitedMs / 1000)}s，等 sprint 排空再切（需立即切用 --force）`);
      log.event?.("sync_deferred_sprint_busy", { sha: shortSha(sha), waitedMs, ...sprintState });
      return { code: 0, action: "deferred", sha, reason: "sprint-busy" };
    } else if (state.sprintBusyDefer) {
      state.sprintBusyDefer = null;
      writeState(runtimeDir, state);
    }

    // GitHub-built web dist (user rule 2027-01-02): when neither the local web
    // build cache nor the content-addressed GitHub artifact covers this sha,
    // wait for the facet-web-dist workflow instead of running vite locally.
    // Not a failure: no failedSha backoff, next sync (60 s) polls again.
    if (githubWebDistEnabled(config)) {
      const webDist = probeGithubWebDist({ runtimeDir, repo: config.repo, sha, config });
      if (webDist.need && !webDist.available) {
        state.lastSkip = {
          at: new Date(now).toISOString(),
          reason: "waiting-github-web-dist",
          sha: shortSha(sha),
          webDistId: webDist.id,
        };
        writeState(runtimeDir, state);
        log(
          `waiting for GitHub-built web dist for ${shortSha(sha)}${webDist.id ? ` (artifact facet-web-dist-${webDist.id})` : ""} — no local build; workflow facet-web-dist.yml`,
        );
        log.event?.("sync_waiting_web_dist", { sha: shortSha(sha), webDistId: webDist.id || null });
        return { code: 0, action: "waiting", sha, reason: "github-web-dist-pending", webDistId: webDist.id || null };
      }
    }

    log(`building latest ${config.remote}/${config.branch} = ${shortSha(sha)}`);
    log.event?.("sync_build", { sha: shortSha(sha) });
    const { releaseDir, meta, build } = buildRelease({
      runtimeDir,
      repo: config.repo,
      sha,
      config,
      log,
    });
    const compat = checkRuntimeCompatibility({
      state: readState(runtimeDir),
      releases: [{ sha, meta }],
    });
    if (!compat.ok) {
      throw new Error(`release ${shortSha(sha)} incompatible with runtime contract: ${compat.issues.join("; ")}`);
    }
    const current = readState(runtimeDir);
    current.lastBuildAttempt = build;
    writeState(runtimeDir, current);
    await activateRelease({
      runtimeDir,
      config,
      releaseDir,
      sha,
      log,
      noRestart: Boolean(flags.noRestart),
      state: current,
      buildInfo: build,
    });
    const updated = readState(runtimeDir);
    pruneReleases({ runtimeDir, config, log, state: updated });
    log(`sync complete: active=${shortSha(sha)} webAsset=${meta.webAsset}`);
    log.event?.("sync_complete", { sha: shortSha(sha), webAsset: meta.webAsset, totalMs: build.totalMs, cacheHit: build.cacheHit });
    return { code: 0, action: "activated", sha, webAsset: meta.webAsset, build };
  } catch (err) {
    // Race between the preflight probe and buildRelease (artifact yanked /
    // expired): same "waiting" semantics, never a failedSha backoff.
    if (err && err.code === "WEB_DIST_PENDING") {
      const state = readState(runtimeDir);
      state.lastSkip = {
        at: new Date().toISOString(),
        reason: "waiting-github-web-dist",
        sha: shortSha(err.sha),
        webDistId: err.webDistId,
      };
      writeState(runtimeDir, state);
      log(`waiting for GitHub-built web dist for ${shortSha(err.sha)} — no local build; workflow facet-web-dist.yml`);
      log.event?.("sync_waiting_web_dist", { sha: shortSha(err.sha), webDistId: err.webDistId || null });
      return { code: 0, action: "waiting", sha: err.sha, reason: "github-web-dist-pending", webDistId: err.webDistId || null };
    }
    log(`sync failed: ${err.message}`);
    log.event?.("sync_failed", { error: err.message });
    const state = readState(runtimeDir);
    const active = readActiveRelease(runtimeDir);
    // Record the failure against the attempted target (state.activeSha is back
    // to the previous release after rollback); track failedSha separately.
    const targetSha = (() => {
      if (!config.repo) return null;
      try {
        return git(config.repo, ["rev-parse", "--verify", `${runtimeTrackingRef(config.branch)}^{commit}`], {
          allowFailure: true,
        }) || null;
      } catch {
        return null;
      }
    })();
    state.lastError = err.message;
    state.lastErrorAt = new Date().toISOString();
    if (targetSha) state.failedSha = targetSha;
    state.activeSha = active?.sha || null;
    state.activePath = active?.path || null;
    state.pendingSha = null;
    state.pendingSince = null;
    state.pendingFirstAt = null;
    writeState(runtimeDir, state);
    return { code: 1, error: err.message };
  } finally {
    lock.release();
  }
}

export async function cmdActivate({ runtimeDir, config, flags, log, target }) {
  if (!target) throw new Error("usage: facet-runtime.mjs activate <sha> [--no-restart]");
  const lock = acquireLock(runtimeDir);
  if (!lock) throw new Error("another sync/activate holds the lock");
  try {
    const releases = listReleases(runtimeDir);
    const match =
      releases.find((r) => r.sha === target) ||
      releases.find((r) => r.sha.startsWith(target)) ||
      (fs.existsSync(target) ? { sha: readReleaseMeta(target).sha || path.basename(target), dir: path.resolve(target) } : null);
    if (!match || !isReadyRelease(match.dir, match.sha)) {
      throw new Error(`ready release not found for ${target}`);
    }
    const state = readState(runtimeDir);
    const compat = checkRuntimeCompatibility({
      state,
      releases: [{ sha: match.sha, meta: readReleaseMeta(match.dir) }],
    });
    if (!compat.ok) throw new Error(`release ${shortSha(match.sha)} incompatible with runtime contract: ${compat.issues.join("; ")}`);
    await activateRelease({
      runtimeDir,
      config,
      releaseDir: match.dir,
      sha: match.sha,
      log,
      noRestart: Boolean(flags.noRestart),
      state,
    });
    pruneReleases({ runtimeDir, config, log, state: readState(runtimeDir) });
    return { ok: true, sha: match.sha };
  } finally {
    lock.release();
  }
}

export function cmdInit({ runtimeDir, config }) {
  fs.mkdirSync(path.join(runtimeDir, "bin"), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, "releases"), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, "logs"), { recursive: true });
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Stable bootstrap is what launchd runs; the mutable manager is manager.mjs.
  const installs = [
    ["facet-service.mjs", "facet-service.mjs"],
    ["facet-runtime-bootstrap.mjs", "facet-runtime.mjs"],
    ["facet-runtime.mjs", "manager.mjs"],
  ];
  for (const [name, targetName] of installs) {
    const src = path.join(here, name);
    const target = path.join(runtimeDir, "bin", targetName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, target);
      fs.chmodSync(target, 0o755);
    }
  }
  atomicWriteJson(path.join(runtimeDir, "bin", ".manager-state.json"), {
    current: { path: path.join(runtimeDir, "bin", "manager.mjs"), sha: null, updatedAt: new Date().toISOString() },
    previous: null,
    bootstrap: path.join(runtimeDir, "bin", "facet-runtime.mjs"),
  });
  const configFile = path.join(runtimeDir, "config.json");
  const existing = readJson(configFile) || {};
  const next = { ...DEFAULT_CONFIG, ...existing };
  for (const key of [
    "repo",
    "remote",
    "branch",
    "keepReleases",
    "debounceSec",
    "maxDebounceSec",
    "retryDelaySec",
    "healthTimeoutSec",
    "healthPollMs",
    "minFreeBytes",
    "leaseTtlMs",
    "leaseHeartbeatMs",
    "rollbackHistoryLimit",
    "sharedNodeModules",
    "sharedWebNodeModules",
    "sharedHostWebNodeModules",
  ]) {
    if (config[key] !== undefined && config[key] !== null) next[key] = config[key];
  }
  atomicWriteJson(configFile, next);
  console.log(`initialized runtime at ${runtimeDir}`);
  console.log(`config: ${configFile}`);
  console.log(`bootstrap: ${path.join(runtimeDir, "bin", "facet-runtime.mjs")}`);
  console.log(`manager: ${path.join(runtimeDir, "bin", "manager.mjs")}`);
  console.log(`wrapper: ${path.join(runtimeDir, "bin", "facet-service.mjs")}`);
  return 0;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const { command, flags, positional } = parseArgs(argv);
  const runtimeDir = flags.runtimeDir ? path.resolve(flags.runtimeDir) : defaultRuntimeDir(env);
  const config = loadConfig({ runtimeDir, flags });
  const log = createLogger(runtimeDir, "sync.log");

  if (flags.help) {
    console.log(
      [
        "usage: facet-runtime.mjs <status|sync|activate|gc|init> [options]",
        "  status [--json]",
        "  sync [--force] [--no-restart]",
        "  activate <sha> [--no-restart]",
        "  gc",
        "  init [--repo <checkout>] [--shared-node-modules <dir>] [--shared-web-node-modules <dir>] [--shared-host-web-node-modules <dir>]",
      ].join("\n"),
    );
    return 0;
  }

  if (command === "init") return cmdInit({ runtimeDir, config });
  if (command === "status") return cmdStatus({ runtimeDir, config, flags });
  if (command === "gc") {
    const lock = acquireLock(runtimeDir);
    if (!lock) throw new Error("another sync/activate holds the lock");
    try {
      pruneReleases({ runtimeDir, config, log });
      return 0;
    } finally {
      lock.release();
    }
  }
  if (command === "sync") {
    const result = await cmdSync({ runtimeDir, config, flags, log });
    return result.code;
  }
  if (command === "activate") {
    await cmdActivate({ runtimeDir, config, flags, log, target: flags.release || positional[0] });
    return 0;
  }
  throw new Error(`unknown command: ${command}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then(
    (code) => process.exit(code ?? 0),
    (err) => {
      console.error(`facet-runtime: ${err.message}`);
      // 1 is a handled sync failure; 2 tells the stable bootstrap that the
      // manager itself crashed and it should try manager.previous.mjs.
      process.exit(2);
    },
  );
}