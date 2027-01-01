// ── Windows native Job Object backend (story us-wxr-child-isolation-enforced) ─
//
// Node-side client + per-child guard for agent-runner/win-job-object.ps1. The
// PowerShell process is only the FFI host (Add-Type C# P/Invoke into
// kernel32.dll); the boundary itself is a real Win32 Job Object:
//
//   CreateJobObjectW
//   + SetInformationJobObject(JobObjectExtendedLimitInformation:
//       JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY |
//       JOB_OBJECT_LIMIT_PROCESS_MEMORY)
//   + SetInformationJobObject(JobObjectCpuRateControlInformation:
//       ENABLE | HARD_CAP, CpuRate = cpuPercent * 100)
//   + AssignProcessToJobObject(job, child process)
//   + a completion port that pushes JOB_OBJECT_MSG_* memory-limit / exit
//     notifications back as JSON lines.
//
// Closing the job handle (dispose / normal stop / restart / host death / stdin
// EOF) triggers the kernel's KILL_ON_JOB_CLOSE path, terminating the entire
// process tree — grandchildren included. One host process owns one job handle,
// so a failure of one child's host can never touch a sibling child.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WIN_JOB_OBJECT_SCRIPT = path.join(HERE, "win-job-object.ps1");
export const DEFAULT_JOB_HOST_TIMEOUT_MS = 20_000;

export function winJobHostCommand({ command, args } = {}) {
  const exe = typeof command === "string" && command.trim()
    ? command.trim()
    : (process.env.AGENT_RUNNER_POWERSHELL || "powershell.exe");
  const argv = Array.isArray(args) && args.length
    ? args.map(String)
    : ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", WIN_JOB_OBJECT_SCRIPT];
  return { command: exe, args: argv };
}

function hostError(reason, code = reason, extra = {}) {
  return Object.assign(new Error(reason), { code, ...extra });
}

export class WinJobObjectHost {
  constructor({ command, args, env = process.env, spawnImpl = spawn, timeoutMs = DEFAULT_JOB_HOST_TIMEOUT_MS } = {}) {
    const cmd = winJobHostCommand({ command, args });
    this.command = cmd.command;
    this.args = cmd.args;
    this.env = env;
    this.spawnImpl = spawnImpl;
    this.timeoutMs = Math.max(100, Number(timeoutMs) || DEFAULT_JOB_HOST_TIMEOUT_MS);
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Set();
    this.readyInfo = null;
    this.readyPromise = null;
    this.resolveReady = null;
    this.rejectReady = null;
    this.exited = false;
    this.exitInfo = null;
    this.lastError = null;
    this.stderr = "";
  }

  start() {
    if (this.child) return this;
    let child;
    try {
      child = this.spawnImpl(this.command, this.args, {
        env: this.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      this.lastError = err;
      this.exited = true;
      this.readyPromise = Promise.reject(err);
      this.readyPromise.catch(() => {});
      return this;
    }
    this.child = child;
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.readyPromise.catch(() => {});
    child.on("error", (err) => {
      this.lastError = err;
      this.exited = true;
      this.#failReady(err);
      this.#rejectAllPending(err);
    });
    child.stderr?.on?.("data", (chunk) => {
      this.stderr = (this.stderr + String(chunk)).slice(-2000);
    });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => this.#onLine(line));
    child.on("exit", (code, signal) => {
      this.exited = true;
      this.exitInfo = { code, signal };
      const reason = this.lastError?.code || `job_host_exited:${code ?? signal ?? "unknown"}`;
      const err = hostError(reason, this.lastError?.code || "job_host_exited", { hostStderr: this.stderr.slice(-500) });
      this.#failReady(err);
      this.#rejectAllPending(err);
      this.#emit({ event: "host_exit", code, signal });
    });
    return this;
  }

  #failReady(err) {
    if (!this.readyInfo && this.rejectReady) {
      try { this.rejectReady(err); } catch { /* ignore */ }
      this.rejectReady = null;
    }
  }

  #rejectAllPending(err) {
    for (const [id, p] of this.pending) {
      this.pending.delete(id);
      try { p.reject(err); } catch { /* ignore */ }
    }
  }

  #emit(ev) {
    for (const fn of [...this.eventHandlers]) {
      try { fn(ev); } catch { /* observability must never break serving */ }
    }
  }

  #onLine(line) {
    const text = String(line ?? "").trim();
    if (!text) return;
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    if (msg.event === "ready") {
      this.readyInfo = msg;
      const resolve = this.resolveReady;
      this.resolveReady = null;
      this.rejectReady = null;
      resolve?.(msg);
      return;
    }
    if (msg.event) {
      this.#emit(msg);
      return;
    }
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      p.resolve(msg);
    }
  }

  onEvent(fn) {
    if (typeof fn !== "function") return () => {};
    this.eventHandlers.add(fn);
    return () => this.eventHandlers.delete(fn);
  }

  waitReady(timeoutMs = this.timeoutMs) {
    if (this.readyInfo) return Promise.resolve(this.readyInfo);
    if (!this.readyPromise) return Promise.reject(hostError("job_host_not_started", "job_host_not_started"));
    if (this.exited) {
      return Promise.reject(hostError(this.lastError?.code || "job_host_exited", this.lastError?.code || "job_host_exited", { hostStderr: this.stderr.slice(-500) }));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { this.child?.kill(); } catch { /* ignore */ }
        reject(hostError("job_host_ready_timeout", "job_host_ready_timeout", { hostStderr: this.stderr.slice(-500) }));
      }, Math.max(100, Number(timeoutMs) || this.timeoutMs));
      timer.unref?.();
      this.readyPromise.then(
        (info) => { if (settled) return; settled = true; clearTimeout(timer); resolve(info); },
        (err) => { if (settled) return; settled = true; clearTimeout(timer); reject(err); },
      );
    });
  }

  request(payload, timeoutMs = this.timeoutMs) {
    if (!this.child || this.exited) {
      return Promise.reject(hostError(this.lastError?.code || "job_host_not_running", this.lastError?.code || "job_host_not_running"));
    }
    const id = this.nextId++;
    const msg = { ...payload, id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(hostError(`job_host_timeout:${msg.op}`, "job_host_timeout"));
      }, Math.max(100, Number(timeoutMs) || this.timeoutMs));
      timer.unref?.();
      this.pending.set(id, {
        resolve: (res) => { clearTimeout(timer); resolve(res); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      try {
        this.child.stdin.write(`${JSON.stringify(msg)}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  arm({ pid, memoryMb, cpuPercent }) {
    return this.request({ op: "arm", pid, memoryMb, cpuPercent });
  }

  query() {
    return this.request({ op: "query" });
  }

  terminate() {
    return this.request({ op: "terminate" }, Math.min(this.timeoutMs, 5000));
  }

  async close(timeoutMs = 1500) {
    if (!this.child || this.exited) {
      this.dispose();
      return { ok: true, closed: true, already_exited: true };
    }
    try {
      return await this.request({ op: "close" }, timeoutMs);
    } catch (err) {
      return { ok: false, reason: err?.message || String(err) };
    } finally {
      this.dispose();
    }
  }

  dispose() {
    try { this.child?.kill(); } catch { /* already gone */ }
  }
}

export class WinJobObjectGuard {
  constructor({ host, pid, plan, arm = null, onBreach, onGone = null }) {
    this.host = host;
    this.pid = pid;
    this.plan = plan;
    this.arm = arm;
    this.onBreach = onBreach;
    this.onGone = onGone;
    this.done = false;
    this.unsubscribe = host.onEvent((ev) => this.#onEvent(ev));
  }

  start() {
    return this;
  }

  #onEvent(ev) {
    if (this.done || !ev) return;
    if (ev.event === "memory_limit") {
      if (ev.job_id != null && this.arm?.job_id != null && Number(ev.job_id) !== Number(this.arm.job_id)) return;
      this.#breach({
        resource: "memory",
        action: "terminated_by_job",
        kernel_enforced: true,
        job_object: true,
        limit_mb: this.plan.memoryMb,
        notification: ev.kind || "MEMORY_LIMIT",
        notified_pid: ev.pid ?? null,
      });
      return;
    }
    if (ev.event === "active_process_zero") {
      if (ev.job_id != null && this.arm?.job_id != null && Number(ev.job_id) !== Number(this.arm.job_id)) return;
      this.done = true;
      this.unsubscribe?.();
      this.onGone?.();
      this.host.dispose();
    }
  }

  #breach(info) {
    if (this.done) return;
    this.done = true;
    this.unsubscribe?.();
    // TerminateJobObject kills every process in the job (the whole tree).
    try {
      const pending = this.host.terminate();
      if (pending && typeof pending.then === "function") {
        pending.then(() => this.host.dispose(), () => this.host.dispose());
      } else {
        this.host.dispose();
      }
    } catch { try { this.host.dispose(); } catch { /* ignore */ } }
    this.onBreach(info);
  }

  dispose() {
    if (this.done) {
      try { this.host.dispose(); } catch { /* ignore */ }
      return;
    }
    this.done = true;
    this.unsubscribe?.();
    // Closing the sole Job Object handle is the kernel KILL_ON_JOB_CLOSE path:
    // every process still in the job (child + grandchildren) is terminated.
    try {
      const pending = this.host.close();
      pending?.catch?.(() => {});
    } catch {
      try { this.host.dispose(); } catch { /* ignore */ }
    }
  }
}
