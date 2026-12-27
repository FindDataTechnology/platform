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
  const [command = "status", ...rest] = argv;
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
      flags[key] = ["keepReleases", "debounceSec", "maxDebounceSec", "retryDelaySec", "healthTimeoutSec", "healthPollMs"].includes(key)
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
  atomicWriteJson(path.join(runtimeDir, "state.json"), state);
}

export function createLogger(runtimeDir, fileName = "sync.log") {
  const logDir = path.join(runtimeDir, "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const file = path.join(logDir, fileName);
  return (message) => {
    const line = `[${new Date().toISOString()}] ${message}`;
    console.log(line);
    fs.appendFileSync(file, `${line}\n`);
  };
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
      if (Date.now() - stat.mtimeMs > staleMs) {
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
  git(repo, ["worktree", "remove", "--force", dir], { log, allowFailure: true });
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  git(repo, ["worktree", "prune"], { log, allowFailure: true });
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
    const listed = String(
      gitFn(
        repo,
        ["ls-tree", "-r", "--full-tree", sha, "--", "facet/web", "packages/core", "scripts/check-locales.js"],
        { allowFailure: true },
      ) || "",
    );
    const relevant = listed
      .split("\n")
      .filter((line) => line && !line.includes("\tfacet/web/public/"))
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

export function buildRelease({ runtimeDir, repo, sha, config, log }) {
  const releaseDir = path.join(runtimeDir, "releases", sha);
  if (isReadyRelease(releaseDir, sha)) {
    log(`release ${shortSha(sha)} already built`);
    return { releaseDir, meta: readReleaseMeta(releaseDir) };
  }
  fs.mkdirSync(path.join(runtimeDir, "releases"), { recursive: true });
  if (fs.existsSync(releaseDir)) removeWorktree(repo, releaseDir, log);

  log(`creating release worktree for ${shortSha(sha)}`);
  git(repo, ["worktree", "add", "--detach", releaseDir, sha], { log });
  try {
    ensureSymlink(
      path.join(releaseDir, "node_modules"),
      config.sharedNodeModules,
      "shared root node_modules",
    );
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
    let builtWeb = false;
    if (fs.existsSync(path.join(cacheDir, "index.html"))) {
      fs.rmSync(distDir, { recursive: true, force: true });
      fs.cpSync(cacheDir, distDir, { recursive: true });
      // Overlay the release's own public/ verbatim (cache stores dist without public/).
      const publicDir = path.join(releaseDir, "facet", "web", "public");
      for (const entry of fs.existsSync(publicDir) ? fs.readdirSync(publicDir) : []) {
        fs.cpSync(path.join(publicDir, entry), path.join(distDir, entry), { recursive: true, force: true });
      }
      log(`reusing cached web dist for ${shortSha(sha)} (${cacheKey.slice(0, 12)})`);
    } else {
      const buildLog = path.join(runtimeDir, "logs", `build-${shortSha(sha)}.log`);
      fs.mkdirSync(path.dirname(buildLog), { recursive: true });
      log(`building web dist for ${shortSha(sha)}`);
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
        `$ npm run build\n\n--- stdout ---\n${build.stdout || ""}\n--- stderr ---\n${build.stderr || ""}\n`,
      );
      if (build.error) throw build.error;
      if (build.status !== 0) {
        throw new Error(`web build failed (exit ${build.status}); see ${buildLog}`);
      }
      builtWeb = true;
    }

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
    const meta = {
      sha,
      builtAt: new Date().toISOString(),
      webAsset,
      node: process.version,
      sourceRepo: repo,
      sharedNodeModules: config.sharedNodeModules,
      sharedWebNodeModules: config.sharedWebNodeModules,
      sharedHostWebNodeModules: config.sharedHostWebNodeModules,
    };
    atomicWriteJson(path.join(releaseDir, RELEASE_META_FILE), meta);
    log(`release ${shortSha(sha)} built (webAsset=${webAsset})`);
    return { releaseDir, meta };
  } catch (err) {
    removeWorktree(repo, releaseDir, log);
    throw err;
  }
}

export function restartServices(config, log) {
  const failures = [];
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  for (const label of config.restartLabels || []) {
    const target = uid === null ? label : `gui/${uid}/${label}`;
    const result = spawnSync("launchctl", ["kickstart", "-k", target], { encoding: "utf8" });
    if (result.error || result.status !== 0) {
      const detail = (result.stderr || result.stdout || result.error?.message || "").trim();
      failures.push(`${label}: ${detail || `exit ${result.status}`}`);
      log(`restart failed: ${label} (${detail || `exit ${result.status}`})`);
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

export function syncWrapperScripts({ runtimeDir, releaseDir, log = () => {} } = {}) {
  const binDir = path.join(runtimeDir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const copied = [];
  for (const name of ["facet-service.mjs", "facet-runtime.mjs"]) {
    const src = path.join(releaseDir, "scripts", name);
    if (!fs.existsSync(src)) continue;
    const target = path.join(binDir, name);
    try {
      const same = fs.existsSync(target) && fs.readFileSync(src).equals(fs.readFileSync(target));
      if (same) continue;
      const tmp = `${target}.next-${process.pid}`;
      fs.copyFileSync(src, tmp);
      fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, target);
      copied.push(name);
      log(`updated wrapper script ${name} from release ${shortSha(readReleaseMeta(releaseDir).sha || path.basename(releaseDir))}`);
    } catch (err) {
      log(`warning: failed to update wrapper script ${name}: ${err.message}`);
    }
  }
  return copied;
}

export async function activateRelease({
  runtimeDir,
  config,
  releaseDir,
  sha,
  log,
  noRestart = false,
  state = readState(runtimeDir),
}) {
  const previous = readActiveRelease(runtimeDir);
  const currentPath = path.join(runtimeDir, "current");
  const meta = readReleaseMeta(releaseDir);
  const priorPreviousSha = state.previousSha || null;
  const priorPreviousPath = state.previousPath || null;
  log(`activating release ${shortSha(sha)} (previous ${previous ? shortSha(previous.sha) : "none"})`);
  atomicSymlink(releaseDir, currentPath);
  syncWrapperScripts({ runtimeDir, releaseDir, log });

  const nextState = {
    ...state,
    activeSha: sha,
    activePath: releaseDir,
    previousSha: previous?.sha || priorPreviousSha,
    previousPath: previous?.path || priorPreviousPath,
    activatedAt: new Date().toISOString(),
    pendingSha: null,
    pendingSince: null,
    pendingFirstAt: null,
    failedSha: null,
    failedAt: null,
    lastError: null,
  };
  writeState(runtimeDir, nextState);

  if (noRestart) {
    log("activation complete (--no-restart: skipped launchd restart and health verification)");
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
    nextState.lastBuild = { sha, builtAt: meta.builtAt || null, webAsset: meta.webAsset || null };
    writeState(runtimeDir, nextState);
    log(`activated ${shortSha(sha)} and health verified`);
    return { ok: true, state: nextState };
  }

  log(`activation of ${shortSha(sha)} failed: ${failure}`);
  nextState.lastError = failure;
  nextState.lastErrorAt = new Date().toISOString();
  if (previous?.path && fs.existsSync(previous.path)) {
    atomicSymlink(previous.path, currentPath);
    syncWrapperScripts({ runtimeDir, releaseDir: previous.path, log });
    nextState.activeSha = previous.sha;
    nextState.activePath = previous.path;
    nextState.previousSha = priorPreviousSha;
    nextState.previousPath = priorPreviousPath;
    nextState.rolledBackAt = new Date().toISOString();
    writeState(runtimeDir, nextState);
    log(`rolled back current -> ${shortSha(previous.sha)}`);
    if (!noRestart) {
      const rollbackRestart = restartServices(config, log);
      if (rollbackRestart.length) log(`rollback restart failures: ${rollbackRestart.join("; ")}`);
    }
  } else {
    try {
      fs.unlinkSync(currentPath);
    } catch {
      // already absent
    }
    nextState.activeSha = null;
    nextState.activePath = null;
    writeState(runtimeDir, nextState);
    log("no previous release available to roll back to; removed current link");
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
  releaseInUse = releaseProcessesUsing,
}) {
  const releases = listReleases(runtimeDir);
  const activeSha = state.activeSha || readActiveRelease(runtimeDir)?.sha || null;
  const previousSha = state.previousSha || null;
  const removable = selectReleasesToPrune(releases, {
    activeSha,
    previousSha,
    keepReleases: config.keepReleases,
  });
  const removed = [];
  for (const release of removable) {
    const pids = releaseInUse(release.dir);
    if (pids.length) {
      log(`keeping old release ${shortSha(release.sha)}: still referenced by pid(s) ${pids.join(",")}`);
      continue;
    }
    log(`pruning old release ${shortSha(release.sha)}`);
    removeWorktree(config.repo, release.dir, log);
    removed.push(release.sha);
  }
  return removed;
}

export function cmdStatus({ runtimeDir, config, flags }) {
  const state = readState(runtimeDir);
  const active = readActiveRelease(runtimeDir);
  const releases = listReleases(runtimeDir).map((r) => ({
    sha: r.sha,
    short: shortSha(r.sha),
    dir: r.dir,
    builtAt: r.meta?.builtAt || null,
    webAsset: r.meta?.webAsset || null,
  }));
  const out = {
    runtimeDir,
    config: {
      repo: config.repo,
      remote: config.remote,
      branch: config.branch,
      keepReleases: config.keepReleases,
      debounceSec: config.debounceSec,
      restartLabels: config.restartLabels,
      healthChecks: (config.healthChecks || []).map((c) => c.url),
    },
    active: active
      ? {
          sha: active.sha,
          short: shortSha(active.sha),
          path: active.path,
          builtAt: active.meta?.builtAt || null,
          webAsset: active.meta?.webAsset || null,
        }
      : null,
    previous: state.previousSha
      ? { sha: state.previousSha, short: shortSha(state.previousSha), path: state.previousPath || null }
      : null,
    pending: state.pendingSha
      ? { sha: state.pendingSha, since: state.pendingSince || null }
      : null,
    lastSuccessAt: state.lastSuccessAt || null,
    lastVerifiedAt: state.lastVerifiedAt || null,
    lastError: state.lastError || null,
    lastErrorAt: state.lastErrorAt || null,
    releases,
  };
  if (flags.json) {
    console.log(JSON.stringify(out, null, 2));
    return 0;
  }
  console.log(`runtime: ${runtimeDir}`);
  console.log(`active:  ${out.active ? `${out.active.short} (${out.active.webAsset || "no web asset"})` : "(none)"}`);
  console.log(`previous:${out.previous ? ` ${out.previous.short}` : " (none)"}`);
  console.log(`pending: ${out.pending ? `${shortSha(out.pending.sha)} since ${out.pending.since}` : "(none)"}`);
  console.log(`lastSuccessAt: ${out.lastSuccessAt || "(never)"}`);
  if (out.lastError) console.log(`lastError: ${out.lastError} @ ${out.lastErrorAt || "?"}`);
  console.log(`releases: ${out.releases.map((r) => r.short).join(", ") || "(none)"}`);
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
    const now = Date.now();
    state.lastCheckAt = new Date(now).toISOString();
    const { sha } = fetchLatest({ repo: config.repo, remote: config.remote, branch: config.branch, log });
    const active = readActiveRelease(runtimeDir);

    if (active?.sha === sha && isReadyRelease(active.path, sha)) {
      state.pendingSha = null;
      state.pendingSince = null;
      state.pendingFirstAt = null;
      state.activeSha = sha;
      state.activePath = active.path;
      writeState(runtimeDir, state);
      log(`already on latest ${shortSha(sha)}; no-op`);
      return { code: 0, action: "noop", sha };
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
      return { code: 0, action: "debounced", sha };
    }

    log(`building latest ${config.remote}/${config.branch} = ${shortSha(sha)}`);
    const { releaseDir, meta } = buildRelease({
      runtimeDir,
      repo: config.repo,
      sha,
      config,
      log,
    });
    const current = readState(runtimeDir);
    await activateRelease({
      runtimeDir,
      config,
      releaseDir,
      sha,
      log,
      noRestart: Boolean(flags.noRestart),
      state: current,
    });
    const updated = readState(runtimeDir);
    pruneReleases({ runtimeDir, config, log, state: updated });
    log(`sync complete: active=${shortSha(sha)} webAsset=${meta.webAsset}`);
    return { code: 0, action: "activated", sha, webAsset: meta.webAsset };
  } catch (err) {
    log(`sync failed: ${err.message}`);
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
  for (const name of ["facet-service.mjs", "facet-runtime.mjs"]) {
    const src = path.join(here, name);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(runtimeDir, "bin", name));
  }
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
    "sharedNodeModules",
    "sharedWebNodeModules",
    "sharedHostWebNodeModules",
  ]) {
    if (config[key] !== undefined && config[key] !== null) next[key] = config[key];
  }
  atomicWriteJson(configFile, next);
  console.log(`initialized runtime at ${runtimeDir}`);
  console.log(`config: ${configFile}`);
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
      process.exit(1);
    },
  );
}