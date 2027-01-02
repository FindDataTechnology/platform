#!/usr/bin/env node
// L4 local staging deploy target for Goal Loop.
//
// Goal Loop runs this script as `deployment.deployCommand` / canary / promote /
// rollback. It materializes the exact commit SHA with `git archive` into
// <root>/releases/<sha>, starts an isolated FACET instance on the staging port
// (default 127.0.0.1:3186) or canary port (default 127.0.0.1:3187), and waits
// for `/api/health` to report the exact buildSha. The independent health gate
// in lib/goal-loop-deploy.js then re-checks the same URL before verifying the
// round, so a green round proves the exact SHA is live.
//
// Environment (injected by runGoalDeployment):
//   FACET_DEPLOY_SHA / FACET_DEPLOY_EXPECTED_SHA / FACET_DEPLOY_ENV
//   FACET_DEPLOY_PHASE (staging | canary | promote | rollback)
//   FACET_DEPLOY_CANARY_PERCENT
// Optional local tuning:
//   FACET_STAGING_ROOT (default ~/.facet/staging)
//   FACET_STAGING_REPO_ROOT (default repo containing this script)
//   FACET_STAGING_PORT (default 3186), FACET_STAGING_CANARY_PORT (default 3187)
//   FACET_STAGING_BOOT_TIMEOUT_MS (default 90000)
//   FACET_STAGING_TIDE_SLOT_TARGET (default 0: staging slots do not run Tide jobs)
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(process.env.FACET_STAGING_REPO_ROOT || path.resolve(HERE, ".."));
const ROOT = path.resolve(process.env.FACET_STAGING_ROOT || path.join(os.homedir(), ".facet", "staging"));
const RELEASES_DIR = path.join(ROOT, "releases");
const RUN_DIR = path.join(ROOT, "run");
const LOGS_DIR = path.join(ROOT, "logs");
const STATE_FILE = path.join(ROOT, "state.json");
const HOST = "127.0.0.1";
const STAGING_PORT = Number(process.env.FACET_STAGING_PORT || 3186);
const CANARY_PORT = Number(process.env.FACET_STAGING_CANARY_PORT || 3187);
// A cold FACET boot in this monorepo takes ~50s (PG baseline DDL + pack boot);
// keep the default above that while the independent health gate stays short.
const BOOT_TIMEOUT_MS = Number(process.env.FACET_STAGING_BOOT_TIMEOUT_MS || 90000);
// Only materialize what a FACET server needs at runtime. Full-repo archives in
// this monorepo are hundreds of MB; this keeps a staging rollout to seconds.
const RUNTIME_PATHS = [
  "facet",
  "gateway",
  "lib",
  "packages",
  "server",
  "scripts",
  "packs",
  "services",
  "fd-payments",
  "config",
  "assets",
  "paths.js",
  "package.json",
];

const phase = String(process.env.FACET_DEPLOY_PHASE || "").trim();
const sha = String(process.env.FACET_DEPLOY_SHA || process.env.FACET_DEPLOY_EXPECTED_SHA || "").trim();
const canaryPercent = Number(process.env.FACET_DEPLOY_CANARY_PERCENT || 0);

function fail(message) {
  throw new Error(message);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function iso() {
  return new Date().toISOString();
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeState(state) {
  ensureDir(ROOT);
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...state, updatedAt: iso() }, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}

function validateSha(value) {
  if (!/^[0-9a-f]{40}$/.test(value || "")) {
    fail(`expected a 40-char git commit SHA, got ${JSON.stringify(value || "")}`);
  }
}

function releaseDirFor(value) {
  return path.join(RELEASES_DIR, value);
}

function ensureRelease(value) {
  validateSha(value);
  const releaseDir = releaseDirFor(value);
  if (fs.existsSync(path.join(releaseDir, "facet", "index.js"))) return releaseDir;
  ensureDir(RELEASES_DIR);
  const tmpDir = path.join(RELEASES_DIR, `.tmp-${value}-${process.pid}-${Date.now()}`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  ensureDir(tmpDir);
  try {
    const tree = spawnSync("git", ["-C", REPO_ROOT, "ls-tree", value], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (tree.status !== 0) {
      fail(`git ls-tree ${value} failed: ${(tree.stderr || "").trim()}`);
    }
    const rootBlobs = tree.stdout
      .split("\n")
      .map((line) => line.split("\t"))
      .filter((parts) => parts.length === 2 && parts[0].includes(" blob "))
      .map((parts) => parts[1].trim())
      .filter(Boolean);
    const archivePaths = [...new Set([...RUNTIME_PATHS, ...rootBlobs])];
    const archive = spawnSync("git", ["-C", REPO_ROOT, "archive", "--format=tar", value, "--", ...archivePaths], {
      maxBuffer: 512 * 1024 * 1024,
    });
    if (archive.status !== 0) {
      fail(`git archive ${value} failed: ${(archive.stderr || "").toString().trim()}`);
    }
    const untar = spawnSync("tar", ["-x", "-C", tmpDir], {
      input: archive.stdout,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (untar.status !== 0) {
      fail(`tar extract ${value} failed: ${(untar.stderr || "").toString().trim()}`);
    }
    if (!fs.existsSync(path.join(tmpDir, "facet", "index.js"))) {
      fail(`release ${value} has no facet/index.js (is this a facet commit?)`);
    }
    const modules = path.join(REPO_ROOT, "node_modules");
    if (fs.existsSync(modules) && !fs.existsSync(path.join(tmpDir, "node_modules"))) {
      fs.symlinkSync(modules, path.join(tmpDir, "node_modules"), "dir");
    }
    const facetModules = path.join(REPO_ROOT, "facet", "node_modules");
    if (fs.existsSync(facetModules) && !fs.existsSync(path.join(tmpDir, "facet", "node_modules"))) {
      fs.symlinkSync(facetModules, path.join(tmpDir, "facet", "node_modules"), "dir");
    }
    if (fs.existsSync(releaseDir)) fs.rmSync(releaseDir, { recursive: true, force: true });
    fs.renameSync(tmpDir, releaseDir);
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
  return releaseDir;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopPid(pid, label = "process") {
  if (!pidAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  for (let i = 0; i < 30; i++) {
    if (!pidAlive(pid)) return;
    await sleep(100);
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* already gone */
  }
  for (let i = 0; i < 20; i++) {
    if (!pidAlive(pid)) return;
    await sleep(50);
  }
  fail(`${label} pid ${pid} did not exit`);
}

async function portFree(port) {
  return await new Promise((resolve) => {
    const socket = net.createConnection({ host: HOST, port });
    let settled = false;
    const done = (free) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(free);
    };
    socket.setTimeout(500);
    socket.once("connect", () => done(false));
    socket.once("timeout", () => done(true));
    socket.once("error", () => done(true));
  });
}

async function waitPortFree(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portFree(port)) return;
    await sleep(100);
  }
  fail(`port ${port} is still in use`);
}

function tailFile(file, maxBytes = 1500) {
  try {
    const text = fs.readFileSync(file, "utf8");
    return text.length > maxBytes ? text.slice(-maxBytes) : text;
  } catch {
    return "";
  }
}

async function waitHealthy(port, expectedSha, timeoutMs, logPath, child) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      last = `server exited with code ${child.exitCode}`;
      break;
    }
    try {
      const res = await fetch(`http://${HOST}:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.ok === true && body?.buildSha === expectedSha) return body;
      last = `health ok=${res.ok} buildSha=${JSON.stringify(body?.buildSha)} expected=${expectedSha}`;
    } catch (err) {
      last = String(err?.message || err);
    }
    await sleep(150);
  }
  fail(`staging server on :${port} did not report ${expectedSha} within ${timeoutMs}ms (${last})\n--- ${logPath} tail ---\n${tailFile(logPath)}`);
}

function stopSlotProcess(slot) {
  return stopPid(slot?.pid, "staging slot");
}

async function startSlot(slotName, port, value, state) {
  validateSha(value);
  const releaseDir = ensureRelease(value);
  ensureDir(RUN_DIR);
  ensureDir(LOGS_DIR);
  const existing = state.slots?.[slotName];
  if (existing?.pid) {
    await stopSlotProcess(existing);
  }
  await waitPortFree(port);

  const dataDir = path.join(ROOT, "data", slotName);
  ensureDir(dataDir);
  const logPath = path.join(LOGS_DIR, `${slotName}.log`);
  const logFd = fs.openSync(logPath, "w");
  const env = {
    ...process.env,
    PORT: String(port),
    HOST,
    PLATFORM_DATA_DIR: dataDir,
    FACET_DATA_ROOT: path.join(dataDir, "facet"),
    FACET_BUILD_SHA: value,
    NODE_ENV: "production",
    TIDE_SLOT_TARGET: process.env.FACET_STAGING_TIDE_SLOT_TARGET || "0",
    FACET_NARRATIVE_AUTO_PROJECTION: "0",
  };
  let child;
  try {
    child = spawn(process.execPath, ["facet/index.js"], {
      cwd: releaseDir,
      env,
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
  } finally {
    fs.closeSync(logFd);
  }
  child.unref();

  let health;
  try {
    health = await waitHealthy(port, value, BOOT_TIMEOUT_MS, logPath, child);
  } catch (err) {
    try { process.kill(child.pid, "SIGKILL"); } catch { /* ignore */ }
    throw err;
  }
  const slot = {
    slot: slotName,
    sha: value,
    port,
    pid: child.pid,
    release: releaseDir,
    log: logPath,
    startedAt: iso(),
    health,
  };
  state.slots = { ...(state.slots || {}), [slotName]: slot };
  fs.writeFileSync(path.join(RUN_DIR, `${slotName}.json`), JSON.stringify(slot, null, 2));
  return slot;
}

function removeSlotRecord(state, slotName) {
  if (state.slots) delete state.slots[slotName];
  fs.rmSync(path.join(RUN_DIR, `${slotName}.json`), { force: true });
}

function setCurrentSymlink(value) {
  ensureDir(ROOT);
  const link = path.join(ROOT, "current");
  const tmp = path.join(ROOT, `.current-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!value) {
    fs.rmSync(link, { recursive: true, force: true });
    return;
  }
  fs.symlinkSync(releaseDirFor(value), tmp, "dir");
  fs.renameSync(tmp, link);
}

async function phaseStaging(state) {
  validateSha(sha);
  if (state.current !== sha) {
    if (!state.baseline || state.baseline.forSha !== sha) {
      state.baseline = {
        forSha: sha,
        current: state.current || null,
        staging: state.slots?.staging ? { ...state.slots.staging } : null,
        canary: state.slots?.canary ? { ...state.slots.canary } : null,
        capturedAt: iso(),
      };
    }
  }
  // A fresh candidate invalidates any stale canary from an earlier attempt.
  if (state.slots?.canary) {
    await stopSlotProcess(state.slots.canary);
    removeSlotRecord(state, "canary");
  }
  const slot = await startSlot("staging", STAGING_PORT, sha, state);
  writeState(state);
  return { phase: "staging", slot: slot.slot, sha: slot.sha, port: slot.port, pid: slot.pid, current: state.current || null };
}

async function phaseCanary(state) {
  validateSha(sha);
  if (!state.baseline || state.baseline.forSha !== sha) {
    state.baseline = {
      forSha: sha,
      current: state.current || null,
      staging: state.slots?.staging ? { ...state.slots.staging } : null,
      canary: state.slots?.canary ? { ...state.slots.canary } : null,
      capturedAt: iso(),
    };
  }
  const slot = await startSlot("canary", CANARY_PORT, sha, state);
  writeState(state);
  return {
    phase: "canary",
    slot: slot.slot,
    sha: slot.sha,
    port: slot.port,
    pid: slot.pid,
    percent: canaryPercent,
  };
}

async function phasePromote(state) {
  validateSha(sha);
  const canary = state.slots?.canary;
  if (!canary || canary.sha !== sha) {
    fail(`promote requires a healthy canary for ${sha}, found ${canary?.sha || "none"}`);
  }
  const health = await waitHealthy(CANARY_PORT, sha, BOOT_TIMEOUT_MS, canary.log, null);
  setCurrentSymlink(sha);
  state.current = sha;
  state.promotedAt = iso();
  writeState(state);
  return { phase: "promote", sha, current: sha, canaryPort: CANARY_PORT, health };
}

async function phaseRollback(state) {
  const baseline = state.baseline || null;
  for (const name of ["canary", "staging"]) {
    if (state.slots?.[name]) {
      await stopSlotProcess(state.slots[name]);
      removeSlotRecord(state, name);
    }
  }
  let restored = null;
  const restoreSha = baseline?.staging?.sha && baseline.staging.sha !== sha ? baseline.staging.sha : null;
  if (restoreSha && fs.existsSync(path.join(releaseDirFor(restoreSha), "facet", "index.js"))) {
    try {
      const slot = await startSlot("staging", STAGING_PORT, restoreSha, state);
      restored = { slot: slot.slot, sha: slot.sha, port: slot.port, pid: slot.pid };
    } catch (err) {
      process.stderr.write(`[facet-staging-deploy] rollback restore failed: ${err?.message || err}\n`);
    }
  }
  const previousCurrent = baseline?.current || (state.current === sha ? null : state.current) || null;
  state.current = restored ? restored.sha : previousCurrent;
  setCurrentSymlink(state.current);
  state.baseline = null;
  state.rolledBackAt = iso();
  writeState(state);
  return {
    phase: "rollback",
    failedPhase: process.env.FACET_DEPLOY_FAILED_PHASE || null,
    sha: sha || null,
    restored,
    current: state.current,
  };
}

async function main() {
  ensureDir(ROOT);
  ensureDir(RELEASES_DIR);
  ensureDir(RUN_DIR);
  ensureDir(LOGS_DIR);

  if (!["staging", "canary", "promote", "rollback"].includes(phase)) {
    fail(`unsupported FACET_DEPLOY_PHASE=${JSON.stringify(phase)} (expected staging|canary|promote|rollback)`);
  }
  const envName = process.env.FACET_DEPLOY_ENV || "staging";
  if (envName !== "staging") fail(`refusing non-staging environment ${JSON.stringify(envName)}`);
  if (phase !== "rollback") validateSha(sha);

  const state = readState();
  state.slots = state.slots || {};
  state.root = ROOT;

  let summary;
  if (phase === "staging") summary = await phaseStaging(state);
  else if (phase === "canary") summary = await phaseCanary(state);
  else if (phase === "promote") summary = await phasePromote(state);
  else summary = await phaseRollback(state);

  process.stdout.write(`${JSON.stringify({ schema: "facet-staging-deploy/1", ...summary, at: iso() })}\n`);
}

main().catch((err) => {
  process.stderr.write(`[facet-staging-deploy] ${err?.stack || err}\n`);
  process.exitCode = 1;
});
