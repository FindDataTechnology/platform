#!/usr/bin/env node
// ── Stable FACET service launcher ────────────────────────────────────────────
//
// launchd must never point at a developer/feature worktree. Every local FACET
// service (broker, capability tick, steward, goal watch) launches through this
// wrapper instead. It resolves `$FACET_RUNTIME_DIR/current` on every start,
// injects the active release's identity/path env, and execs the requested
// entrypoint from that immutable release directory.
//
// Usage:
//   facet-service.mjs <path-inside-release> [args...]
//
// Example (broker):
//   /opt/homebrew/bin/node ~/.facet/runtime/bin/facet-service.mjs facet/index.js

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RELEASE_META_FILE = ".facet-release.json";

export function defaultRuntimeDir(env = process.env) {
  return path.resolve(env.FACET_RUNTIME_DIR || path.join(os.homedir(), ".facet", "runtime"));
}

export function resolveActiveRelease(runtimeDir) {
  const current = path.join(runtimeDir, "current");
  const real = fs.realpathSync(current);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) throw new Error(`active release is not a directory: ${real}`);
  return { currentPath: current, releaseDir: real };
}

export function readReleaseMeta(releaseDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(releaseDir, RELEASE_META_FILE), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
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

export function buildServiceEnv({ baseEnv = process.env, runtimeDir, releaseDir, meta = {} }) {
  const env = {
    ...baseEnv,
    FACET_RUNTIME_DIR: runtimeDir,
    FACET_RELEASE_DIR: releaseDir,
    FACET_WEB_DIST: path.join(releaseDir, "facet", "web", "dist"),
    FACET_PACKS_DIR: path.join(releaseDir, "packs"),
    FACET_PROFILES_DIR: path.join(releaseDir, "capability-profiles"),
  };
  const sha = meta.sha || meta.buildSha || null;
  const builtAt = meta.builtAt || null;
  const webAsset = meta.webAsset || resolveWebAsset(releaseDir);
  if (sha) env.FACET_BUILD_SHA = sha;
  if (builtAt) env.FACET_BUILD_AT = builtAt;
  if (webAsset) env.FACET_WEB_ASSET = webAsset;
  return env;
}

export function resolveInterpreter(entryPath) {
  return entryPath.endsWith(".sh") ? "/bin/bash" : process.execPath;
}

// ── Release usage leases ─────────────────────────────────────────────────────
// Every long-lived service wrapper writes a small heartbeat lease naming the
// release it is running from. The runtime manager uses leases (plus the older
// argv/pgrep guard as a fallback) to avoid pruning a release that an old
// service or detached worker still has open. Leases expire on their own if the
// wrapper dies unexpectedly; normal exit removes the file immediately.

export function leaseConfig(runtimeDir, env = process.env) {
  let fileConfig = {};
  try {
    fileConfig = JSON.parse(fs.readFileSync(path.join(runtimeDir, "config.json"), "utf8")) || {};
  } catch {
    fileConfig = {};
  }
  const ttlMs = Math.max(3000, Number(env.FACET_LEASE_TTL_MS || fileConfig.leaseTtlMs || 45000));
  const configuredBeat = Number(env.FACET_LEASE_HEARTBEAT_MS || fileConfig.leaseHeartbeatMs || 10000);
  const heartbeatMs = Math.max(1000, Math.min(Math.floor(ttlMs / 2), configuredBeat));
  return { ttlMs, heartbeatMs };
}

function writeLeaseJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

/** If the child exec'd into a newer release (tide-launch.sh re-exec), follow
 * its argv so the lease stops pinning the old release. */
export function detectChildRelease(pid, { psFn = spawnSync } = {}) {
  try {
    const res = psFn("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 1500 });
    if (res?.status !== 0) return null;
    const command = String(res.stdout || "");
    const match = command.match(/(\/[^\s"']*?\/releases\/[^/\s"']+)/);
    if (!match) return null;
    const releaseDir = match[1].replace(/\/+$/, "");
    return fs.existsSync(releaseDir) ? { releaseDir, releaseSha: path.basename(releaseDir) } : null;
  } catch {
    return null;
  }
}

export function startServiceLease({
  runtimeDir,
  releaseDir,
  releaseSha = null,
  entry,
  service = null,
  childPid,
  wrapperPid = process.pid,
  env = process.env,
  now = Date.now(),
  psFn = spawnSync,
} = {}) {
  if (!runtimeDir || !releaseDir || !childPid) return null;
  const { ttlMs, heartbeatMs } = leaseConfig(runtimeDir, env);
  const dir = path.join(runtimeDir, "leases");
  fs.mkdirSync(dir, { recursive: true });
  const id = `${wrapperPid}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const file = path.join(dir, `${id}.json`);
  const startedAt = new Date(now).toISOString();
  const payload = {
    version: 1,
    id,
    pid: wrapperPid,
    childPid,
    service: service || env.FACET_SERVICE_NAME || path.basename(entry || "service"),
    entry: entry || null,
    releaseDir,
    releaseSha: releaseSha || path.basename(releaseDir),
    startedAt,
    heartbeatAt: startedAt,
    expiresAt: new Date(now + ttlMs).toISOString(),
    ttlMs,
    heartbeatMs,
    host: os.hostname(),
  };
  writeLeaseJson(file, payload);
  const refresh = () => {
    try {
      const t = Date.now();
      const detected = detectChildRelease(childPid, { psFn });
      if (detected) {
        payload.releaseDir = detected.releaseDir;
        payload.releaseSha = detected.releaseSha;
      }
      payload.heartbeatAt = new Date(t).toISOString();
      payload.expiresAt = new Date(t + ttlMs).toISOString();
      writeLeaseJson(file, payload);
    } catch {
      // best effort; lease expiry/pgrep still guard pruning
    }
  };
  const timer = setInterval(refresh, heartbeatMs);
  if (typeof timer.unref === "function") timer.unref();
  const stop = () => {
    clearInterval(timer);
    try {
      fs.unlinkSync(file);
    } catch {
      // already gone / expired
    }
  };
  return { id, file, payload, ttlMs, heartbeatMs, refresh, stop };
}

export function resolveEntryPath(releaseDir, entry) {
  if (!entry || path.isAbsolute(entry) || entry.split(/[\\/]/).includes("..")) {
    throw new Error(`facet-service: entry must be a relative path inside the release: ${entry || "(missing)"}`);
  }
  const resolved = path.resolve(releaseDir, entry);
  const root = path.resolve(releaseDir) + path.sep;
  if (!resolved.startsWith(root)) {
    throw new Error(`facet-service: entry escapes release directory: ${entry}`);
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`facet-service: entry not found in active release: ${resolved}`);
  }
  return resolved;
}

// ── Single-process takeover (2026-12-21) ─────────────────────────────────────
// The wrapper used to `spawn()` every entrypoint, so each launchd service cost
// TWO processes: the wrapper (a full node image, 8–12MB) plus the real service.
// Measured on this host: 11 plists × 2 = 22 node processes for 11 services.
//
// JS entries can be taken over in the SAME process instead: every FACET entry
// decides "am I main?" by comparing `process.argv[1]` with its own
// `import.meta.url`, so rewriting argv to [execPath, entryPath, ...args] before
// a dynamic `import()` makes the entry believe it was launched directly. The
// release env is applied to `process.env` first, so the entry resolves paths
// exactly as it did under the child.
//
// `.sh` entries stay on spawn(): `tide-launch.sh` legitimately re-execs into a
// newer release, and a re-exec cannot happen in-process — that behaviour is what
// `detectChildRelease` follows.
export function canTakeOverInProcess(entryPath) {
  return !entryPath.endsWith(".sh");
}

export async function runInProcess(entryPath, args, { env = process.env, releaseDir } = {}) {
  process.argv = [process.execPath, entryPath, ...args];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    process.env[key] = value;
  }
  if (releaseDir) {
    try {
      process.chdir(releaseDir);
    } catch {
      // keep the inherited cwd; entries use absolute paths from release env
    }
  }
  const url = pathToFileURL(entryPath).href;
  await import(url);
}

export function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  const [entry, ...args] = argv;
  if (!entry || entry === "--help" || entry === "-h") {
    console.error("usage: facet-service.mjs <path-inside-release> [args...]");
    return 2;
  }
  const runtimeDir = defaultRuntimeDir(env);
  const { releaseDir } = resolveActiveRelease(runtimeDir);
  const entryPath = resolveEntryPath(releaseDir, entry);
  const meta = readReleaseMeta(releaseDir);
  const childEnv = buildServiceEnv({ baseEnv: env, runtimeDir, releaseDir, meta });

  if (canTakeOverInProcess(entryPath)) {
    // Same process, no child: the lease names this pid for both wrapper and
    // child so release pruning sees one live owner (the lease file, not a
    // `pgrep <releaseDir>` on argv, is what keeps this release from being
    // pruned — the OS-level argv still says `facet-service.mjs <entry>`).
    let lease = null;
    try {
      lease = startServiceLease({
        runtimeDir,
        releaseDir,
        releaseSha: meta.sha || null,
        entry,
        childPid: process.pid,
        env,
      });
    } catch (err) {
      console.error(`facet-service: failed to write release lease: ${err.message}`);
    }
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        lease?.stop();
      } catch {
        // never mask the entry's failure / exit path
      }
    };
    // In-process takeover means the wrapper IS the service process: without
    // these, SIGTERM killed the process directly and the heartbeat lease file
    // stayed behind until TTL. If the entry installed its own signal handler,
    // leave shutdown to it (cleanup still runs from the exit hook); otherwise
    // stop the lease and terminate.
    process.once("exit", cleanup);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(signal, () => {
        cleanup();
        if (process.listenerCount(signal) <= 1) process.exit(0);
      });
    }
    return runInProcess(entryPath, args, { env: childEnv, releaseDir }).catch((err) => {
      cleanup();
      console.error(`facet-service: ${entryPath} failed: ${err?.stack || err?.message || err}`);
      process.exit(1);
    });
  }

  const child = spawn(resolveInterpreter(entryPath), [entryPath, ...args], {
    cwd: releaseDir,
    env: childEnv,
    stdio: "inherit",
  });
  let lease = null;
  const stopLease = () => {
    try {
      lease?.stop();
    } catch {
      // never let lease cleanup mask the child's exit
    }
    lease = null;
  };
  if (child.pid) {
    try {
      lease = startServiceLease({
        runtimeDir,
        releaseDir,
        releaseSha: meta.sha || null,
        entry,
        childPid: child.pid,
        env,
      });
    } catch (err) {
      console.error(`facet-service: failed to write release lease: ${err.message}`);
    }
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      try {
        child.kill(signal);
      } catch {
        // child already gone
      }
    });
  }
  child.on("error", (err) => {
    stopLease();
    console.error(`facet-service: failed to start ${entryPath}: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    stopLease();
    if (signal) process.exit(0);
    process.exit(code ?? 1);
  });
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const code = main();
  if (typeof code === "number") process.exit(code);
}