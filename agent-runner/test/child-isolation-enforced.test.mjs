// ── Enforced child isolation (story us-wxr-child-isolation-enforced) ─────────
//
// A1 (Windows native Job Object): win32 isolation resolves to the job-object
//     backend; the PowerShell/C# host uses CreateJobObjectW +
//     SetInformationJobObject (KILL_ON_JOB_CLOSE | JOB_MEMORY|PROCESS_MEMORY +
//     CPU rate hard cap) + AssignProcessToJobObject + TerminateJobObject;
//     AgentChild arms it per child, records configuration on child_isolation
//     events, reports kernel notifications as child_resource_exceeded with
//     kernel_enforced:true, and degrades to portable with an explicit reason
//     when the host/arm refuses. On a real Windows host the same test closes a
//     real Job Object and proves a child + its grandchild both die, and drives
//     a real memory limit notification.
//
// A2 (Linux cgroup v2, kernel-enforced): delegated hosts get one cgroup per
//     child with memory.oom.group=1; a child + grandchild crossing memory.max
//     are killed by the kernel (event: terminated_by_kernel, kernel_enforced)
//     while a sibling child on the same runner stays alive and keeps serving.
//     Without cgroup delegation the child degrades to portable and the event
//     says degraded:true + requested_isolation + reason.
//
// The fake job host fixture exercises the client/guard protocol on every
// platform; the kernel paths run for real when the host provides them (real
// Windows Job Object on win32, writable delegated cgroup v2 on Linux).

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AgentChild, normalizeChildIsolation, armCgroupV2, removeCgroupTree } from "../child.js";
import { WIN_JOB_OBJECT_SCRIPT } from "../win-job-object.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_JOB_HOST = path.join(HERE, "fixtures", "fake-win-job-host.mjs");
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

function readOps(logPath) {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

// Minimal real child process behind the adapter surface AgentChild needs.
function makeRealAdapter(script) {
  let proc = null;
  let ready = false;
  let exited = false;
  return {
    name: "test-real-process",
    get ready() { return ready; },
    get activeTurns() { return 0; },
    get budgetKilled() { return false; },
    get procPid() { return proc?.pid ?? null; },
    pid() { return proc?.pid ?? null; },
    async start() {
      proc = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "ignore", "ignore"] });
      exited = false;
      proc.once("exit", () => { exited = true; ready = false; });
      await sleep(60);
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
}

// Script for a child that spawns a grandchild only after the test writes the
// trigger file (i.e. after the child's isolation boundary was armed). The
// grandchild pid is written to grandchildPidFile.
function grandchildScript({ triggerFile, grandchildPidFile, allocate = false }) {
  const allocator = allocate
    ? "const chunks=[];setInterval(()=>{chunks.push(Buffer.alloc(32*1024*1024,1));},25);"
    : "";
  return `
    const fs = require("node:fs");
    const { spawn } = require("node:child_process");
    let spawned = false;
    const timer = setInterval(() => {
      if (spawned || !fs.existsSync(${JSON.stringify(triggerFile)})) return;
      spawned = true;
      clearInterval(timer);
      const g = spawn(process.execPath, ["-e", "setInterval(()=>{},1000);"], { stdio: "ignore" });
      fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(g.pid));
      ${allocator}
    }, 15);
    setInterval(() => {}, 1000);
  `;
}

test("A1: Windows 原生 Job Object 后端——配置映射/内核 API/宿主协议/降级原因可断言，真机验证进程树随 Job 关闭终止与内存上限通知", async (t) => {
  // 1. Platform resolution: win32 + auto → job-object.
  assert.equal(normalizeChildIsolation({ enabled: true }, { platform: "win32" }).isolation, "job-object");
  assert.equal(normalizeChildIsolation({ enabled: true, backend: "auto" }, { platform: "win32" }).isolation, "job-object");
  assert.equal(normalizeChildIsolation({ enabled: true, backend: "job-object" }, { platform: "linux" }).isolation, "job-object");
  assert.equal(normalizeChildIsolation({ enabled: true, backend: "cgroup-v2" }, { platform: "win32" }).isolation, "cgroup-v2");
  assert.equal(normalizeChildIsolation({ enabled: false }, { platform: "win32" }).isolation, "off");
  const winPlan = normalizeChildIsolation({ enabled: true, memoryMb: 96, cpuPercent: 25, pollMs: 80 }, { platform: "win32" });
  assert.equal(winPlan.isolation, "job-object");
  assert.equal(winPlan.memoryMb, 96);
  assert.equal(winPlan.cpuPercent, 25);

  // 2. Native surface exists in the PowerShell/C# host (real P/Invoke, not a stub).
  const ps1 = readFileSync(WIN_JOB_OBJECT_SCRIPT, "utf8");
  for (const needle of [
    "CreateJobObjectW",
    "SetInformationJobObject",
    "AssignProcessToJobObject",
    "TerminateJobObject",
    "CloseHandle",
    "JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE",
    "JOB_OBJECT_LIMIT_JOB_MEMORY",
    "JOB_OBJECT_LIMIT_PROCESS_MEMORY",
    "JobObjectCpuRateControlInformation",
    "JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO",
    "JOB_OBJECT_MSG_JOB_MEMORY_LIMIT",
  ]) {
    assert.ok(ps1.includes(needle), `win-job-object.ps1 must contain ${needle}`);
  }

  const tmpRoot = mkdtempSync(path.join(tmpdir(), "child-iso-enforced-a1-"));
  try {
    // 3. Fake host (protocol-level, every platform): arm records native Job Object config.
    const breachLog = path.join(tmpRoot, "breach-ops.jsonl");
    const breachEvents = [];
    const breachAdapter = makeRealAdapter("setInterval(()=>{},1000);");
    const breachChild = new AgentChild({
      key: "packs/p/job-breach",
      spawnSpec: { env: {} },
      adapter: breachAdapter,
      isolation: {
        enabled: true,
        backend: "job-object",
        memoryMb: 64,
        cpuPercent: 25,
        pollMs: 9000,
        jobHostCommand: process.execPath,
        jobHostArgs: [FAKE_JOB_HOST],
        jobHostEnv: { ...process.env, FAKE_JOB_LOG: breachLog, FAKE_JOB_MEMORY_LIMIT_MS: "120" },
        jobHostTimeoutMs: 5000,
      },
      onIsolationEvent: (ev) => breachEvents.push(ev),
      log: quietLog,
    });
    try {
      await breachChild.start();
      assert.equal(breachChild.isolationBackend, "job-object");
      assert.ok(breachChild.isolationGuard, "job-object guard armed");
      const armed = breachEvents.find((e) => e.kind === "child_isolation");
      assert.ok(armed, "child_isolation event emitted");
      assert.equal(armed.payload.isolation, "job-object");
      assert.equal(armed.payload.armed, true);
      assert.equal(armed.payload.native, true);
      assert.equal(armed.payload.kill_on_job_close, true);
      assert.equal(armed.payload.job_assigned, true);
      assert.equal(armed.payload.job_id, 1);
      assert.deepEqual(armed.payload.limit_flags, ["KILL_ON_JOB_CLOSE", "JOB_MEMORY", "PROCESS_MEMORY"]);
      assert.deepEqual(armed.payload.cpu_rate_control, { enabled: true, hard_cap: true, cpu_rate: 2500 });
      assert.equal(armed.payload.memory_mb, 64);
      assert.equal(armed.payload.cpu_percent, 25);
      const armOp = readOps(breachLog).find((o) => o.op === "arm");
      assert.ok(armOp, "host received arm request");
      assert.equal(armOp.pid, breachChild.pid);
      assert.equal(armOp.memoryMb, 64);
      assert.equal(armOp.cpuPercent, 25);

      await waitFor(
        () => breachEvents.some((e) => e.kind === "child_resource_exceeded"),
        5000,
        "job object memory_limit breach event",
      );
      const breach = breachEvents.find((e) => e.kind === "child_resource_exceeded");
      assert.equal(breach.payload.isolation, "job-object");
      assert.equal(breach.payload.resource, "memory");
      assert.equal(breach.payload.action, "terminated_by_job");
      assert.equal(breach.payload.kernel_enforced, true);
      assert.equal(breach.payload.job_object, true);
      assert.equal(breach.payload.notification, "JOB_MEMORY_LIMIT");
      assert.equal(breach.payload.limit_mb, 64);
      assert.equal(breach.payload.notified_pid, breachChild.pid);
      assert.equal(breachChild.isolationKilled, true);
      await waitFor(() => !pidAlive(breachChild.pid), 4000, "breached child dead");
      await waitFor(() => readOps(breachLog).some((o) => o.op === "terminate"), 3000, "terminate op sent to host");
    } finally {
      await breachChild.stop().catch(() => {});
    }

    // 4. Normal stop closes the Job Object (KILL_ON_JOB_CLOSE path) in the protocol.
    const closeLog = path.join(tmpRoot, "close-ops.jsonl");
    const closeEvents = [];
    const closeAdapter = makeRealAdapter("setInterval(()=>{},1000);");
    const closeChild = new AgentChild({
      key: "packs/p/job-close",
      spawnSpec: { env: {} },
      adapter: closeAdapter,
      isolation: {
        enabled: true,
        backend: "job-object",
        memoryMb: 64,
        cpuPercent: 25,
        pollMs: 9000,
        jobHostCommand: process.execPath,
        jobHostArgs: [FAKE_JOB_HOST],
        jobHostEnv: { ...process.env, FAKE_JOB_LOG: closeLog },
        jobHostTimeoutMs: 5000,
      },
      onIsolationEvent: (ev) => closeEvents.push(ev),
      log: quietLog,
    });
    await closeChild.start();
    assert.equal(closeChild.isolationBackend, "job-object");
    const closePid = closeChild.pid;
    await closeChild.stop();
    await waitFor(() => !pidAlive(closePid), 4000, "child stopped");
    await waitFor(() => readOps(closeLog).some((o) => o.op === "close"), 3000, "close op sent on stop");

    // 5. Arm refusal → portable with the host's exact reason.
    const refuseLog = path.join(tmpRoot, "refuse-ops.jsonl");
    const refuseEvents = [];
    const refuseAdapter = makeRealAdapter("setInterval(()=>{},1000);");
    const refuseChild = new AgentChild({
      key: "packs/p/job-refused",
      spawnSpec: { env: {} },
      adapter: refuseAdapter,
      isolation: {
        enabled: true,
        backend: "job-object",
        memoryMb: 512,
        cpuPercent: 100,
        pollMs: 5000,
        jobHostCommand: process.execPath,
        jobHostArgs: [FAKE_JOB_HOST],
        jobHostEnv: { ...process.env, FAKE_JOB_LOG: refuseLog, FAKE_JOB_ARM_ERROR: "access_denied_test" },
        jobHostTimeoutMs: 5000,
      },
      onIsolationEvent: (ev) => refuseEvents.push(ev),
      log: quietLog,
    });
    try {
      await refuseChild.start();
      assert.equal(refuseChild.isolationBackend, "portable", "refused job-object degrades to portable");
      const armed = refuseEvents.find((e) => e.kind === "child_isolation");
      assert.equal(armed.payload.isolation, "portable");
      assert.equal(armed.payload.armed, true);
      assert.equal(armed.payload.degraded, true);
      assert.equal(armed.payload.requested_isolation, "job-object");
      assert.equal(armed.payload.reason, "access_denied_test");
      assert.ok(readOps(refuseLog).some((o) => o.op === "arm"), "arm was attempted before degrading");
    } finally {
      await refuseChild.stop().catch(() => {});
    }

    // 6. Host binary missing (ENOENT) → portable with reason ENOENT.
    const missingEvents = [];
    const missingAdapter = makeRealAdapter("setInterval(()=>{},1000);");
    const missingChild = new AgentChild({
      key: "packs/p/job-missing",
      spawnSpec: { env: {} },
      adapter: missingAdapter,
      isolation: {
        enabled: true,
        backend: "job-object",
        memoryMb: 512,
        cpuPercent: 100,
        pollMs: 5000,
        jobHostCommand: "definitely-missing-pwsh-binary-pkt015",
        jobHostArgs: ["-NoProfile"],
        jobHostTimeoutMs: 3000,
      },
      onIsolationEvent: (ev) => missingEvents.push(ev),
      log: quietLog,
    });
    try {
      await missingChild.start();
      assert.equal(missingChild.isolationBackend, "portable", "missing host degrades to portable");
      const armed = missingEvents.find((e) => e.kind === "child_isolation");
      assert.equal(armed.payload.isolation, "portable");
      assert.equal(armed.payload.degraded, true);
      assert.equal(armed.payload.requested_isolation, "job-object");
      assert.equal(armed.payload.armed, true);
      assert.ok(armed.payload.reason, "degrade reason recorded");
      assert.ok(
        /ENOENT|spawn|job_host/i.test(String(armed.payload.reason)),
        `expected spawn/ENOENT reason, got ${armed.payload.reason}`,
      );
    } finally {
      await missingChild.stop().catch(() => {});
    }

    // 7. Real Windows kernel checks (only on win32): close a real Job Object
    //    kills child + grandchild; a real memory limit fires a kernel event.
    if (process.platform !== "win32") {
      t.diagnostic(`real Windows Job Object checks skipped on ${process.platform}; run this file on a Windows host to exercise them`);
      return;
    }

    // 7a. Grandchild lives inside the job; closing the job handle kills both.
    const winDir = mkdtempSync(path.join(tmpdir(), "child-iso-win-native-"));
    const triggerFile = path.join(winDir, "spawn-grandchild.trigger");
    const grandPidFile = path.join(winDir, "grandchild.pid");
    const treeEvents = [];
    const treeAdapter = makeRealAdapter(grandchildScript({
      triggerFile,
      grandchildPidFile: grandPidFile,
    }));
    const treeChild = new AgentChild({
      key: "packs/p/win-tree",
      spawnSpec: { env: {} },
      adapter: treeAdapter,
      isolation: {
        enabled: true,
        backend: "job-object",
        memoryMb: 512,
        cpuPercent: 100,
        pollMs: 9000,
        jobHostTimeoutMs: 20_000,
      },
      onIsolationEvent: (ev) => treeEvents.push(ev),
      log: quietLog,
    });
    let grandPid = null;
    try {
      await treeChild.start();
      assert.equal(treeChild.isolationBackend, "job-object", "real Windows Job Object armed");
      const armed = treeEvents.find((e) => e.kind === "child_isolation");
      assert.equal(armed.payload.isolation, "job-object");
      assert.equal(armed.payload.armed, true);
      assert.equal(armed.payload.native, true);
      assert.equal(armed.payload.kill_on_job_close, true);
      assert.equal(armed.payload.job_assigned, true);
      assert.ok(armed.payload.limit_flags.includes("KILL_ON_JOB_CLOSE"));
      assert.equal(armed.payload.cpu_rate_control?.hard_cap, true);
      assert.ok(pidAlive(treeChild.pid), "child alive after arming");

      writeFileSync(triggerFile, "go\n");
      await waitFor(() => existsSync(grandPidFile) && Number(readFileSync(grandPidFile, "utf8").trim()) > 0, 5000, "grandchild pid written");
      grandPid = Number(readFileSync(grandPidFile, "utf8").trim());
      assert.ok(pidAlive(grandPid), "grandchild alive after spawn");
      assert.ok(pidAlive(treeChild.pid), "child alive with grandchild running");

      await treeChild.stop();
      await waitFor(() => !pidAlive(treeChild.pid) && !pidAlive(grandPid), 8000, "job close kills child and grandchild");
      t.diagnostic(`real Windows Job Object tree kill: child_pid=${treeChild.pid} grandchild_pid=${grandPid} job_id=${armed.payload.job_id} limit_flags=${armed.payload.limit_flags.join("+")} kill_on_job_close=true`);
    } finally {
      await treeChild.stop().catch(() => {});
      if (grandPid && pidAlive(grandPid)) { try { process.kill(grandPid, "SIGKILL"); } catch { /* gone */ } }
      rmSync(winDir, { recursive: true, force: true });
    }

    // 7b. Real memory ceiling → kernel memory-limit notification + kill.
    // The child starts allocating only after the test writes the trigger file,
    // i.e. after the Job Object (with its memory limit) is already armed.
    const memTrigger = path.join(tmpRoot, "win-mem.trigger");
    const memEvents = [];
    const memScript = `
      const fs = require("node:fs");
      const chunks = [];
      const t = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(memTrigger)})) return;
        clearInterval(t);
        setInterval(() => { chunks.push(Buffer.alloc(8 * 1024 * 1024, 1)); }, 20);
      }, 15);
      setInterval(() => {}, 1000);
    `;
    const memAdapter = makeRealAdapter(memScript);
    const memChild = new AgentChild({
      key: "packs/p/win-mem",
      spawnSpec: { env: {} },
      adapter: memAdapter,
      isolation: {
        enabled: true,
        backend: "job-object",
        memoryMb: 64,
        cpuPercent: 100,
        pollMs: 9000,
        jobHostTimeoutMs: 20_000,
      },
      onIsolationEvent: (ev) => memEvents.push(ev),
      log: quietLog,
    });
    try {
      await memChild.start();
      assert.equal(memChild.isolationBackend, "job-object");
      assert.ok(memChild.isolationGuard, "job guard armed for memory limit test");
      writeFileSync(memTrigger, "go\n");
      await waitFor(
        () => memEvents.some((e) => e.kind === "child_resource_exceeded"),
        20_000,
        "real Windows JOB_MEMORY_LIMIT event",
      );
      const breach = memEvents.find((e) => e.kind === "child_resource_exceeded");
      assert.equal(breach.payload.isolation, "job-object");
      assert.equal(breach.payload.resource, "memory");
      assert.equal(breach.payload.action, "terminated_by_job");
      assert.equal(breach.payload.kernel_enforced, true);
      assert.equal(breach.payload.job_object, true);
      assert.equal(breach.payload.limit_mb, 64);
      assert.ok(
        ["JOB_MEMORY_LIMIT", "PROCESS_MEMORY_LIMIT"].includes(breach.payload.notification),
        `kernel notification must name a memory limit, got ${breach.payload.notification}`,
      );
      const memPid = memChild.pid;
      await waitFor(() => !pidAlive(memPid), 8000, "memory-limited Windows child dead");
      t.diagnostic(`real Windows Job Object memory limit: pid=${memPid} notification=${breach.payload.notification} kernel_enforced=${breach.payload.kernel_enforced} action=${breach.payload.action} limit_mb=${breach.payload.limit_mb}`);
    } finally {
      await memChild.stop().catch(() => {});
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// Detect a writable delegated cgroup v2 root (real Linux host). Returns
// {root, cleanup} or {skipReason}.
function prepareDelegatedCgroupRoot() {
  if (process.platform !== "linux") return { skipReason: `requires Linux cgroup v2 (platform=${process.platform})` };
  try {
    const controllers = readFileSync("/sys/fs/cgroup/cgroup.controllers", "utf8");
    if (!/\bmemory\b/.test(controllers) || !/\bcpu\b/.test(controllers)) {
      return { skipReason: "/sys/fs/cgroup lacks memory/cpu controllers (cgroup v2 not delegated)" };
    }
    let subtree = "";
    try { subtree = readFileSync("/sys/fs/cgroup/cgroup.subtree_control", "utf8"); } catch { /* may not exist */ }
    for (const c of ["memory", "cpu"]) {
      if (!new RegExp(`\\b${c}\\b`).test(subtree)) {
        try { writeFileSync("/sys/fs/cgroup/cgroup.subtree_control", `+${c}\n`); } catch { /* read-only mount */ }
      }
    }
    subtree = readFileSync("/sys/fs/cgroup/cgroup.subtree_control", "utf8");
    if (!/\bmemory\b/.test(subtree) || !/\bcpu\b/.test(subtree)) {
      return { skipReason: "/sys/fs/cgroup/cgroup.subtree_control does not delegate memory+cpu (no cgroup delegation)" };
    }
    const root = `/sys/fs/cgroup/agent-runner-e2e-${process.pid}-${Date.now()}`;
    mkdirSync(root);
    const rootControllers = readFileSync(path.join(root, "cgroup.controllers"), "utf8");
    if (!/\bmemory\b/.test(rootControllers) || !/\bcpu\b/.test(rootControllers)) {
      removeCgroupTree(root);
      return { skipReason: "new cgroup does not expose memory+cpu controllers" };
    }
    return { root, cleanup: () => removeCgroupTree(root) };
  } catch (e) {
    return { skipReason: `cannot delegate cgroup v2: ${e?.code || e?.message || e}` };
  }
}

test("A2: Linux cgroup v2 内核级隔离——memory.oom.group 只杀超限 child+孙进程、兄弟 child 继续服务、事件带内核标记；无委派降级 portable 标 degraded", async (t) => {
  // 1. Deterministic degradation path: missing /sys/fs/cgroup fixture root.
  const missingRoot = path.join(tmpdir(), `child-iso-enforced-missing-${process.pid}-${Date.now()}`);
  assert.deepEqual(armCgroupV2({ cgroupRoot: missingRoot, childKey: "x", pid: process.pid, memoryMb: 64, cpuPercent: 50 }), {
    ok: false,
    reason: "cgroup_v2_not_mounted",
  });
  const noMemControllers = mkdtempSync(path.join(tmpdir(), "child-iso-no-mem-"));
  try {
    writeFileSync(path.join(noMemControllers, "cgroup.controllers"), "pids\n");
    assert.deepEqual(armCgroupV2({ cgroupRoot: noMemControllers, childKey: "x", pid: process.pid, memoryMb: 64, cpuPercent: 50 }), {
      ok: false,
      reason: "memory_controller_unavailable",
    });
  } finally {
    rmSync(noMemControllers, { recursive: true, force: true });
  }

  const degradeEvents = [];
  const degradeAdapter = makeRealAdapter("setInterval(()=>{},1000);");
  const degradeChild = new AgentChild({
    key: "packs/p/cgroup-degraded",
    spawnSpec: { env: {} },
    adapter: degradeAdapter,
    isolation: {
      enabled: true,
      backend: "cgroup-v2",
      cgroupRoot: missingRoot,
      memoryMb: 512,
      cpuPercent: 100,
      pollMs: 5000,
    },
    onIsolationEvent: (ev) => degradeEvents.push(ev),
    log: quietLog,
  });
  try {
    await degradeChild.start();
    assert.equal(degradeChild.isolationBackend, "portable", "no cgroup delegation degrades to portable");
    const armed = degradeEvents.find((e) => e.kind === "child_isolation");
    assert.equal(armed.payload.isolation, "portable");
    assert.equal(armed.payload.armed, true);
    assert.equal(armed.payload.degraded, true);
    assert.equal(armed.payload.requested_isolation, "cgroup-v2");
    assert.equal(armed.payload.reason, "cgroup_v2_not_mounted");
    assert.ok(pidAlive(degradeChild.pid), "degraded child still runs under portable watchdog");
  } finally {
    await degradeChild.stop().catch(() => {});
  }

  // 2. Real kernel-enforced cgroup v2 test on a delegated Linux host.
  const prepared = prepareDelegatedCgroupRoot();
  if (prepared.skipReason) {
    t.diagnostic(`real cgroup v2 kernel checks skipped: ${prepared.skipReason}`);
    return;
  }
  const root = prepared.root;
  const workDir = mkdtempSync(path.join(tmpdir(), "child-iso-cgroup-real-"));
  const triggerFile = path.join(workDir, "spawn-grandchild.trigger");
  const grandPidFile = path.join(workDir, "grandchild.pid");
  const events = [];
  const runawayEvents = [];
  const healthyEvents = [];
  const runawayAdapter = makeRealAdapter(grandchildScript({
    triggerFile,
    grandchildPidFile: grandPidFile,
    allocate: true,
  }));
  const healthyAdapter = makeRealAdapter("setInterval(()=>{},1000);");
  const isolation = {
    enabled: true,
    backend: "cgroup-v2",
    cgroupRoot: root,
    memoryMb: 128,
    cpuPercent: 100,
    pollMs: 40,
  };
  const runaway = new AgentChild({
    key: "packs/p/runaway",
    spawnSpec: { env: {} },
    adapter: runawayAdapter,
    isolation,
    onIsolationEvent: (ev) => { runawayEvents.push(ev); events.push({ agent: "runaway", ...ev }); },
    log: quietLog,
  });
  const healthy = new AgentChild({
    key: "packs/p/healthy",
    spawnSpec: { env: {} },
    adapter: healthyAdapter,
    isolation,
    onIsolationEvent: (ev) => { healthyEvents.push(ev); events.push({ agent: "healthy", ...ev }); },
    log: quietLog,
  });
  let grandPid = null;
  try {
    await runaway.start();
    await healthy.start();
    assert.equal(runaway.isolationBackend, "cgroup-v2", "runaway armed on real cgroup v2");
    assert.equal(healthy.isolationBackend, "cgroup-v2", "healthy armed on real cgroup v2");
    assert.ok(runaway.isolationGuard && healthy.isolationGuard, "both children hold independent cgroup guards");

    const runawayCgroup = path.join(root, "agent-runner", `packs-p-runaway-${runaway.pid}`);
    const healthyCgroup = path.join(root, "agent-runner", `packs-p-healthy-${healthy.pid}`);
    assert.ok(existsSync(runawayCgroup), "runaway per-child cgroup exists");
    assert.ok(existsSync(healthyCgroup), "healthy per-child cgroup exists");
    assert.notEqual(runawayCgroup, healthyCgroup, "each child owns a separate cgroup");
    for (const [label, child, cgroupDir] of [["runaway", runaway, runawayCgroup], ["healthy", healthy, healthyCgroup]]) {
      assert.equal(readFileSync(path.join(cgroupDir, "memory.oom.group"), "utf8"), "1\n", `${label} memory.oom.group=1`);
      const procs = readFileSync(path.join(cgroupDir, "cgroup.procs"), "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
      assert.ok(procs.includes(child.pid), `${label} cgroup.procs contains child pid ${child.pid}`);
      assert.equal(readFileSync(path.join(cgroupDir, "memory.max"), "utf8"), `${128 * 1048576}\n`);
    }
    const isolatedEvent = events.find((e) => e.agent === "runaway" && e.kind === "child_isolation");
    assert.equal(isolatedEvent.payload.isolation, "cgroup-v2");
    assert.equal(isolatedEvent.payload.armed, true);
    assert.equal(isolatedEvent.payload.kernel_enforced, true);
    assert.equal(isolatedEvent.payload.oom_group, true);
    assert.equal(isolatedEvent.payload.cgroup, runawayCgroup);

    // Spawn the grandchild AFTER arm so it inherits the child's cgroup.
    writeFileSync(triggerFile, "go\n");
    await waitFor(() => existsSync(grandPidFile) && Number(readFileSync(grandPidFile, "utf8").trim()) > 0, 5000, "grandchild pid written");
    grandPid = Number(readFileSync(grandPidFile, "utf8").trim());
    assert.ok(pidAlive(grandPid), "grandchild alive");
    await waitFor(() => {
      try {
        const procs = readFileSync(path.join(runawayCgroup, "cgroup.procs"), "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
        return procs.includes(grandPid);
      } catch { return false; }
    }, 3000, "grandchild pid appears in the runaway cgroup");
    const hasOomGroupCounter = /\boom_group_kill\b/.test(readFileSync(path.join(runawayCgroup, "memory.events"), "utf8"));

    // Sibling serves before the breach.
    const before = await healthy.turn("s-before", "ping");
    assert.equal(before.text, "ok:ping");

    await waitFor(
      () => events.some((e) => e.agent === "runaway" && e.kind === "child_resource_exceeded"),
      15_000,
      "kernel OOM breach event for runaway",
    );
    const breach = events.find((e) => e.agent === "runaway" && e.kind === "child_resource_exceeded");
    assert.equal(breach.payload.isolation, "cgroup-v2");
    assert.equal(breach.payload.resource, "memory");
    assert.equal(breach.payload.action, "terminated_by_kernel");
    assert.equal(breach.payload.kernel_enforced, true);
    assert.equal(breach.payload.limit_mb, 128);
    assert.equal(breach.payload.pid, runaway.pid);
    assert.equal(breach.payload.cgroup, runawayCgroup);
    assert.ok(breach.payload.oom_kill >= 1, `kernel oom_kill counter advanced, got ${breach.payload.oom_kill}`);
    if (hasOomGroupCounter) {
      assert.ok(breach.payload.oom_group_kill >= 1, `memory.oom.group killed the whole cgroup, got oom_group_kill=${breach.payload.oom_group_kill}`);
    }

    await waitFor(() => !pidAlive(runaway.pid) && !pidAlive(grandPid), 8000, "kernel killed runaway child and grandchild");
    assert.equal(runaway.isolationKilled, true, "runaway marked killed by isolation");

    // Only the over-limit tree died; the sibling child keeps serving.
    const breaches = events.filter((e) => e.kind === "child_resource_exceeded");
    assert.equal(breaches.length, 1, `exactly one breach event, got ${JSON.stringify(breaches)}`);
    assert.equal(healthy.isolationKilled, false);
    assert.equal(healthy.isolationGuard?.done, false, "healthy sibling guard stays armed");
    assert.ok(pidAlive(healthy.pid), "healthy sibling process still alive");
    assert.ok(existsSync(healthyCgroup), "healthy sibling cgroup untouched");
    const healthyProcs = readFileSync(path.join(healthyCgroup, "cgroup.procs"), "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
    assert.ok(healthyProcs.includes(healthy.pid), "healthy sibling still in its own cgroup");
    const after = await healthy.turn("s-after", "still here");
    assert.equal(after.text, "ok:still here", "healthy sibling keeps serving turns");
    assert.equal(healthy.isolationKilled, false);
    assert.equal(events.some((e) => e.agent === "healthy" && e.kind === "child_resource_exceeded"), false);
    t.diagnostic(`real cgroup v2 kernel run: root=${root} runaway_pid=${runaway.pid} grandchild_pid=${grandPid} healthy_pid=${healthy.pid} oom_kill=${breach.payload.oom_kill} oom_group_kill=${breach.payload.oom_group_kill} hasOomGroupCounter=${hasOomGroupCounter} action=${breach.payload.action} kernel_enforced=${breach.payload.kernel_enforced}`);
  } finally {
    await runaway.stop().catch(() => {});
    await healthy.stop().catch(() => {});
    if (grandPid && pidAlive(grandPid)) { try { process.kill(grandPid, "SIGKILL"); } catch { /* gone */ } }
    rmSync(workDir, { recursive: true, force: true });
    prepared.cleanup?.();
  }
});
