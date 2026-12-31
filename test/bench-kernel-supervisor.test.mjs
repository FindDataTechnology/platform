// bench kernel supervisor — FACET-managed local zhiyantai kernel lifecycle
// Run: node --test test/bench-kernel-supervisor.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";

import { createPluginHost } from "../facet/plugin-host.js";
import {
  createBenchKernelSupervisor,
  discoverLocalBenchKernel,
  resolveBenchKernelConfig,
} from "../lib/bench-kernel-supervisor.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "bench");
const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "bench-kernel-supervisor-"));
process.on("exit", () => {
  try {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

const FAKE_KERNEL = path.join(tmpParent, "fake-kernel.mjs");
fs.writeFileSync(
  FAKE_KERNEL,
  `
import http from "node:http";
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json; charset=utf-8");
  if (req.url === "/healthz") {
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  res.end(JSON.stringify({
    url: req.url,
    authMode: process.env.AUTH_MODE,
    email: req.headers["x-forwarded-email"] || null,
    groups: req.headers["x-forwarded-groups"] || null,
    secretMatches: req.headers["x-cloud-gateway-secret"] === process.env.FACET_GATEWAY_SECRET,
  }));
});
server.listen(Number(process.env.PORT), process.env.HOST, () => {
  console.log("fake kernel listening " + process.env.PORT);
});
`,
  "utf8",
);

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function listen(app) {
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        origin: `http://127.0.0.1:${server.address().port}`,
        close: async () => {
          server.closeAllConnections?.();
          await new Promise((done) => server.close(done));
        },
      });
    });
  });
}

async function waitFor(fn, { timeoutMs = 6000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error("timed out waiting for condition");
}

test("config: disabled / external / managed + generated secret", () => {
  assert.equal(resolveBenchKernelConfig({ BENCH_KERNEL_DISCOVER: "0" }).mode, "disabled");
  const ext = resolveBenchKernelConfig({ BENCH_KERNEL_URL: "http://127.0.0.1:9000/", BENCH_KERNEL_CMD: "ignored" });
  assert.equal(ext.mode, "external");
  assert.equal(ext.url, "http://127.0.0.1:9000");
  const managed = resolveBenchKernelConfig({ BENCH_KERNEL_CMD: "uvicorn x", BENCH_KERNEL_PORT: "8123" });
  assert.equal(managed.mode, "managed");
  assert.equal(managed.url, "http://127.0.0.1:8123");
  assert.match(managed.secret, /^[0-9a-f]{48}$/);
  const pinned = resolveBenchKernelConfig({
    BENCH_KERNEL_CMD: "uvicorn x",
    BENCH_KERNEL_SECRET: "s3cret",
  });
  assert.equal(pinned.secret, "s3cret");
});

test("auto-discovery: finds sibling kernel checkout and builds kernel_app command", () => {
  const root = path.join(tmpParent, "discover-root");
  const finddata = path.join(root, "finddata");
  const facetRepo = path.join(finddata, "paas-tide");
  const kernelRepo = path.join(finddata, "law-bench-internal");
  const kernelRepoNewer = path.join(finddata, "law-bench-internal-zz-worktree");
  fs.mkdirSync(path.join(facetRepo, "lib"), { recursive: true });
  for (const repo of [kernelRepo, kernelRepoNewer]) {
    fs.mkdirSync(path.join(repo, "src", "web"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "web", "kernel_app.py"), "# kernel\n");
    fs.mkdirSync(path.join(repo, ".venv", "bin"), { recursive: true });
    const py = path.join(repo, ".venv", "bin", "python");
    fs.writeFileSync(py, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(py, 0o755);
  }
  // An old clone without kernel_app.py must be ignored.
  const oldRepo = path.join(finddata, "law-bench");
  fs.mkdirSync(path.join(oldRepo, "src", "web"), { recursive: true });
  fs.writeFileSync(path.join(oldRepo, "src", "web", "app.py"), "# old\n");

  const env = { HOME: root, PATH: "", BENCH_KERNEL_PORT: "8123" };
  const found = discoverLocalBenchKernel({ env, repoRoot: facetRepo });
  assert.equal(found.repo, kernelRepo, "stable sibling wins over worktree suffix");
  assert.equal(found.python, path.join(kernelRepo, ".venv", "bin", "python"));
  assert.equal(found.source, "sibling");

  const cfg = resolveBenchKernelConfig(env, { discover: () => found });
  assert.equal(cfg.mode, "managed");
  assert.equal(cfg.autoDiscovered, true);
  assert.equal(cfg.discoveredRepo, kernelRepo);
  assert.equal(cfg.cwd, kernelRepo);
  assert.match(cfg.cmd, /src\.web\.kernel_app:app/);
  assert.match(cfg.cmd, /--port 8123/);

  // Explicit repo wins, including a worktree suffix the default order would skip.
  const explicit = discoverLocalBenchKernel({
    env: { ...env, BENCH_KERNEL_REPO: kernelRepoNewer },
    repoRoot: facetRepo,
  });
  assert.equal(explicit.repo, kernelRepoNewer);
  assert.equal(explicit.source, "BENCH_KERNEL_REPO");

  // Discovery can be turned off; explicit CMD still wins over discovery.
  assert.equal(discoverLocalBenchKernel({ env: { ...env, BENCH_KERNEL_DISCOVER: "0" }, repoRoot: facetRepo }), null);
  const explicitCmd = resolveBenchKernelConfig(
    { ...env, BENCH_KERNEL_CMD: "uvicorn custom:app", BENCH_KERNEL_CWD: facetRepo },
    { discover: () => found },
  );
  assert.equal(explicitCmd.autoDiscovered, false);
  assert.equal(explicitCmd.cmd, "uvicorn custom:app");
});

test("managed kernel: FACET spawns it, proxy reaches it with trusted identity, stop kills it", async () => {
  const port = await freePort();
  const saved = {};
  for (const k of ["BENCH_KERNEL_URL", "BENCH_KERNEL_SECRET", "BENCH_KERNEL_CMD", "BENCH_KERNEL_CWD"]) saved[k] = process.env[k];
  delete process.env.BENCH_KERNEL_URL;
  delete process.env.BENCH_KERNEL_SECRET;
  const supervisor = createBenchKernelSupervisor();
  let host;
  let server;
  try {
    process.env.BENCH_KERNEL_CMD = `"${process.execPath}" "${FAKE_KERNEL}"`;
    process.env.BENCH_KERNEL_CWD = tmpParent;
    process.env.BENCH_KERNEL_PORT = String(port);
    process.env.BENCH_KERNEL_SECRET = "supervisor-test-secret";
    await supervisor.start();
    const state = await waiter();
    assert.equal(state.mode, "managed");
    assert.ok(state.pid, "child pid recorded");
    assert.equal(await supervisor.whenReady(), true, "health probe passes");
    assert.equal(process.env.BENCH_KERNEL_URL, `http://127.0.0.1:${port}`);

    // Real bench plugin host + express, same shape FACET uses.
    const root = fs.mkdtempSync(path.join(tmpParent, "host-"));
    host = createPluginHost({
      root,
      operator: () => "test",
      resolveUser: () => ({ email: "owner@local", name: "Owner", groups: ["users"], isAdmin: true }),
    });
    await host.open();
    host.install({ source: PACK_DIR });
    const app = express();
    app.use(express.json());
    app.use(host.middleware());
    server = await listen(app);
    const res = await fetch(`${server.origin}/bench/kernel/whoami`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.url, "/whoami");
    assert.equal(body.authMode, "facet");
    assert.equal(body.email, "owner@local");
    assert.equal(body.groups, "users");
    assert.equal(body.secretMatches, true);

    const pid = state.pid;
    await supervisor.stop();
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, { timeoutMs: 4000 });
  } finally {
    await server?.close();
    await host?.close();
    await supervisor.stop();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  async function waiter() {
    // start() spawns synchronously; poll status for a non-empty pid just in case.
    return waitFor(() => (supervisor.status().pid ? supervisor.status() : null));
  }
});

test("managed kernel restarts after an unexpected exit", async () => {
  const port = await freePort();
  const env = {
    BENCH_KERNEL_CMD: `"${process.execPath}" "${FAKE_KERNEL}"`,
    BENCH_KERNEL_CWD: tmpParent,
    BENCH_KERNEL_PORT: String(port),
    BENCH_KERNEL_SECRET: "restart-secret",
    BENCH_KERNEL_RESTART_LIMIT: "2",
  };
  const supervisor = createBenchKernelSupervisor({ env });
  try {
    const started = await supervisor.start();
    assert.equal(started.mode, "managed");
    assert.equal(await supervisor.whenReady(), true);
    const firstPid = supervisor.status().pid;
    // The supervisor runs the command in its own process group (detached shell).
    // On POSIX, killing only the group leader can leave the child Node process
    // holding the port, making the restart fail with EADDRINUSE on Linux; kill
    // the whole group to simulate the managed kernel actually exiting.
    if (process.platform === "win32") process.kill(firstPid, "SIGKILL");
    else process.kill(-firstPid, "SIGKILL");
    await waitFor(() => supervisor.status().restarts >= 1 && supervisor.status().pid && supervisor.status().pid !== firstPid, {
      timeoutMs: 6000,
    });
    assert.equal(await supervisor.whenReady(), true, "restarted child becomes healthy");
    assert.equal(env.BENCH_KERNEL_URL, `http://127.0.0.1:${port}`);
  } finally {
    await supervisor.stop();
  }
});
