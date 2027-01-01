// ── Per-child resource isolation (story us-wxr-child-isolation) ─────────────
//
// A1: two children on the same runner, one sustains over-memory → only that
//     child is terminated and an event is recorded; the sibling keeps serving.
// A2: default config (isolation off) → spawn spec/env/args untouched, no
//     guard/timer/cgroup armed, telemetry carries isolation=off.
//
// The A1/A2 cases drive real child processes through ChildManager /
// AgentChild with real RSS/CPU sampling and real SIGKILL — not payload mocks.
// The cgroup-v2 case uses a temp fixture directory to verify the exact files
// written and the memory.events oom_kill detection path without needing root
// cgroup delegation on the test host.
//
// Run: node --test agent-runner/test/child-isolation.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ChildManager } from "../manager.js";
import {
  AgentChild,
  normalizeChildIsolation,
  parsePsCpuTime,
  sampleChildRssBytes,
  sampleChildCpuMs,
} from "../child.js";
import { resolveChildIsolationPolicy, agentKeyFor } from "../compose.js";
import { loadConfig } from "../config.js";
import { composeDescriptor } from "../../lib/agent-serving.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quietLog = { log() {}, warn() {}, error() {} };

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

async function waitFor(predicate, timeoutMs = 8000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function makeEntry(agentId) {
  const descriptor = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: { id: agentId, name: agentId, persona: "p", serving: { protocol: "a2a" } },
    skillPaths: [],
  });
  return { path: `/packs/p/${agentId}`, name: agentId, metadata: descriptor };
}

// A real child process behind the minimal adapter surface AgentChild uses.
function makeRealAdapter(script, onExit = null) {
  let proc = null;
  let ready = false;
  let exited = false;
  const adapter = {
    name: "test-real-process",
    get ready() { return ready; },
    get activeTurns() { return 0; },
    get budgetKilled() { return false; },
    get procPid() { return proc?.pid ?? null; },
    pid() { return proc?.pid ?? null; },
    async start() {
      proc = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "ignore", "ignore"] });
      exited = false;
      proc.once("exit", () => {
        exited = true;
        ready = false;
        try { onExit?.(); } catch { /* test hook */ }
      });
      await sleep(50);
      ready = true;
    },
    async turn(_sessionId, text) {
      return { text: `ok:${text}`, usage: null };
    },
    async stop() {
      ready = false;
      const p = proc;
      if (!p || exited) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch { /* gone */ } resolve(); }, 1500);
        p.once("exit", () => { clearTimeout(timer); resolve(); });
        try { p.kill("SIGTERM"); } catch { clearTimeout(timer); resolve(); }
      });
    },
  };
  return adapter;
}

function makeStubHostRegistry({ scriptsByKey, adapters, captured }) {
  return {
    names: () => ["dsh"],
    hosts: () => true,
    kindOf: () => "dsh",
    canonicalName: (n) => n,
    resolveName: (n) => n,
    create: (_name, opts) => {
      captured.push({ key: opts.key, spawnSpec: opts.spawnSpec });
      const adapter = makeRealAdapter(scriptsByKey.get(opts.key) ?? "setInterval(()=>{},1000);", opts.onExit);
      adapters.set(opts.key, adapter);
      return adapter;
    },
  };
}

test("A1: 同 runner 两个 child，一个持续超内存 → 只终止超限 child 并记事件，另一个继续服务", async () => {
  const homeRoot = mkdtempSync(path.join(tmpdir(), "child-iso-a1-"));
  const events = [];
  const adapters = new Map();
  const captured = [];
  const scripts = new Map();
  const runaway = makeEntry("runaway");
  const healthy = makeEntry("healthy");
  const runawayKey = agentKeyFor(runaway);
  const healthyKey = agentKeyFor(healthy);
  // Hold the runaway's allocation for 3s, then allocate 32MB/100ms: the pause
  // gives both acquires (and the guard assertions) time to finish even on a
  // busy CI host — previously the breach could land while the healthy sibling
  // was still spawning and `onGone` had already nulled childA.isolationGuard.
  // Once it starts, 128MB is breached in ~0.4s (well inside the 10s waitFor).
  scripts.set(runawayKey, "setTimeout(()=>{const chunks=[];setInterval(()=>{chunks.push(Buffer.alloc(64*1024*1024,1));},100);},2000);setInterval(()=>{},1000);");
  scripts.set(healthyKey, "setInterval(()=>{},1000);");
  const manager = new ChildManager({
    config: {
      homeRoot,
      cwd: tmpdir(),
      maxChildren: 4,
      turnTimeoutMs: 30_000,
      childIsolation: true,
      childIsolationBackend: "portable",
      childIsolationMemoryMb: 128,
      childIsolationCpuPercent: 100,
      childIsolationPollMs: 40,
    },
    registryClient: {},
    harnessRegistry: makeStubHostRegistry({ scriptsByKey: scripts, adapters, captured }),
    clientFactory: () => () => null,
    events: (ev) => events.push(ev),
    log: quietLog,
  });
  const pids = [];
  try {
    const childA = await manager.acquire(runaway);
    const pidA = childA.pid;
    pids.push(pidA);
    assert.ok(Number.isFinite(pidA) && pidA > 0, "runaway child exposed a real pid");
    assert.equal(childA.isolationBackend, "portable");
    // Assert A's guard before spawning the healthy sibling: spawning can take
    // hundreds of ms on CI, and if the runaway breaches in that window `onGone`
    // nulls the guard (the armed telemetry event still proves it was armed).
    assert.ok(childA.isolationGuard, "runaway child armed its own guard");

    const childB = await manager.acquire(healthy);
    const pidB = childB.pid;
    pids.push(pidB);
    assert.ok(Number.isFinite(pidB) && pidB > 0, "healthy child exposed a real pid");
    assert.equal(childB.isolationBackend, "portable");
    assert.ok(childB.isolationGuard, "healthy child armed its own guard");
    // Both children report armed telemetry through the runner's event sink.
    const armed = events.filter((e) => e.kind === "child_isolation");
    assert.ok(armed.some((e) => e.agent === runaway.path && e.payload.isolation === "portable" && e.payload.armed === true));
    assert.ok(armed.some((e) => e.agent === healthy.path && e.payload.isolation === "portable" && e.payload.armed === true));

    await waitFor(
      () => events.some((e) => e.kind === "child_resource_exceeded" && e.agent === runaway.path),
      30_000,
      "runaway child resource_exceeded event",
    );

    const breaches = events.filter((e) => e.kind === "child_resource_exceeded");
    assert.equal(breaches.length, 1, `exactly one breach event, got ${JSON.stringify(breaches)}`);
    assert.equal(breaches[0].agent, runaway.path);
    assert.equal(breaches[0].payload.resource, "memory");
    assert.equal(breaches[0].payload.isolation, "portable");
    assert.equal(breaches[0].payload.limit_mb, 128);
    assert.equal(breaches[0].payload.action, "terminated");
    assert.ok(breaches[0].payload.rss_mb >= 129, "event carries the sampled RSS above the ceiling");

    // Only the over-limit child died and left the resident set. SIGKILL is
    // asynchronous: the breach event records the decision before the kernel
    // has necessarily reaped the child, so wait for the process to disappear.
    await waitFor(() => !pidAlive(pidA), 3000, "over-limit child exits after SIGKILL");
    assert.equal(pidAlive(pidA), false, "over-limit process is dead");
    assert.equal(manager.children.has(runawayKey), false, "over-limit child evicted from the runner's map");
    // The sibling is untouched: same child instance, same live pid, still serves.
    assert.equal(manager.children.get(healthyKey), childB, "healthy child still resident (same instance)");
    assert.equal(pidAlive(pidB), true, "healthy process is still alive");
    assert.equal(childB.isolationKilled, false);
    assert.equal(events.some((e) => e.kind === "child_resource_exceeded" && e.agent === healthy.path), false);

    const out = await manager.turn(healthy, "s-healthy", "still here");
    assert.equal(out.text, "ok:still here", "healthy sibling keeps serving turns");
    assert.equal(manager.children.get(healthyKey), childB, "serving the sibling did not respawn or replace it");
    assert.equal(pidAlive(pidB), true);
  } finally {
    await manager.stopAll().catch(() => {});
    for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } }
    rmSync(homeRoot, { recursive: true, force: true });
  }
});

test("A2: 默认配置未启用隔离 → 行为逐字节一致，事件标注 isolation=off", async () => {
  const cfg = loadConfig({});
  assert.equal(cfg.childIsolation, false, "isolation is off by default");
  const offPlan = resolveChildIsolationPolicy(cfg);
  assert.deepEqual(offPlan, { enabled: false, isolation: "off" });
  assert.deepEqual(normalizeChildIsolation(offPlan), { enabled: false, isolation: "off" });

  // AgentChild path: no guard/timer/cgroup created, spawnSpec is untouched,
  // the child serves normally, and the only isolation telemetry is the off marker.
  const spawnSpec = {
    profile: "platform",
    patchPaths: [],
    cwd: "/srv/app",
    env: { PATH: "/usr/bin", KEEP: "1" },
    provider: "test-provider",
    model: "test-model",
    presetId: null,
  };
  const before = JSON.stringify(spawnSpec);
  const childEvents = [];
  const adapter = makeRealAdapter("setInterval(()=>{},1000);");
  const child = new AgentChild({
    key: "packs-p-solo",
    spawnSpec,
    adapter,
    isolation: offPlan,
    onIsolationEvent: (ev) => childEvents.push(ev),
    log: quietLog,
  });
  try {
    await child.start();
    assert.equal(JSON.stringify(spawnSpec), before, "spawn spec is byte-identical with isolation off");
    assert.equal(child.isolationGuard, null, "no guard/timer armed when isolation is off");
    assert.equal(child.isolationBackend, "off");
    assert.equal(child.isolationKilled, false);
    assert.ok(pidAlive(child.pid), "child process runs normally");
    const out = await child.turn("s1", "hi");
    assert.equal(out.text, "ok:hi");
    assert.deepEqual(childEvents, [{ kind: "child_isolation", payload: { isolation: "off", enabled: false } }]);
  } finally {
    await child.stop().catch(() => {});
  }
  assert.equal(pidAlive(adapter.procPid), false, "stop still terminates the child");

  // Runner path: default config emits isolation=off per child and does not
  // alter the dsh spawn spec's key set or env.
  const homeRoot = mkdtempSync(path.join(tmpdir(), "child-iso-a2-"));
  const events = [];
  const adapters = new Map();
  const captured = [];
  const entry = makeEntry("solo-off");
  const key = agentKeyFor(entry);
  const manager = new ChildManager({
    config: { homeRoot, cwd: tmpdir(), maxChildren: 4, turnTimeoutMs: 30_000 },
    registryClient: {},
    harnessRegistry: makeStubHostRegistry({ scriptsByKey: new Map([[key, "setInterval(()=>{},1000);"]]), adapters, captured }),
    clientFactory: () => () => null,
    events: (ev) => events.push(ev),
    log: quietLog,
  });
  try {
    const live = await manager.acquire(entry);
    assert.equal(live.isolationGuard, null);
    const iso = events.filter((e) => e.kind === "child_isolation");
    assert.equal(iso.length, 1, "one isolation marker per spawned child");
    assert.deepEqual(iso[0], {
      kind: "child_isolation",
      agent: entry.path,
      payload: { child: key, isolation: "off", enabled: false },
    });
    const spec = captured[0].spawnSpec;
    assert.deepEqual(Object.keys(spec), ["profile", "patchPaths", "cwd", "env", "provider", "model", "presetId", "version"]);
    assert.equal(spec.isolation, undefined);
    assert.equal(Object.keys(spec.env).some((k) => k.startsWith("AGENT_RUNNER_CHILD_ISOLATION")), false);
  } finally {
    await manager.stopAll().catch(() => {});
    rmSync(homeRoot, { recursive: true, force: true });
  }
});

test("config/env knobs enable isolation without changing the default", () => {
  const cfg = loadConfig({
    AGENT_RUNNER_CHILD_ISOLATION: "1",
    AGENT_RUNNER_CHILD_ISOLATION_MEMORY_MB: "64",
    AGENT_RUNNER_CHILD_ISOLATION_CPU_PERCENT: "50",
    AGENT_RUNNER_CHILD_ISOLATION_POLL_MS: "25",
    AGENT_RUNNER_CHILD_ISOLATION_BACKEND: "portable",
  });
  assert.equal(cfg.childIsolation, true);
  const plan = resolveChildIsolationPolicy(cfg);
  assert.equal(plan.enabled, true);
  assert.equal(plan.memoryMb, 64);
  assert.equal(plan.cpuPercent, 50);
  assert.equal(plan.pollMs, 25);
  assert.equal(plan.backend, "portable");
  assert.equal(normalizeChildIsolation(plan, { platform: "darwin" }).isolation, "portable");
  assert.equal(normalizeChildIsolation({ ...plan, backend: "auto" }, { platform: "linux" }).isolation, "cgroup-v2");
  assert.equal(normalizeChildIsolation({ ...plan, backend: "auto" }, { platform: "win32" }).isolation, "job-object");
  assert.equal(normalizeChildIsolation({ ...plan, backend: "job-object" }, { platform: "linux" }).isolation, "job-object");
  assert.equal(resolveChildIsolationPolicy({ childIsolation: true, childIsolationBackend: "job-object" }).backend, "job-object");
  assert.equal(resolveChildIsolationPolicy({ childIsolation: true, childIsolationBackend: "bogus" }).backend, "auto");
});

test("cgroup-v2 backend: writes memory.max/cpu.max/cgroup.procs and detects oom_kill", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "child-iso-cgroup-"));
  writeFileSync(path.join(root, "cgroup.controllers"), "cpu memory pids\n");
  const events = [];
  const adapter = makeRealAdapter("setInterval(()=>{},1000);");
  const child = new AgentChild({
    key: "packs/p/analyst",
    spawnSpec: { env: {} },
    adapter,
    isolation: { enabled: true, backend: "cgroup-v2", cgroupRoot: root, memoryMb: 96, cpuPercent: 50, pollMs: 20 },
    onIsolationEvent: (ev) => events.push(ev),
    log: quietLog,
  });
  try {
    await child.start();
    const pid = child.pid;
    const cgroupDir = path.join(root, "agent-runner", `packs-p-analyst-${pid}`);
    assert.ok(existsSync(cgroupDir), "per-child cgroup directory created");
    assert.equal(readFileSync(path.join(cgroupDir, "memory.max"), "utf8"), `${96 * 1048576}\n`);
    assert.equal(readFileSync(path.join(cgroupDir, "memory.oom.group"), "utf8"), "1\n");
    assert.equal(readFileSync(path.join(cgroupDir, "cpu.max"), "utf8"), "50000 100000\n");
    assert.equal(readFileSync(path.join(cgroupDir, "cgroup.procs"), "utf8"), `${pid}\n`);
    const armed = events.find((e) => e.kind === "child_isolation");
    assert.equal(armed.payload.isolation, "cgroup-v2");
    assert.equal(armed.payload.armed, true);
    assert.equal(armed.payload.kernel_enforced, true);
    assert.equal(armed.payload.oom_group, true);
    assert.equal(armed.payload.cgroup, cgroupDir);
    // Simulate the kernel OOM counter advancing inside the child's cgroup.
    writeFileSync(path.join(cgroupDir, "memory.events"), "low 0\nhigh 0\nmax 1\noom 1\noom_kill 1\noom_group_kill 0\n");
    await waitFor(() => events.some((e) => e.kind === "child_resource_exceeded" && e.payload.isolation === "cgroup-v2"), 3000, "cgroup oom event");
    const ev = events.find((e) => e.kind === "child_resource_exceeded");
    assert.equal(ev.payload.resource, "memory");
    assert.equal(ev.payload.action, "terminated_by_kernel");
    assert.equal(ev.payload.kernel_enforced, true);
    assert.equal(ev.payload.oom_kill, 1);
    assert.equal(ev.payload.cgroup, cgroupDir);
    assert.equal(ev.payload.limit_mb, 96);
    await waitFor(() => !pidAlive(pid), 3000, "child process termination");
  } finally {
    await child.stop().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});

test("cgroup-v2 unavailable degrades to the portable per-child watchdog", async () => {
  const missingRoot = path.join(tmpdir(), `child-iso-missing-${process.pid}-${Date.now()}`);
  const events = [];
  const adapter = makeRealAdapter("const chunks=[];setInterval(()=>{chunks.push(Buffer.alloc(32*1024*1024,1));},20);setInterval(()=>{},1000);");
  const child = new AgentChild({
    key: "packs/p/degraded",
    spawnSpec: { env: {} },
    adapter,
    isolation: { enabled: true, backend: "cgroup-v2", cgroupRoot: missingRoot, memoryMb: 128, cpuPercent: 100, pollMs: 40 },
    onIsolationEvent: (ev) => events.push(ev),
    log: quietLog,
  });
  try {
    await child.start();
    const armed = events.find((e) => e.kind === "child_isolation");
    assert.equal(armed.payload.isolation, "portable");
    assert.equal(armed.payload.degraded, true);
    assert.equal(armed.payload.requested_isolation, "cgroup-v2");
    assert.equal(armed.payload.armed, true);
    await waitFor(() => events.some((e) => e.kind === "child_resource_exceeded"), 8000, "degraded portable breach");
    const breach = events.find((e) => e.kind === "child_resource_exceeded");
    assert.equal(breach.payload.isolation, "portable");
    assert.equal(breach.payload.resource, "memory");
    await waitFor(() => !pidAlive(child.pid), 3000, "child killed by degraded watchdog");
  } finally {
    await child.stop().catch(() => {});
  }
});

test("portable watchdog enforces the CPU ceiling on a sustained busy child", async () => {
  const events = [];
  const adapter = makeRealAdapter("for(;;){}");
  const child = new AgentChild({
    key: "packs/p/cpu-burner",
    spawnSpec: { env: {} },
    adapter,
    isolation: { enabled: true, backend: "portable", memoryMb: 512, cpuPercent: 25, pollMs: 80 },
    onIsolationEvent: (ev) => events.push(ev),
    log: quietLog,
  });
  try {
    await child.start();
    const pid = child.pid;
    await waitFor(() => events.some((e) => e.kind === "child_resource_exceeded"), 8000, "cpu breach");
    const breach = events.find((e) => e.kind === "child_resource_exceeded");
    assert.equal(breach.payload.resource, "cpu");
    assert.equal(breach.payload.action, "terminated");
    assert.equal(breach.payload.limit_cpu_percent, 25);
    assert.ok(breach.payload.cpu_percent > 25, "sampled CPU percent is above the ceiling");
    await waitFor(() => !pidAlive(pid), 3000, "cpu-burning child terminated");
  } finally {
    await child.stop().catch(() => {});
  }
});

test("portable sampler helpers parse ps CPU time and read live RSS/CPU", async () => {
  assert.equal(parsePsCpuTime("0:00.01"), 10);
  assert.equal(parsePsCpuTime("1:02.50"), 62_500);
  assert.equal(parsePsCpuTime("1-00:00:01"), 86_401_000);
  assert.equal(parsePsCpuTime(""), null);
  const adapter = makeRealAdapter("setInterval(()=>{},1000);");
  const child = new AgentChild({ key: "packs/p/sample", spawnSpec: { env: {} }, adapter, isolation: { enabled: false }, log: quietLog });
  await child.start();
  try {
    assert.ok(sampleChildRssBytes(child.pid) > 0);
    assert.ok(Number.isFinite(sampleChildCpuMs(child.pid)));
  } finally {
    await child.stop().catch(() => {});
  }
});