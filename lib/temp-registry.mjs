#!/usr/bin/env node
// ── lib/temp-registry.mjs — local-execution hygiene for tide/facet ──────────
//
// openspec: tide-local-execution-hygiene. A hundred machines running turns at
// once turn every unswept `mkdtemp` into a filled disk, every untracked
// `spawn` into a zombie, and the NEXT dispatch on that host then fails for a
// reason nobody can see from the task card. This module is the one place that
// owns the three rules:
//
//   1. every temp dir comes from withTempDir / withTempDirSync — a
//      try/finally, not "the happy path remembers to delete it";
//   2. every temp dir and every child process is REGISTERED (memory Set + a
//      row in ~/.facet/temp-registry.json), so a crashed run does not hide its
//      residue from the next one;
//   3. exit / SIGINT / SIGTERM sweep the registry, and cleanupStale() sweeps
//      `tmpdir()` on startup for anything older than the TTL — SIGKILL cannot
//      be caught, so the next launch is what closes that case.
//
// Two env knobs, both off the critical path:
//   FACET_TEMP_TTL_HOURS  startup sweep age threshold (default 24)
//   FACET_KEEP_TMP=1      keep temp dirs on exit (debugging a failed round)
//   FACET_TEMP_SWEEP=0    skip the startup sweep entirely
//
// FACET_HOME (the facet CLI's user-level root) is honoured, so `facet
// self-test` runs against a throwaway home and never touches the real ~/.facet.
//
// Self-test (real FS, real child processes, real signals):
//   node --test lib/temp-registry.mjs      # or: node lib/temp-registry.mjs --self-test

import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Default prefix for every dir this module creates (spec: prefix `facet-`). */
export const DEFAULT_PREFIX = "facet-";

/**
 * `tmpdir()` entries the startup sweep is allowed to touch. Deliberately a
 * prefix list, not a glob: the sweep DELETES, so it may only look at names this
 * repo's own tools create.
 *
 * Bare `facet-*` is NOT swept wholesale — a dev machine keeps hand-made
 * fixtures under exactly that name (`/tmp/facet-e2e`, 1.4GB, built once and
 * reused for a week), and a startup command silently eating one is a worse
 * failure than the residue it removes. The generic case is therefore matched by
 * `MKTEMP_SHAPE` below: `mkdtemp` appends exactly six random alphanumerics, so
 * `facet-Ab12Cd` is ours and `facet-e2e` is not.
 */
export const STALE_PREFIXES = [
  "acp-drive-", // acp-drive ledger / task-retry files (the pre-change shape)
  "acp-out-", // per-attempt worker log
  "lint-changed-",
  "probe-close-", // probe-concurrent-turn-close home + ws
  "e2e-mtg-",
  "bc-e2e-",
  "facet-key-round-", // facet.js verifyHarnessRound throwaway cwd
  "facet-selftest-",
  "facet-init-drafts-",
];

/** `facet-` + exactly six random chars: the shape `mkdtemp` produces. */
const MKTEMP_SHAPE = /^facet-[A-Za-z0-9]{6}$/;

/** Is this tmpdir entry something the sweep may consider? */
export function isSweepableName(name) {
  if (MKTEMP_SHAPE.test(name)) return true;
  return STALE_PREFIXES.some((p) => name.startsWith(p));
}

/** True when the caller asked to keep temp dirs (debugging only). */
export function keepTmp() {
  const v = String(process.env.FACET_KEEP_TMP ?? "").trim();
  return v === "1" || v === "true";
}

/** TTL for the startup sweep, in hours (FACET_TEMP_TTL_HOURS, default 24). */
export function ttlHours() {
  const n = Number(process.env.FACET_TEMP_TTL_HOURS ?? 24);
  return Number.isFinite(n) && n > 0 ? n : 24;
}

/** `~/.facet` (or `$FACET_HOME/.facet`) — computed per call, never cached:
 *  facet's own self-test repoints FACET_HOME mid-process. */
export function tempRoot() {
  return path.join(process.env.FACET_HOME || homedir(), ".facet");
}

/** The cross-process registry file (design D2: persisted half of the registry). */
export function registryPath() {
  return path.join(tempRoot(), "temp-registry.json");
}

// ── in-memory half of the registry (design D2: Set for speed, file for crash) ─

const dirSet = new Set();
/** pid -> { child, group } */
const childMap = new Map();
let hooksInstalled = false;
const ownPid = String(process.pid);

function readRegistry() {
  const empty = { version: 1, dirs: [], children: [] };
  try {
    const j = JSON.parse(readFileSync(registryPath(), "utf8"));
    return {
      version: 1,
      dirs: Array.isArray(j?.dirs) ? j.dirs.filter((d) => d && typeof d.path === "string") : [],
      children: Array.isArray(j?.children) ? j.children.filter((c) => c && Number.isFinite(c.pid)) : [],
    };
  } catch {
    // Missing or corrupt: start clean. A corrupt registry must never block a turn.
    return empty;
  }
}

/**
 * Replace THIS process's rows in the file with the live Sets, leaving other
 * processes' rows alone. Write-then-rename: a half-written registry read by a
 * concurrent facet is the one failure that would poison every later startup.
 *
 * Concurrency posture (design "Risks"): one process, one thread, so a read +
 * filter + write is enough; two facet processes racing can at worst drop the
 * other's row, and that row's dir is still covered by the prefix sweep.
 */
function persist() {
  try {
    const reg = readRegistry();
    reg.dirs = reg.dirs.filter((d) => String(d.pid) !== ownPid);
    reg.children = reg.children.filter((c) => String(c.ownerPid) !== ownPid);
    const now = Date.now();
    for (const dir of dirSet) reg.dirs.push({ path: dir, pid: process.pid, ts: now });
    for (const [pid, { group }] of childMap) reg.children.push({ pid, group: Boolean(group), ownerPid: process.pid, ts: now });

    if (reg.dirs.length === 0 && reg.children.length === 0) {
      // Nothing left to recover: remove the file instead of parking an empty
      // shell in the user's home (hygiene applies to metadata too).
      try {
        unlinkSync(registryPath());
      } catch {
        /* already gone */
      }
      return;
    }
    const p = registryPath();
    mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(reg)}\n`, { mode: 0o600 });
    renameSync(tmp, p);
  } catch {
    // Metadata is best-effort: never fail a turn because ~/.facet is read-only.
  }
}

function rmDirSync(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    return true;
  } catch {
    return false;
  }
}

function killPidSync(pid, group) {
  if (!Number.isFinite(pid)) return false;
  let killed = false;
  // Windows has no process groups/signals: `taskkill /T /F` reaps the child
  // tree (e.g. the srt host bridge -> srt CLI -> srt-win -> sandboxed agent).
  if (process.platform === "win32") {
    try {
      const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      if (r.status === 0) killed = true;
    } catch { /* taskkill missing or process gone */ }
    try {
      process.kill(pid, "SIGKILL");
      killed = true;
    } catch { /* ESRCH: already gone */ }
    return killed;
  }
  // `-pid` is the process GROUP a `detached:true` child leads; plain `pid` is
  // the fallback when it never became a group leader.
  for (const target of group ? [-pid, pid] : [pid]) {
    try {
      process.kill(target, "SIGKILL");
      killed = true;
    } catch {
      /* ESRCH: already gone — the normal case on a clean exit */
    }
  }
  return killed;
}

/**
 * Sweep everything this process registered: kill children, delete dirs, drop
 * our rows from the file. Synchronous on purpose — it runs from `exit`, where
 * only sync work is guaranteed to finish. Idempotent (signal → exit).
 */
export function cleanupAll() {
  for (const [pid, { child, group }] of childMap) {
    killPidSync(pid, group);
    try {
      child?.kill?.("SIGKILL");
    } catch {
      /* already reaped */
    }
  }
  childMap.clear();
  if (!keepTmp()) {
    for (const dir of dirSet) rmDirSync(dir);
    dirSet.clear();
  } else {
    dirSet.clear();
  }
  persist();
}

const hadSigint = () => process.listenerCount("SIGINT") > 0;
const hadSigterm = () => process.listenerCount("SIGTERM") > 0;
let foreignSigint = false;
let foreignSigterm = false;

/**
 * Install the process-wide hooks once, lazily, on the first registration.
 *
 * A SIGINT listener SUPPRESSES node's default kill, so the handler must either
 * exit itself or leave the decision to a handler that was already there
 * (`facet board` installs its own and exits 0 — re-deciding for it would turn
 * a clean Ctrl-C into 130). `foreignSigint` is sampled BEFORE we add ours.
 */
function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  foreignSigint = hadSigint();
  foreignSigterm = hadSigterm();

  process.on("exit", () => {
    try {
      cleanupAll();
    } catch {
      /* never mask the real exit reason */
    }
  });

  const onSignal = (sig, foreign) => {
    try {
      cleanupAll();
    } catch {
      /* best effort: the signal still has to land */
    }
    if (!foreign) process.exit(sig === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", () => onSignal("SIGINT", foreignSigint));
  process.on("SIGTERM", () => onSignal("SIGTERM", foreignSigterm));
}

// ── registration ────────────────────────────────────────────────────────────

/** Register a temp dir (idempotent). Installs the exit/signal hooks on first use. */
export function registerTempDir(dir) {
  if (!dir) return dir;
  dirSet.add(dir);
  installHooks();
  persist();
  return dir;
}

/** Drop a dir from the registry WITHOUT deleting it (caller owns the bytes). */
export function unregisterTempDir(dir) {
  if (dirSet.delete(dir)) persist();
  return dir;
}

/**
 * Register a child process for the exit sweep.
 * `group: true` means the child was spawned `detached` and leads its own
 * process group — the sweep then kills the GROUP (`-pid`), because a harness
 * that spawns its own tool subprocesses leaks them otherwise.
 */
export function registerChildProcess(child, { group = false } = {}) {
  if (!child || !Number.isFinite(child.pid)) return child;
  childMap.set(child.pid, { child, group });
  installHooks();
  // A normal exit drops the row on its own: otherwise the file accumulates
  // pids that the NEXT run would try to kill (and PID reuse would make that
  // dangerous, not just noisy).
  try {
    child.once?.("exit", () => unregisterChildProcess(child.pid));
  } catch {
    /* exotic child object without EventEmitter — registry still covers it */
  }
  persist();
  return child;
}

export function unregisterChildProcess(pid) {
  if (childMap.delete(pid)) persist();
  return pid;
}

/** What this process currently holds (verification / diagnostics). */
export function listRegistered() {
  return {
    dirs: [...dirSet],
    children: [...childMap].map(([pid, { group }]) => ({ pid, group })),
  };
}

// ── the tool: withTempDir / withTempDirSync (design D1) ─────────────────────

/**
 * Create `tmpdir()/<prefix>XXXXXX`, register it, run `fn(dir)`, and delete it in
 * a `finally` — so an early `return`, a `throw`, and a signal all clean up.
 * Returns fn's value. `keep: true` (or FACET_KEEP_TMP=1) keeps the dir.
 */
export async function withTempDir(fn, { prefix = DEFAULT_PREFIX, keep = keepTmp() } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  registerTempDir(dir);
  try {
    return await fn(dir);
  } finally {
    unregisterTempDir(dir);
    if (!keep) {
      try {
        await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      } catch {
        /* EBUSY on win32 / racing handle: the startup sweep is the backstop */
      }
    }
  }
}

/** Synchronous twin, for the plain scripts (lint-changed, probes, e2e). */
export function withTempDirSync(fn, { prefix = DEFAULT_PREFIX, keep = keepTmp() } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  registerTempDir(dir);
  try {
    return fn(dir);
  } finally {
    unregisterTempDir(dir);
    if (!keep) rmDirSync(dir);
  }
}

// ── startup sweep (design D3 fallback: SIGKILL leaves residue behind) ────────

function isStale(p, ttlMs, now) {
  try {
    const st = statSync(p);
    const touched = Math.max(st.atimeMs || 0, st.mtimeMs || 0);
    return now - touched > ttlMs;
  } catch {
    return false; // vanished mid-sweep (another process cleaned it): fine
  }
}

function pidAlive(pid) {
  if (!Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM"; // exists, owned by someone else
  }
}

/**
 * Delete temp residue older than the TTL. Two sources, because they fail
 * differently: the registry knows about CRASHED runs (owner pid dead) but not
 * about runs that died before registering; `tmpdir()` knows about both but only
 * by name and age.
 *
 * Never touches a path this process is holding. Never throws.
 */
export async function cleanupStale({ hours = ttlHours(), now = Date.now(), dryRun = false } = {}) {
  const ttlMs = hours * 3600 * 1000;
  const removed = [];
  const killed = [];
  const skipped = [];

  const reg = readRegistry();
  const registryPaths = new Set();

  for (const row of reg.dirs) {
    registryPaths.add(row.path);
    if (dirSet.has(row.path)) {
      skipped.push(row.path);
      continue;
    }
    if (!isStale(row.path, ttlMs, now)) continue;
    if (!dryRun && rmDirSync(row.path)) removed.push(row.path);
    else if (dryRun) removed.push(row.path);
  }

  for (const row of reg.children) {
    if (String(row.ownerPid) === ownPid) {
      skipped.push(`pid:${row.pid}`);
      continue;
    }
    if (pidAlive(row.ownerPid)) continue; // owner still running: its own exit hook owns this
    if (now - Number(row.ts || 0) <= ttlMs) continue;
    if (!pidAlive(row.pid)) continue;
    if (!dryRun) killPidSync(row.pid, Boolean(row.group));
    killed.push(row.pid);
  }

  // Name-based sweep for residue that never made it into a registry (old
  // versions, crash-before-register). Same TTL, same never-touch-own-paths rule.
  let entries = [];
  try {
    entries = readdirSync(tmpdir());
  } catch {
    entries = [];
  }
  for (const name of entries) {
    if (!isSweepableName(name)) continue;
    const full = path.join(tmpdir(), name);
    if (registryPaths.has(full) || dirSet.has(full)) continue;
    if (!isStale(full, ttlMs, now)) continue;
    if (!dryRun) rmDirSync(full);
    removed.push(full);
  }

  if (!dryRun && removed.length + killed.length > 0) {
    // Drop swept rows so the file shrinks with the disk.
    const gone = new Set(removed);
    const reg2 = readRegistry();
    reg2.dirs = reg2.dirs.filter((d) => !gone.has(d.path));
    const killedSet = new Set(killed);
    reg2.children = reg2.children.filter((c) => !killedSet.has(c.pid));
    try {
      if (reg2.dirs.length === 0 && reg2.children.length === 0) unlinkSync(registryPath());
      else writeFileSync(registryPath(), `${JSON.stringify(reg2)}\n`, { mode: 0o600 });
    } catch {
      /* best effort */
    }
  }

  return { removed, killed, skipped, hours };
}

/**
 * Entry-point wrapper: fire the sweep and never let it affect the command.
 * `FACET_TEMP_SWEEP=0` opts out (a test harness that owns all of /tmp).
 */
export function sweepStaleQuietly(opts) {
  if (String(process.env.FACET_TEMP_SWEEP ?? "") === "0") return Promise.resolve({ skipped: true });
  return cleanupStale(opts).catch(() => ({ skipped: true }));
}

// ── self-test ───────────────────────────────────────────────────────────────
// Runs when this file IS the entry (bare `node lib/temp-registry.mjs --self-test`
// or `node --test lib/temp-registry.mjs`), never when imported by facet.js or a
// script — a `node --test` CHILD process has argv[1] pointing at the test file,
// so importing this module from someone else's test cannot inject these cases.
function isMain() {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    // Bundled into facet/cli dist/facet.js (esbuild), import.meta.url IS the
    // bundle entry — so after agent-runner/harness/acp.js imported this module
    // the realpath comparison alone answered TRUE for every bundled command:
    // `facet version` printed this file's usage banner before the version
    // (CI unit shard 3/8 red, measured 2026-12-22 on the packed tarball). The
    // CLI block belongs to this FILE only: the invoked entry must be a file
    // named temp-registry.mjs before the realpath comparison can fire.
    if (path.basename(argv1) !== "temp-registry.mjs") return false;
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function runSelfTests() {
  const { test, after } = await import("node:test");
  const assert = await import("node:assert/strict");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { utimesSync } = fs;

  // Every case runs against a throwaway FACET_HOME: the real ~/.facet is never
  // read or written by the suite.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-trt-home-"));
  const prevHome = process.env.FACET_HOME;
  const prevKeep = process.env.FACET_KEEP_TMP;
  process.env.FACET_HOME = home;
  delete process.env.FACET_KEEP_TMP;

  after(() => {
    if (prevHome === undefined) delete process.env.FACET_HOME;
    else process.env.FACET_HOME = prevHome;
    if (prevKeep !== undefined) process.env.FACET_KEEP_TMP = prevKeep;
    fs.rmSync(home, { recursive: true, force: true });
  });

  test("withTempDir creates inside the callback and deletes after", async () => {
    let seen = null;
    const out = await withTempDir(async (d) => {
      seen = d;
      assert.ok(path.basename(d).startsWith(DEFAULT_PREFIX), `facet- prefix: ${d}`);
      assert.ok(fs.existsSync(d), "exists inside the callback");
      fs.writeFileSync(path.join(d, "x"), "1");
      return "value";
    });
    assert.equal(out, "value", "returns fn's value");
    assert.equal(fs.existsSync(seen), false, `deleted: ${seen}`);
  });

  test("withTempDir cleans up on EARLY RETURN (spec scenario)", async () => {
    let seen = null;
    const out = await withTempDir(async (d) => {
      seen = d;
      if (seen) return "early";
      return "late";
    });
    assert.equal(out, "early");
    assert.equal(fs.existsSync(seen), false, `deleted after early return: ${seen}`);
  });

  test("withTempDir cleans up on THROW", async () => {
    let seen = null;
    await assert.rejects(
      withTempDir(async (d) => {
        seen = d;
        fs.writeFileSync(path.join(d, "half"), "1");
        throw new Error("boom");
      }),
      /boom/,
    );
    assert.equal(fs.existsSync(seen), false, `deleted after throw: ${seen}`);
  });

  test("withTempDirSync cleans up on early return and on throw", () => {
    const a = withTempDirSync((d) => {
      fs.writeFileSync(path.join(d, "y"), "1");
      return d;
    });
    assert.equal(fs.existsSync(a), false, "sync normal");

    let b = null;
    assert.throws(() =>
      withTempDirSync((d) => {
        b = d;
        throw new Error("sync boom");
      }),
    );
    assert.equal(fs.existsSync(b), false, "sync throw");

    let c = null;
    const early = withTempDirSync((d) => {
      c = d;
      return "early";
    });
    assert.equal(early, "early");
    assert.equal(fs.existsSync(c), false, "sync early return");
  });

  test("nested withTempDir cleans both layers", async () => {
    const seen = [];
    await withTempDir(async (outer) => {
      seen.push(outer);
      await withTempDir(async (inner) => {
        seen.push(inner);
        assert.notEqual(outer, inner);
      });
    });
    for (const d of seen) assert.equal(fs.existsSync(d), false, `nested gone: ${d}`);
  });

  test("registerTempDir persists a row; cleanupAll removes dir + row", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "facet-persist-"));
    registerTempDir(dir);
    const reg = readRegistry();
    assert.ok(
      reg.dirs.some((d) => d.path === dir && String(d.pid) === String(process.pid)),
      `row persisted for ${dir}`,
    );
    cleanupAll();
    assert.equal(fs.existsSync(dir), false, "dir removed by cleanupAll");
    assert.equal(
      readRegistry().dirs.some((d) => d.path === dir),
      false,
      "row dropped after cleanupAll",
    );
  });

  test("registerChildProcess: cleanupAll SIGKILLs the registered child", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore" });
    registerChildProcess(child);
    const pid = child.pid;
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(pidAlive(pid), `child ${pid} alive before cleanup`);
    cleanupAll();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(pidAlive(pid), false, `child ${pid} killed by cleanupAll`);
  });

  test("registerChildProcess({group:true}): the whole process GROUP dies", async () => {
    // detached:true makes the child a group leader, so `-pid` is the group.
    const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
      stdio: "ignore",
      detached: true,
    });
    child.unref();
    registerChildProcess(child, { group: true });
    const pid = child.pid;
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(pidAlive(pid), "group leader alive before cleanup");
    cleanupAll();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(pidAlive(pid), false, "group leader killed");
    let groupGone = false;
    try {
      process.kill(-pid, 0);
    } catch {
      groupGone = true;
    }
    assert.equal(groupGone, true, `process group ${-pid} is gone`);
  });

  test("SIGINT sweeps registered resources and exits 130 (spec scenario)", async () => {
    const marker = await mkdtemp(path.join(os.tmpdir(), "facet-sigint-home-"));
    const script = [
      `process.env.FACET_HOME = ${JSON.stringify(marker)};`,
      `const m = await import(${JSON.stringify(new URL(import.meta.url).href)});`,
      `const { spawn } = await import("node:child_process");`,
      `const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore" });`,
      `await m.withTempDir(async (d) => {`,
      `  m.registerChildProcess(child);`,
      `  process.stdout.write(JSON.stringify({ dir: d, pid: child.pid }) + "\\n");`,
      `  await new Promise(() => {});`,
      `});`,
    ].join("\n");
    const proc = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const seen = await new Promise((resolve, reject) => {
      let buf = "";
      const t = setTimeout(() => reject(new Error(`no handshake: ${buf}`)), 15000);
      proc.stdout.on("data", (d) => {
        buf += d;
        const line = buf.split("\n").find((l) => l.startsWith("{"));
        if (line) {
          clearTimeout(t);
          resolve(JSON.parse(line));
        }
      });
      proc.on("exit", () => {
        clearTimeout(t);
        reject(new Error(`child died before handshake: ${buf}`));
      });
    });
    assert.equal(fs.existsSync(seen.dir), true, "dir exists while the turn runs");
    proc.kill("SIGINT");
    const code = await new Promise((r) => proc.on("exit", (c, s) => r(c ?? s)));
    assert.equal(code, 130, `exit code after SIGINT is 130, got ${code}`);
    assert.equal(fs.existsSync(seen.dir), false, "temp dir removed by the SIGINT hook");
    assert.equal(pidAlive(seen.pid), false, "registered child killed by the SIGINT hook");
    assert.equal(
      readRegistry().dirs.some((d) => d.path === seen.dir),
      false,
      "no registry row survives",
    );
    fs.rmSync(marker, { recursive: true, force: true });
  });

  test("isSweepableName: mkdtemp shape yes, hand-made fixture NO", () => {
    // The sweep deletes; these four assertions are what keeps it from eating a
    // fixture someone built by hand and reuses for a week.
    assert.equal(isSweepableName("facet-Ab12Cd"), true, "mkdtemp shape is ours");
    assert.equal(isSweepableName("facet-e2e"), false, "hand-made fixture is not");
    assert.equal(isSweepableName("facet-board-smoke"), false, "hand-made fixture is not");
    assert.equal(isSweepableName("facet-e2e5.KVK3"), false, "dotted hand-made name is not");
    assert.equal(isSweepableName("acp-drive-impl1.jsonl"), true, "legacy acp-drive file is");
    assert.equal(isSweepableName("facet-key-round-Ab12Cd"), true, "verifyHarnessRound dir is");
  });

  test("cleanupStale deletes >TTL residue and KEEPS fresh dirs", async () => {
    const old = path.join(os.tmpdir(), "facet-Stale0");
    const fresh = path.join(os.tmpdir(), "facet-Fresh0");
    fs.rmSync(old, { recursive: true, force: true });
    fs.rmSync(fresh, { recursive: true, force: true });
    fs.mkdirSync(old, { recursive: true });
    fs.mkdirSync(fresh, { recursive: true });
    const past = new Date(Date.now() - 30 * 3600 * 1000);
    utimesSync(old, past, past);

    const res = await cleanupStale({ hours: 24 });
    assert.ok(res.removed.includes(old), `stale dir swept: ${JSON.stringify(res.removed)}`);
    assert.equal(fs.existsSync(old), false, "stale dir gone");
    assert.equal(fs.existsSync(fresh), true, "fresh dir survives");

    fs.rmSync(fresh, { recursive: true, force: true });
  });

  test("cleanupStale leaves a LIVE registered dir alone even when backdated", async () => {
    // Prefix must be the sweepable `facet-` shape or the case proves nothing.
    const live = await mkdtemp(path.join(os.tmpdir(), "facet-"));
    registerTempDir(live);
    const past = new Date(Date.now() - 30 * 3600 * 1000);
    utimesSync(live, past, past);
    const res = await cleanupStale({ hours: 24 });
    assert.equal(fs.existsSync(live), true, "own live dir never swept");
    assert.ok(!res.removed.includes(live), "own live dir not reported as removed");
    unregisterTempDir(live);
    fs.rmSync(live, { recursive: true, force: true });
  });

  test("cleanupStale honours FACET_TEMP_TTL_HOURS", async () => {
    const d = path.join(os.tmpdir(), "facet-TtlCse");
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
    utimesSync(d, twoHoursAgo, twoHoursAgo);
    const kept = await cleanupStale({ hours: 24 });
    assert.equal(fs.existsSync(d), true, "2h-old dir survives a 24h TTL");
    assert.ok(!kept.removed.includes(d));
    const swept = await cleanupStale({ hours: 1 });
    assert.equal(fs.existsSync(d), false, "2h-old dir swept by a 1h TTL");
    assert.ok(swept.removed.includes(d));
  });

  test("cleanupStale kills an ORPHANED child left by a dead owner (SIGKILL backstop)", async () => {
    // A hard-killed parent never runs its hook. The next launch must be the one
    // that kills the worker it left behind — this is the only case the signal
    // hooks cannot cover, so it gets its own assertion.
    const deadOwner = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
    const deadPid = deadOwner.pid;
    await new Promise((r) => deadOwner.on("exit", r));

    const orphan = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
      stdio: "ignore",
      detached: true,
    });
    orphan.unref();
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(pidAlive(orphan.pid), "orphan alive before the sweep");

    const reg = readRegistry();
    reg.children.push({
      pid: orphan.pid,
      group: true,
      ownerPid: deadPid,
      ts: Date.now() - 30 * 3600 * 1000,
    });
    fs.mkdirSync(path.dirname(registryPath()), { recursive: true });
    fs.writeFileSync(registryPath(), JSON.stringify(reg));

    const res = await cleanupStale({ hours: 24 });
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(res.killed.includes(orphan.pid), `reported killed: ${JSON.stringify(res.killed)}`);
    assert.equal(pidAlive(orphan.pid), false, "orphaned worker killed by the next startup sweep");
    assert.equal(
      readRegistry().children.some((c) => c.pid === orphan.pid),
      false,
      "its registry row is gone too",
    );
  });

  test("withTempDir keep:true leaves the dir (debug switch) and drops the row", async () => {
    const dir = await withTempDir(async (d) => d, { keep: true });
    assert.equal(fs.existsSync(dir), true, "kept on purpose");
    assert.equal(
      readRegistry().dirs.some((d) => d.path === dir),
      false,
      "kept dir is not left registered",
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

if (isMain()) {
  if (process.argv.includes("--self-test") || process.env.NODE_TEST_CONTEXT) {
    await runSelfTests();
  } else {
    console.log(`lib/temp-registry.mjs — temp-dir + child-process registry for tide/facet

  node --test lib/temp-registry.mjs     self-test (real FS / processes / signals)
  node lib/temp-registry.mjs --self-test   same thing
  registry: ${registryPath()}   TTL: ${ttlHours()}h`);
  }
}
