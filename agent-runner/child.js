// ── One deployed role's runtime child (add-a2a-agent-serving 4.2/4.4) ───────
//
// The manager-facing lifecycle shell for one runtime process: readiness,
// draining, active-turn counting, budget-kill marking, warm-zone timestamps.
// The PROTOCOL face — stdio JSON-RPC spawn/initialize, the notification pump,
// per-session collectors, the live delta lane, wire session namespacing and
// persona/model parking — lives in the harness adapter behind this shell
// (add-harness-adapter D2: agent-runner/harness/dsh.js is the dsh
// implementation; the shell itself is harness-neutral).
//
// `clientFactory` is injectable so unit tests drive a fake harness; the
// default factory is the real spawn (initialize retries the adapter-
// registration race exactly like DshBridge).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DshHarnessAdapter } from "./harness/dsh.js";
import { platformCredentialKeysIn } from "../lib/platform-credential-keys.js";
import { WinJobObjectGuard, WinJobObjectHost, DEFAULT_JOB_HOST_TIMEOUT_MS } from "./win-job-object.js";

let nextNonce = 0;
export function sessionKeyFor(contextId) {
  // dsh session ids become filesystem paths inside DSH_HOME — keep them
  // boring. Deterministic per contextId so a conversation continues across
  // child restarts (resume-by-id) within the same home.
  const slug = String(contextId || `ephemeral-${Date.now()}-${nextNonce++}`)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `srv-${slug || "ctx"}`;
}

// The environment a spawned child may see (add-agent-notifications D2): the
// runner's own, minus every platform machine credential (one shared list, see
// lib/platform-credential-keys.js). The token's only owner is the runner's
// process configuration; the child reaches notifications exclusively through the
// bridge, executed host-side. Stripped here — where the spawn spec is BUILT — so
// the spec, not just the wire, is credential-free. Since fix-cross-tenant-
// machine-credential-exposure 1.2 this covers the whole machine-token family,
// not just the relay pair.
export function scrubbedChildEnv(env = process.env) {
  const out = { ...env };
  for (const key of platformCredentialKeysIn(out)) delete out[key];
  return out;
}

// ── Per-child resource boundary (story us-wxr-child-isolation) ──────────────
//
// Every child gets its OWN ceiling and its OWN enforcement handle. Exceeding a
// ceiling must never touch a sibling child: the cgroup/watcher is keyed by the
// child's pid, and the kill path signals only that pid (plus the adapter's own
// cleanup). The default plan is OFF (`isolation:"off"`) — arming is opt-in
// through runner config, and when off no sampler/timer/cgroup is created, so
// spawn spec/env/args stay byte-identical to the pre-isolation path.
//
// Backends:
//   - Linux cgroup v2: a dedicated `<root>/agent-runner/<child>-<pid>` cgroup
//     with `memory.max` + `cpu.max` + `memory.oom.group=1`; the kernel OOM-kills
//     the entire cgroup (child + descendants) on memory breach (cpu.max
//     throttles the cgroup). We watch `memory.events` oom_kill/oom_group_kill
//     deltas to record the event with kernel_enforced:true.
//   - Windows native Job Object (story us-wxr-child-isolation-enforced): one
//     Win32 Job per child (win-job-object.js + win-job-object.ps1) with
//     KILL_ON_JOB_CLOSE | JOB_MEMORY | PROCESS_MEMORY + a CPU rate hard cap;
//     closing the handle terminates the whole process tree (grandchildren
//     included). Job notifications drive child_resource_exceeded events.
//   - Portable watchdog (macOS / cgroup unavailable / Job Object unavailable):
//     per-child sampler of RSS + cumulative CPU time; crossing the memory
//     ceiling (or a sustained CPU > ceiling for 3 polls) terminates only that
//     pid and emits the same event shape. No shared state between children.

const ISOLATION_OFF = Object.freeze({ enabled: false, isolation: "off" });
const ISOLATION_BACKENDS = ["cgroup-v2", "portable", "job-object"];

export function normalizeChildIsolation(raw, { platform = process.platform } = {}) {
  if (!raw) return ISOLATION_OFF;
  const enabled = raw === true || raw.enabled === true
    || ["1", "true", "yes", "on", "enabled"].includes(String(raw.enabled ?? raw ?? "").trim().toLowerCase());
  if (!enabled) return ISOLATION_OFF;
  const positive = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
  const memoryMb = positive(raw.memoryMb, 1024);
  const cpuPercent = positive(raw.cpuPercent, 100);
  const pollMs = Math.max(10, positive(raw.pollMs, 500));
  const cgroupRoot = typeof raw.cgroupRoot === "string" && raw.cgroupRoot.trim() ? raw.cgroupRoot.trim() : "/sys/fs/cgroup";
  const requested = String(raw.backend ?? raw.isolation ?? "").trim().toLowerCase();
  const isolation = ISOLATION_BACKENDS.includes(requested)
    ? requested
    : (platform === "linux" ? "cgroup-v2" : (platform === "win32" ? "job-object" : "portable"));
  const hostOverrides = {};
  if (typeof raw.jobHostCommand === "string" && raw.jobHostCommand.trim()) hostOverrides.jobHostCommand = raw.jobHostCommand.trim();
  if (Array.isArray(raw.jobHostArgs)) hostOverrides.jobHostArgs = raw.jobHostArgs.map(String);
  if (raw.jobHostEnv && typeof raw.jobHostEnv === "object") hostOverrides.jobHostEnv = raw.jobHostEnv;
  if (Number.isFinite(Number(raw.jobHostTimeoutMs)) && Number(raw.jobHostTimeoutMs) > 0) {
    hostOverrides.jobHostTimeoutMs = Math.max(100, Number(raw.jobHostTimeoutMs));
  }
  return Object.freeze({ enabled: true, isolation, memoryMb, cpuPercent, pollMs, cgroupRoot, platform, ...hostOverrides });
}

function pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

export function parsePsCpuTime(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const [dayPart, clockPart] = raw.includes("-") ? raw.split("-", 2) : [null, raw];
  const parts = clockPart.split(":").map((p) => Number(p));
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return null;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  if (dayPart != null) {
    const days = Number(dayPart);
    if (!Number.isFinite(days)) return null;
    seconds += days * 86400;
  }
  return Math.round(seconds * 1000);
}

export function sampleChildRssBytes(pid) {
  if (!pid || !Number.isFinite(pid)) return null;
  if (process.platform !== "win32") {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const m = /VmRSS:\s+(\d+)\s+kB/.exec(status);
      if (m) return Number(m[1]) * 1024;
    } catch { /* not Linux, or the process is gone */ }
  }
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid} -ErrorAction Stop).WorkingSet64`],
        { encoding: "utf8", timeout: 3000, windowsHide: true },
      );
      const n = Number(String(out).trim());
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch { return null; }
  }
  try {
    const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8", timeout: 3000 });
    const kb = Number(String(out).trim());
    return Number.isFinite(kb) && kb > 0 ? kb * 1024 : null;
  } catch { return null; }
}

export function sampleChildCpuMs(pid) {
  if (!pid || !Number.isFinite(pid)) return null;
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const utime = Number(rest[11]);
      const stime = Number(rest[12]);
      if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
      return ((utime + stime) * 1000) / 100;
    } catch { return null; }
  }
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `[math]::Round((Get-Process -Id ${pid} -ErrorAction Stop).TotalProcessorTime.TotalMilliseconds)`],
        { encoding: "utf8", timeout: 3000, windowsHide: true },
      );
      const n = Number(String(out).trim());
      return Number.isFinite(n) ? n : null;
    } catch { return null; }
  }
  try {
    const out = execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8", timeout: 3000 });
    return parsePsCpuTime(out);
  } catch { return null; }
}

// cgroupfs directories contain virtual files that cannot be unlinked; rmdir
// is the only way to remove a cgroup directory (once it has no processes).
// Temp-directory fixtures are normal filesystems, so try rm -rf first and
// fall back to a bottom-up rmdir for real cgroups.
export function removeCgroupTree(dir) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    if (ent.isDirectory()) removeCgroupTree(path.join(dir, ent.name));
  }
  try { rmSync(dir, { recursive: true, force: true }); } catch {
    try { rmdirSync(dir); } catch { /* busy or already gone */ }
  }
}

export function cgroupDirFor({ cgroupRoot, childKey, pid }) {
  const safe = String(childKey ?? "child").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "child";
  return path.join(cgroupRoot, "agent-runner", `${safe}-${pid}`);
}

export function readCgroupMemoryEvents(dir) {
  try {
    const raw = readFileSync(path.join(dir, "memory.events"), "utf8");
    const out = {};
    for (const line of raw.split("\n")) {
      const [name, value] = line.trim().split(/\s+/);
      if (!name) continue;
      const n = Number(value);
      if (Number.isFinite(n)) out[name] = n;
    }
    return out;
  } catch { return null; }
}

// Arm one child's cgroup v2 boundary. Any filesystem/permission refusal is
// returned as `{ok:false, reason}` (never thrown) so the caller can degrade to
// the portable watchdog without failing the child spawn.
export function armCgroupV2({ cgroupRoot, childKey = "child", pid, memoryMb, cpuPercent }) {
  if (!Number.isFinite(pid) || pid <= 0) return { ok: false, reason: "invalid_pid" };
  if (!cgroupRoot) return { ok: false, reason: "cgroup_root_missing" };
  let dir = null;
  try {
    const controllersPath = path.join(cgroupRoot, "cgroup.controllers");
    if (!existsSync(controllersPath)) return { ok: false, reason: "cgroup_v2_not_mounted" };
    const controllers = readFileSync(controllersPath, "utf8");
    if (!/\bmemory\b/.test(controllers)) return { ok: false, reason: "memory_controller_unavailable" };
    if (!/\bcpu\b/.test(controllers)) return { ok: false, reason: "cpu_controller_unavailable" };
    dir = cgroupDirFor({ cgroupRoot, childKey, pid });
    const runnerDir = path.dirname(dir);
    removeCgroupTree(dir);
    mkdirSync(runnerDir, { recursive: true });
    // Enable the controllers top-down on the root and on our per-runner
    // subtree BEFORE creating the leaf cgroup, so the leaf inherits memory/cpu
    // interface files. Both writes are best-effort and one controller per
    // write (a single write naming an unavailable controller would fail
    // atomically); the limit writes below are the real gate — any refusal
    // degrades to the portable watchdog.
    for (const parent of [cgroupRoot, runnerDir]) {
      for (const controller of ["memory", "cpu"]) {
        try { writeFileSync(path.join(parent, "cgroup.subtree_control"), `+${controller}\n`); } catch { /* pre-enabled or read-only */ }
      }
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "memory.max"), `${Math.round(memoryMb * 1_048_576)}\n`);
    // Kill the whole cgroup on OOM (child + every descendant it spawned), not
    // just one random victim; otherwise a grandchild could survive its parent.
    writeFileSync(path.join(dir, "memory.oom.group"), "1\n");
    // CPU ceiling as quota/period (100ms period): 100% == one full core.
    const period = 100_000;
    const quota = Math.max(1_000, Math.round((cpuPercent / 100) * period));
    writeFileSync(path.join(dir, "cpu.max"), `${quota} ${period}\n`);
    const initial = readCgroupMemoryEvents(dir) ?? {};
    writeFileSync(path.join(dir, "cgroup.procs"), `${pid}\n`);
    return {
      ok: true,
      dir,
      initialOomKills: Number(initial.oom_kill) || 0,
      initialOomGroupKills: Number(initial.oom_group_kill) || 0,
    };
  } catch (e) {
    if (dir) removeCgroupTree(dir);
    return { ok: false, reason: e?.code || e?.message || String(e) };
  }
}

class PortableIsolationGuard {
  constructor({ pid, plan, onBreach, onGone = null, now = () => Date.now(), readRss = sampleChildRssBytes, readCpu = sampleChildCpuMs, alive = pidAlive }) {
    this.pid = pid;
    this.memoryMb = plan.memoryMb;
    this.cpuPercent = plan.cpuPercent;
    this.pollMs = plan.pollMs;
    this.cpuSustainSamples = Math.max(1, plan.cpuSustainSamples ?? 3);
    this.onBreach = onBreach;
    this.onGone = onGone;
    this.now = now;
    this.readRss = readRss;
    this.readCpu = readCpu;
    this.alive = alive;
    this.timer = null;
    this.done = false;
    this.lastCpu = null;
    this.cpuStrikes = 0;
  }

  start() {
    if (this.timer || this.done) return;
    this.timer = setInterval(() => this.#sample(), this.pollMs);
    this.timer.unref?.();
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.done = true;
  }

  #sample() {
    if (this.done) return;
    try {
      if (!this.alive(this.pid)) {
        this.dispose();
        this.onGone?.();
        return;
      }
      const rss = this.readRss(this.pid);
      if (Number.isFinite(rss) && rss > this.memoryMb * 1_048_576) {
        this.#breach("memory", { rss_mb: Math.round(rss / 1_048_576), limit_mb: this.memoryMb });
        return;
      }
      const cpuMs = this.readCpu(this.pid);
      const t = this.now();
      if (Number.isFinite(cpuMs)) {
        if (this.lastCpu && cpuMs >= this.lastCpu.cpuMs) {
          const wallMs = t - this.lastCpu.t;
          const pct = wallMs > 0 ? ((cpuMs - this.lastCpu.cpuMs) / wallMs) * 100 : 0;
          if (pct > this.cpuPercent) this.cpuStrikes += 1;
          else this.cpuStrikes = 0;
          if (this.cpuStrikes >= this.cpuSustainSamples) {
            this.#breach("cpu", { cpu_percent: Math.round(pct), limit_cpu_percent: this.cpuPercent, samples: this.cpuStrikes });
            return;
          }
        }
        this.lastCpu = { t, cpuMs };
      } else {
        this.lastCpu = null;
        this.cpuStrikes = 0;
      }
    } catch { /* a sampling failure must never break the runner or sibling children */ }
  }

  #breach(resource, info) {
    if (this.done) return;
    this.done = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.onBreach({ resource, action: "terminated", ...info });
  }
}

class CgroupV2IsolationGuard {
  constructor({ pid, dir, initialOomKills = 0, initialOomGroupKills = 0, plan, onBreach, onGone = null }) {
    this.pid = pid;
    this.dir = dir;
    this.initialOomKills = initialOomKills;
    this.initialOomGroupKills = initialOomGroupKills;
    this.memoryMb = plan.memoryMb;
    this.pollMs = plan.pollMs;
    this.onBreach = onBreach;
    this.onGone = onGone;
    this.timer = null;
    this.done = false;
  }

  start() {
    if (this.timer || this.done) return;
    this.timer = setInterval(() => this.#sample(), this.pollMs);
    this.timer.unref?.();
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.done) return;
    this.done = true;
    removeCgroupTree(this.dir);
  }

  #sample() {
    if (this.done) return;
    try {
      const events = readCgroupMemoryEvents(this.dir);
      const oomKills = Number(events?.oom_kill) || 0;
      const oomGroupKills = Number(events?.oom_group_kill) || 0;
      if (oomKills > this.initialOomKills || oomGroupKills > this.initialOomGroupKills) {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        this.done = true;
        this.onBreach({
          resource: "memory",
          action: "terminated_by_kernel",
          kernel_enforced: true,
          limit_mb: this.memoryMb,
          oom_kill: oomKills,
          oom_group_kill: oomGroupKills,
          cgroup: this.dir,
        });
        removeCgroupTree(this.dir);
        return;
      }
      if (!pidAlive(this.pid)) {
        this.dispose();
        this.onGone?.();
      }
    } catch { /* never break the runner or sibling children */ }
  }
}

export class AgentChild {
  // `turnTimeoutMs` IS this child's effective turn budget (add-serving-budgets
  // D3: the descriptor's minutes, else the runner default); `budgetLabel` is
  // the human bound the over-budget error names ("20m").
  // `adapter` (add-harness-adapter): the harness adapter instance driving this
  // child's runtime — the default is the dsh adapter built from `spawnSpec` +
  // `clientFactory`, so every pre-existing call site keeps working unchanged.
  // `notifyHandler` (add-agent-notifications D1): the host-side executor for
  // this child's `botNotify/send` notifications — the manager supplies it with
  // the deployment's bound channel. Absent → the call is declined
  // not-configured, never silently dropped.
  // `podMembers` (add-dsh-pod-adapter): Map<agentKey, {presetId, provider,
  // model, turnTimeoutMs, budgetLabel}> — non-null marks a POD child hosting
  // several same-pack members in one process; turns then name their member and
  // run per-member budgets. `costFloorMb` is the warm-zone planning floor (a
  // pod counts once at the pod floor, not per member).
  constructor({ key, spawnSpec, turnTimeoutMs = 180_000, budgetLabel, clientFactory, log = console, notifyHandler, onExit = null, podMembers = null, costFloorMb = null, budgetCancelGraceMs = 10_000, adapter = null, isolation = null, onIsolationEvent = null, onIsolationTerminated = null }) {
    this.key = key;
    this.spawnSpec = spawnSpec; // { dshBin, profile, patchPaths, cwd, env, provider, model, presetId }
    this.isolation = normalizeChildIsolation(isolation);
    this.onIsolationEvent = typeof onIsolationEvent === "function" ? onIsolationEvent : null;
    this.onIsolationTerminated = typeof onIsolationTerminated === "function" ? onIsolationTerminated : null;
    this.isolationGuard = null;
    this.isolationKilled = false;
    this.isolationBackend = this.isolation.isolation;
    this.turnTimeoutMs = turnTimeoutMs;
    this.budgetLabel = budgetLabel ?? `${Math.max(1, Math.ceil(turnTimeoutMs / 60_000))}m`;
    this.log = log;
    this.podMembers = podMembers;
    this.costFloorMb = costFloorMb;
    this.version = spawnSpec.version ?? null;
    this.lastActivityAt = Date.now();
    this.spawnedAt = Date.now(); // warm-zone hysteresis anchor (manager)
    this.draining = false; // no NEW sessions/turns; in-flight ones finish
    // The harness adapter (dsh by default — a descriptor-declared harness
    // resolves to its own adapter at the spawn site, add-harness-adapter).
    // The dsh shape is constructed HERE from the classic arguments so every
    // pre-existing call site (manager solo/pod spawns, unit tests) is
    // byte-identical in behavior.
    this.adapter = adapter ?? new DshHarnessAdapter({
      key,
      spawnSpec,
      clientFactory,
      log,
      onNotify: notifyHandler ? (payload) => notifyHandler(payload) : null,
      onExit,
      podMembers,
      budgetCancelGraceMs,
      turnTimeoutMs,
      budgetLabel: this.budgetLabel,
    });
  }

  // ── Lifecycle/state surface the manager reads ──────────────────────────────

  get ready() {
    return this.adapter.ready === true;
  }

  get activeTurns() {
    return this.adapter.activeTurns ?? 0;
  }

  // Set when a turn settled by budget timeout (never reset: a killed child
  // is discarded — the manager removes it and the next touch re-spawns).
  get budgetKilled() {
    return this.adapter.budgetKilled === true;
  }

  // Best-effort process id for RSS sampling (the warm-zone budget).
  get pid() {
    return this.adapter.pid?.() ?? null;
  }

  get state() {
    if (this.draining) return "draining";
    return this.ready ? "serving" : "starting";
  }

  // Whether a session on this child has a turn in flight (the external-
  // context reap pass skips active sessions; add-wanxing-serving-api D10).
  // The adapter owns the wire-session bookkeeping, so the probe is delegated
  // (dsh: collector keys; other harnesses: their own session map).
  isActive(sessionKey) {
    return this.adapter.isActive?.(sessionKey) === true;
  }

  // Active turns for ONE member (pod health) — adapter-owned prefix scan.
  agentActiveTurns(agentKey) {
    return this.adapter.agentActiveTurns?.(agentKey) ?? this.activeTurns;
  }

  // The wire session id for one (member, session) pair — the dsh adapter's
  // namespace; other harnesses address sessions directly (their adapter
  // ignores agentKey). Exposed for tests and the reap's tail parsing.
  static wireSessionId(agentKey, sessionId) {
    return DshHarnessAdapter.wireSessionId(agentKey, sessionId);
  }

  #emitIsolation(kind, payload) {
    if (!this.onIsolationEvent) return;
    try { this.onIsolationEvent({ kind, payload }); } catch { /* observability must never break serving */ }
  }

  async #armIsolation() {
    const plan = this.isolation;
    if (!plan.enabled) {
      // A2: default path — no timer, no cgroup, no sampler; only the explicit
      // telemetry marker that the child is running without isolation.
      this.isolationBackend = "off";
      this.#emitIsolation("child_isolation", { isolation: "off", enabled: false });
      return;
    }
    const pid = this.pid;
    const hasPid = Number.isFinite(pid) && pid > 0;
    if (plan.isolation === "job-object") {
      await this.#armJobObject(plan, pid, hasPid);
      return;
    }
    if (plan.isolation === "cgroup-v2" && hasPid) {
      const arm = armCgroupV2({ cgroupRoot: plan.cgroupRoot, childKey: this.key, pid, memoryMb: plan.memoryMb, cpuPercent: plan.cpuPercent });
      if (arm.ok) {
        this.isolationBackend = "cgroup-v2";
        this.isolationGuard = new CgroupV2IsolationGuard({
          pid,
          dir: arm.dir,
          initialOomKills: arm.initialOomKills,
          initialOomGroupKills: arm.initialOomGroupKills,
          plan,
          onBreach: (info) => this.#onIsolationBreach("cgroup-v2", info),
          onGone: () => { this.isolationGuard = null; },
        });
        this.isolationGuard.start();
        this.#emitIsolation("child_isolation", {
          isolation: "cgroup-v2",
          enabled: true,
          armed: true,
          kernel_enforced: true,
          oom_group: true,
          memory_mb: plan.memoryMb,
          cpu_percent: plan.cpuPercent,
          pid,
          cgroup: arm.dir,
        });
        return;
      }
      // cgroup v2 requested but unavailable: degrade to the portable watchdog
      // for THIS child only, and say so in the event instead of pretending.
      this.log.warn?.(`[agent-runner:${this.key}] cgroup v2 unavailable (${arm.reason}) — falling back to portable per-child isolation`);
      this.#armPortable(plan, pid, hasPid, { requested_isolation: "cgroup-v2", degraded: true, reason: arm.reason });
      return;
    }
    this.#armPortable(plan, pid, hasPid, null);
  }

  // Native Windows Job Object backend (us-wxr-child-isolation-enforced A1):
  // one Win32 Job per child, KILL_ON_JOB_CLOSE + job/process memory limits +
  // CPU rate hard cap. Any spawn/protocol/arm refusal degrades to the portable
  // watchdog with the exact reason recorded on the child_isolation event.
  async #armJobObject(plan, pid, hasPid) {
    if (!hasPid) {
      this.isolationBackend = "job-object";
      this.#emitIsolation("child_isolation", {
        isolation: "job-object",
        enabled: true,
        armed: false,
        reason: "no-child-pid",
        memory_mb: plan.memoryMb,
        cpu_percent: plan.cpuPercent,
      });
      return;
    }
    let host = null;
    try {
      host = new WinJobObjectHost({
        command: plan.jobHostCommand,
        args: plan.jobHostArgs,
        env: plan.jobHostEnv || process.env,
        timeoutMs: plan.jobHostTimeoutMs || DEFAULT_JOB_HOST_TIMEOUT_MS,
      });
      host.start();
      await host.waitReady(plan.jobHostTimeoutMs || DEFAULT_JOB_HOST_TIMEOUT_MS);
      const arm = await host.arm({ pid, memoryMb: plan.memoryMb, cpuPercent: plan.cpuPercent });
      if (!arm || arm.ok !== true) {
        const reason = arm?.reason || "job_object_arm_failed";
        try { host.dispose(); } catch { /* ignore */ }
        this.log.warn?.(`[agent-runner:${this.key}] job object unavailable (${reason}) — falling back to portable per-child isolation`);
        this.#armPortable(plan, pid, hasPid, { requested_isolation: "job-object", degraded: true, reason });
        return;
      }
      this.isolationBackend = "job-object";
      this.isolationGuard = new WinJobObjectGuard({
        host,
        pid,
        plan,
        arm,
        onBreach: (info) => this.#onIsolationBreach("job-object", info),
        onGone: () => { this.isolationGuard = null; },
      });
      this.isolationGuard.start();
      this.#emitIsolation("child_isolation", {
        isolation: "job-object",
        enabled: true,
        armed: true,
        native: true,
        kill_on_job_close: arm.kill_on_job_close === true,
        job_assigned: arm.in_job === true,
        job_id: arm.job_id ?? null,
        limit_flags: Array.isArray(arm.limit_flags) ? arm.limit_flags : [],
        cpu_rate_control: arm.cpu_rate_control ?? null,
        memory_mb: plan.memoryMb,
        cpu_percent: plan.cpuPercent,
        pid,
      });
    } catch (e) {
      const reason = e?.code || e?.message || String(e);
      try { host?.dispose?.(); } catch { /* ignore */ }
      this.log.warn?.(`[agent-runner:${this.key}] job object unavailable (${reason}) — falling back to portable per-child isolation`);
      this.#armPortable(plan, pid, hasPid, { requested_isolation: "job-object", degraded: true, reason });
    }
  }

  #armPortable(plan, pid, hasPid, degraded) {
    if (!hasPid) {
      const declared = degraded ? "portable" : plan.isolation;
      this.isolationBackend = declared;
      this.#emitIsolation("child_isolation", {
        isolation: declared,
        enabled: true,
        armed: false,
        reason: degraded?.reason ?? "no-child-pid",
        memory_mb: plan.memoryMb,
        cpu_percent: plan.cpuPercent,
        ...(degraded ?? {}),
      });
      return;
    }
    this.isolationBackend = "portable";
    this.isolationGuard = new PortableIsolationGuard({
      pid,
      plan,
      onBreach: (info) => this.#onIsolationBreach("portable", info),
      onGone: () => { this.isolationGuard = null; },
    });
    this.isolationGuard.start();
    this.#emitIsolation("child_isolation", {
      isolation: "portable",
      enabled: true,
      armed: true,
      memory_mb: plan.memoryMb,
      cpu_percent: plan.cpuPercent,
      pid,
      ...(degraded ?? {}),
    });
  }

  #onIsolationBreach(backend, info) {
    if (this.isolationKilled) return;
    this.isolationKilled = true;
    this.isolationGuard = null;
    const pid = this.pid;
    this.#emitIsolation("child_resource_exceeded", {
      isolation: backend,
      ...info,
      ...(Number.isFinite(pid) ? { pid } : {}),
    });
    this.log.warn?.(`[agent-runner:${this.key}] isolation: ${info.resource} ceiling exceeded (${backend}) — terminating only this child (pid ${pid})`);
    try { if (Number.isFinite(pid) && pid > 0) process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
    try {
      const stopped = this.adapter.stop?.();
      if (stopped && typeof stopped.catch === "function") stopped.catch(() => {});
    } catch { /* best-effort cleanup */ }
    try { this.onIsolationTerminated?.(info); } catch { /* never break the runner */ }
  }

  #disarmIsolation() {
    const guard = this.isolationGuard;
    this.isolationGuard = null;
    try { guard?.dispose?.(); } catch { /* best-effort */ }
  }

  async start() {
    if (this.ready) return;
    await this.adapter.start();
    try { await this.#armIsolation(); } catch (e) {
      this.log.warn?.(`[agent-runner:${this.key}] isolation arm failed: ${e?.message || e}`);
    }
    return undefined;
  }

  // Run one turn through the adapter. Every exit path settles exactly once
  // (prompt rejection included), or the activeTurns counter leaks and a later
  // drain would wedge.
  async turn(sessionId, text, { onDelta, agentKey, onAsk, onEvent } = {}) {
    if (this.draining) {
      throw Object.assign(new Error("this agent is draining (upgrade or undeploy in progress)"), { code: -32000 });
    }
    this.lastActivityAt = Date.now();
    try {
      return await this.adapter.turn(sessionId, text, { onDelta, agentKey, onAsk, onEvent });
    } finally {
      this.lastActivityAt = Date.now();
    }
  }

  // The optional deep-control lane (dsh: the platform bridge's live methods).
  // A harness without one answers unsupportedCapability (adapter.js).
  async request(method, params) {
    return this.adapter.request(method, params);
  }

  // In-place rebuild (openspec: deferred-mcp-mount-after-ready): the deferred
  // MCP patch is DELIVERED by replacing the process — the same seam the cell
  // path's `bridge.restart()` uses when hot-swap is off. Only used right after
  // a successful start (no turns in flight), so it never interrupts serving.
  // A harness without the seam refuses loudly instead of pretending.
  async restart() {
    if (typeof this.adapter.restart !== "function") {
      throw Object.assign(
        new Error(`harness adapter '${this.adapter.name ?? "unknown"}' has no in-place rebuild seam`),
        { code: -32006, capability: "restart" },
      );
    }
    // The rebuilt process is a new pid: drop the old boundary before stopping
    // it (a normal restart must never look like a resource breach), then arm
    // the replacement after it is up.
    this.#disarmIsolation();
    const out = await this.adapter.restart();
    this.isolationKilled = false;
    try { await this.#armIsolation(); } catch (e) {
      this.log.warn?.(`[agent-runner:${this.key}] isolation re-arm failed: ${e?.message || e}`);
    }
    return out;
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  get idle() {
    return this.activeTurns === 0 && Date.now() - this.lastActivityAt >= 0;
  }

  // Drain: reject new turns now; resolve when in-flight turns finish or the
  // timeout elapses (spec: five minutes), then stop the child.
  async drainAndStop(timeoutMs) {
    this.draining = true;
    const deadline = Date.now() + timeoutMs;
    while (this.activeTurns > 0 && Date.now() < deadline) {
      await sleep(500);
    }
    await this.stop();
  }

  async stop() {
    this.#disarmIsolation();
    await this.adapter.stop();
  }
}
