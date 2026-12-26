// ── Local zhiyantai kernel supervisor (FACET bench pack) ─────────────────────
//
// When FACET runs locally it can own the zhiyantai kernel process instead of
// asking the user to start a second service by hand. Config:
//
//   BENCH_KERNEL_CMD   shell command that starts the kernel (uvicorn ...)
//                      (when no URL and no CMD: auto-discover a local checkout)
//   BENCH_KERNEL_REPO  explicit zhiyantai checkout path for auto-discovery
//   BENCH_KERNEL_PYTHON explicit interpreter for auto-discovery (default .venv/bin/python)
//   BENCH_KERNEL_DISCOVER=0  disable auto-discovery
//   BENCH_KERNEL_CWD   working directory for the command (default: process.cwd())
//   BENCH_KERNEL_PORT  loopback port (default 8010); URL becomes http://<host>:<port>
//   BENCH_KERNEL_HOST  bind host (default 127.0.0.1 — loopback only)
//   BENCH_KERNEL_SECRET shared gateway secret; generated when omitted
//   BENCH_KERNEL_READY_TIMEOUT_MS  readiness probe budget (default 30000)
//   BENCH_KERNEL_RESTART_LIMIT     max automatic restarts (default 3)
//
// An explicit BENCH_KERNEL_URL means the caller manages an external kernel:
// we never spawn anything and never overwrite that URL. With neither URL nor
// CMD this is a no-op (the bench proxy answers 503 KERNEL_NOT_CONFIGURED).
//
// The child always receives AUTH_MODE=facet + FACET_GATEWAY_SECRET=<secret> and
// the same URL/secret in the parent environment, so the bench proxy can reach
// it with trusted identity headers. Secrets are never logged.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function trim(value) {
  return typeof value === "string" ? value.trim() : "";
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function defaultRepoRoot() {
  try {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  } catch {
    return process.cwd();
  }
}

function isExecutableFile(fsImpl, file) {
  try {
    const mode = fsImpl.constants?.X_OK ?? fs.constants.X_OK;
    fsImpl.accessSync(file, mode);
    return fsImpl.statSync(file).isFile();
  } catch {
    return false;
  }
}

function hasFile(fsImpl, file) {
  try {
    return fsImpl.statSync(file).isFile();
  } catch {
    return false;
  }
}

function shellQuote(value) {
  const raw = String(value);
  if (process.platform === "win32") return `"${raw.replace(/"/g, '\\"')}"`;
  return `'${raw.replace(/'/g, "'\\''")}'`;
}

/**
 * Find a local zhiyantai checkout that carries the kernel-only app
 * (`src/web/kernel_app.py`). Search order:
 *   1. explicit BENCH_KERNEL_REPO,
 *   2. sibling checkouts beside this repo (zhiyantai-internal / law-bench-internal /
 *      law-bench, plus `law-bench-internal-*` worktrees),
 *   3. the same names under `$HOME/finddata`.
 * Candidates without the kernel app are ignored (old clones cannot be
 * FACET-managed). Python prefers the checkout's .venv / venv, then `python3` on
 * PATH; `BENCH_KERNEL_PYTHON` overrides.
 */
export function discoverLocalBenchKernel({
  env = process.env,
  fsImpl = fs,
  repoRoot = defaultRepoRoot(),
} = {}) {
  const disabled = ["0", "false", "off", "no"];
  if (disabled.includes(trim(env.BENCH_KERNEL_DISCOVER).toLowerCase())) return null;

  const seen = new Set();
  const candidates = [];
  const add = (dir, source) => {
    if (!dir) return;
    let resolved;
    try {
      resolved = path.resolve(dir);
    } catch {
      return;
    }
    if (seen.has(resolved)) return;
    seen.add(resolved);
    candidates.push({ dir: resolved, source });
  };

  const explicit = trim(env.BENCH_KERNEL_REPO);
  if (explicit) add(explicit, "BENCH_KERNEL_REPO");

  const parents = new Set();
  try {
    parents.add(path.dirname(path.resolve(repoRoot)));
  } catch {
    /* ignore */
  }
  const home = trim(env.HOME) || os.homedir();
  if (home) parents.add(path.join(home, "finddata"));

  const nameRe = /^(zhiyantai-internal|law-bench-internal|law-bench)(?:$|-)/;
  for (const parent of parents) {
    for (const stable of ["zhiyantai-internal", "law-bench-internal", "law-bench"]) {
      add(path.join(parent, stable), "sibling");
    }
    let names = [];
    try {
      names = fsImpl
        .readdirSync(parent, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => entry.name)
        .filter((name) => nameRe.test(name))
        .sort();
    } catch {
      /* parent missing/unreadable — fine */
    }
    for (const name of names) add(path.join(parent, name), "sibling");
  }

  const pathEnv = trim(env.PATH) || process.env.PATH || "";
  for (const candidate of candidates) {
    if (!hasFile(fsImpl, path.join(candidate.dir, "src", "web", "kernel_app.py"))) continue;
    let python = trim(env.BENCH_KERNEL_PYTHON);
    if (python) {
      if (!path.isAbsolute(python)) python = path.join(candidate.dir, python);
      if (!isExecutableFile(fsImpl, python)) continue;
    } else {
      const venv = [".venv/bin/python", "venv/bin/python"]
        .map((rel) => path.join(candidate.dir, rel))
        .find((file) => isExecutableFile(fsImpl, file));
      if (venv) {
        python = venv;
      } else {
        python =
          pathEnv
            .split(path.delimiter)
            .filter(Boolean)
            .map((dir) => path.join(dir, "python3"))
            .find((file) => isExecutableFile(fsImpl, file)) || "";
      }
      if (!python) continue;
    }
    return { repo: candidate.dir, python, source: candidate.source };
  }
  return null;
}

export function resolveBenchKernelConfig(env = process.env, { discover } = {}) {
  const explicitUrl = trim(env.BENCH_KERNEL_URL).replace(/\/+$/, "");
  const secret = trim(env.BENCH_KERNEL_SECRET) || trim(env.FACET_GATEWAY_SECRET) || trim(env.CELL_GATEWAY_SECRET);

  if (explicitUrl) {
    return {
      mode: "external",
      url: explicitUrl,
      secret: secret || "",
      cmd: "",
      cwd: "",
      host: "",
      port: null,
      readyTimeoutMs: 0,
      restartLimit: 0,
      autoDiscovered: false,
      discoveredRepo: "",
      discoverySource: "",
    };
  }

  let cmd = trim(env.BENCH_KERNEL_CMD);
  let cwd = trim(env.BENCH_KERNEL_CWD) || env.PWD || process.cwd();
  let autoDiscovered = false;
  let discoveredRepo = "";
  let discoverySource = "";
  const host = trim(env.BENCH_KERNEL_HOST) || "127.0.0.1";
  const port = positiveInt(env.BENCH_KERNEL_PORT, 8010);

  if (!cmd) {
    const finder = discover ?? ((currentEnv) => discoverLocalBenchKernel({ env: currentEnv }));
    const found = finder(env);
    if (found?.repo && found?.python) {
      cmd = `${shellQuote(found.python)} -m uvicorn src.web.kernel_app:app --host ${host} --port ${port}`;
      cwd = found.repo;
      autoDiscovered = true;
      discoveredRepo = found.repo;
      discoverySource = found.source || "auto";
    }
  }
  if (!cmd) {
    return {
      mode: "disabled",
      url: "",
      secret: secret || "",
      cmd: "",
      cwd: "",
      host: "",
      port: null,
      readyTimeoutMs: 0,
      restartLimit: 0,
      autoDiscovered: false,
      discoveredRepo: "",
      discoverySource: "",
    };
  }

  const generatedSecret = crypto.randomBytes(24).toString("hex");
  return {
    mode: "managed",
    url: `http://${host}:${port}`,
    secret: secret || generatedSecret,
    cmd,
    cwd,
    host,
    port,
    readyTimeoutMs: positiveInt(env.BENCH_KERNEL_READY_TIMEOUT_MS, 30000),
    restartLimit: Number.isInteger(Number(env.BENCH_KERNEL_RESTART_LIMIT))
      ? Math.max(0, Number(env.BENCH_KERNEL_RESTART_LIMIT))
      : 3,
    autoDiscovered,
    discoveredRepo,
    discoverySource,
  };
}

function probeHealth(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    let req;
    try {
      req = http.get(new URL("/healthz", `${url}/`), { timeout: timeoutMs }, (res) => {
        res.resume();
        done((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300);
      });
    } catch {
      done(false);
      return;
    }
    req.on("timeout", () => {
      req.destroy();
      done(false);
    });
    req.on("error", () => done(false));
  });
}

function prefixLines(stream, prefix, log) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) log?.log?.(`${prefix} ${line}`);
    }
  });
  stream.on("end", () => {
    if (pending.trim()) log?.log?.(`${prefix} ${pending}`);
  });
}

export function createBenchKernelSupervisor({
  env = process.env,
  spawnImpl = spawn,
  log = console,
  probe = probeHealth,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let config = null;
  let child = null;
  let stopping = false;
  let restarts = 0;
  let ready = false;
  let lastError = null;
  let restartTimer = null;
  let exited = null;
  let resolveExit = null;
  let readyPromise = null;

  function setReadyEnv(url, secret) {
    env.BENCH_KERNEL_URL = url;
    env.BENCH_KERNEL_SECRET = secret;
  }

  function terminate(proc, signal) {
    if (!proc) return;
    try {
      // The command runs under a shell; signal the whole process group so an
      // exec'd uvicorn (and any workers it spawned) does not outlive FACET.
      if (process.platform !== "win32" && proc.pid) process.kill(-proc.pid, signal);
      else proc.kill(signal);
    } catch {
      try {
        proc.kill(signal);
      } catch {
        /* already gone */
      }
    }
  }

  function spawnChild() {
    const childEnv = {
      ...env,
      AUTH_MODE: trim(env.BENCH_KERNEL_AUTH_MODE) || "facet",
      FACET_GATEWAY_SECRET: config.secret,
      CELL_GATEWAY_SECRET: config.secret,
      PORT: String(config.port),
      HOST: config.host,
      BENCH_KERNEL_URL: config.url,
      BENCH_KERNEL_SECRET: config.secret,
    };
    let proc;
    try {
      proc = spawnImpl(config.cmd, {
        cwd: config.cwd,
        env: childEnv,
        shell: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      lastError = String(err?.message ?? err);
      log?.warn?.(`[bench-kernel] spawn failed: ${lastError}`);
      return null;
    }
    child = proc;
    ready = false;
    exited = new Promise((resolve) => {
      resolveExit = resolve;
    });
    if (proc.stdout) prefixLines(proc.stdout, "[bench-kernel]", log);
    if (proc.stderr) prefixLines(proc.stderr, "[bench-kernel]", log);
    proc.on("error", (err) => {
      lastError = String(err?.message ?? err);
      log?.warn?.(`[bench-kernel] process error: ${lastError}`);
    });
    proc.on("exit", (code, signal) => {
      if (child === proc) child = null;
      ready = false;
      resolveExit?.({ code, signal });
      if (stopping) return;
      lastError = `kernel exited (code=${code}, signal=${signal})`;
      log?.warn?.(`[bench-kernel] ${lastError}`);
      if (restarts < config.restartLimit) {
        restarts += 1;
        const delay = Math.min(5000, 300 * 2 ** (restarts - 1));
        log?.warn?.(`[bench-kernel] restarting in ${delay}ms (${restarts}/${config.restartLimit})`);
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (!stopping) {
            const next = spawnChild();
            if (next) {
              readyPromise = waitUntilReady(config.readyTimeoutMs);
              void readyPromise;
            }
          }
        }, delay);
        restartTimer.unref?.();
      } else {
        log?.warn?.("[bench-kernel] restart limit reached; kernel stays down (bench proxy will return 502)");
      }
    });
    log?.log?.(`[bench-kernel] started pid=${proc.pid} url=${config.url} cwd=${config.cwd}`);
    return proc;
  }

  async function waitUntilReady(timeoutMs) {
    if (!config || config.mode !== "managed") return false;
    if (ready) return true;
    const deadline = Date.now() + timeoutMs;
    while (!stopping && Date.now() < deadline) {
      if (await probe(config.url, Math.min(1500, Math.max(200, deadline - Date.now())))) {
        ready = true;
        lastError = null;
        log?.log?.(`[bench-kernel] ready at ${config.url}`);
        return true;
      }
      if (!child) return false;
      await sleep(200);
    }
    if (!stopping && !ready) {
      lastError = lastError || `kernel not ready within ${timeoutMs}ms`;
      log?.warn?.(`[bench-kernel] ${lastError}`);
    }
    return ready;
  }

  async function start() {
    if (config) return status();
    stopping = false;
    config = resolveBenchKernelConfig(env);
    if (config.mode === "external") {
      if (config.url && config.secret && !trim(env.BENCH_KERNEL_SECRET)) {
        env.BENCH_KERNEL_SECRET = config.secret;
      }
      return status();
    }
    if (config.mode === "disabled") return status();
    if (config.autoDiscovered) {
      log?.log?.(
        `[bench-kernel] auto-discovered local checkout ${config.discoveredRepo} (${config.discoverySource})`,
      );
    }
    setReadyEnv(config.url, config.secret);
    const proc = spawnChild();
    if (!proc) return status();
    // Do not block FACET boot on the kernel becoming ready: the proxy answers
    // 502 until the health probe succeeds, and the background wait logs when
    // the kernel is actually serving. Share one readiness loop so concurrent
    // callers do not duplicate probes or logs.
    readyPromise = waitUntilReady(config.readyTimeoutMs);
    void readyPromise;
    return status();
  }

  async function stop() {
    stopping = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    const proc = child;
    if (!proc) return;
    const exitPromise = exited;
    terminate(proc, "SIGTERM");
    const timeout = sleep(1500).then(() => "timeout");
    const result = await Promise.race([exitPromise, timeout]);
    if (result === "timeout" && child) {
      terminate(proc, "SIGKILL");
      await Promise.race([exitPromise, sleep(500)]);
    }
    child = null;
    ready = false;
  }

  function status() {
    return {
      mode: config?.mode ?? "disabled",
      url: config?.url || "",
      pid: child?.pid ?? null,
      ready,
      restarts,
      lastError,
      autoDiscovered: config?.autoDiscovered ?? false,
      repo: config?.discoveredRepo || config?.cwd || "",
    };
  }

  return {
    start,
    stop,
    status,
    whenReady: () => readyPromise ?? Promise.resolve(false),
  };
}
