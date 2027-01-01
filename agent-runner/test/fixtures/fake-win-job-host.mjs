#!/usr/bin/env node
// Fake win-job-object host for cross-platform tests of the Job Object client
// + guard (win-job-object.js) and AgentChild's job-object arm/breach/degrade
// paths. Speaks the exact line-delimited JSON protocol of
// agent-runner/win-job-object.ps1:
//
//   → {"event":"ready","native":true,"protocol":"win-job-object/1"}
//   ← {"id":1,"op":"arm","pid":123,"memoryMb":64,"cpuPercent":25}
//   → {"id":1,"ok":true,"job_id":1,"in_job":true,"kill_on_job_close":true,...}
//
// Behaviour switches (all optional environment variables):
//   FAKE_JOB_ARM_ERROR           arm responds {ok:false, reason:<value>}
//   FAKE_JOB_MEMORY_LIMIT_MS     after arm, emit a JOB_MEMORY_LIMIT event
//   FAKE_JOB_ACTIVE_ZERO_MS      after arm, emit active_process_zero
//   FAKE_JOB_EXIT_BEFORE_READY   exit(3) immediately without a ready line
//   FAKE_JOB_LOG                 append every received op as a JSON line
//
// This fixture never touches real processes: it only tests the client side;
// the kernel boundary itself is verified on a real Windows host by the
// win32-only native test in child-isolation-enforced.test.mjs.

import { appendFileSync } from "node:fs";
import readline from "node:readline";

const env = process.env;
const logPath = env.FAKE_JOB_LOG || "";
function log(entry) {
  if (!logPath) return;
  try { appendFileSync(logPath, `${JSON.stringify(entry)}\n`); } catch { /* ignore */ }
}
function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

if (env.FAKE_JOB_EXIT_BEFORE_READY === "1") {
  process.stderr.write("fake job host refused to start\n");
  process.exit(3);
}

log({ op: "__start", argv: process.argv.slice(2) });
send({ event: "ready", native: true, protocol: "win-job-object/1" });

let armInfo = null;
let nextJobId = 1;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const text = String(line ?? "").trim();
  if (!text) return;
  let msg;
  try { msg = JSON.parse(text); } catch { return; }
  const { id, op } = msg;
  log({ op, id, ...msg });
  if (op === "arm") {
    const armError = env.FAKE_JOB_ARM_ERROR;
    if (armError) {
      send({ id, ok: false, reason: armError });
      return;
    }
    const memoryMb = Number(msg.memoryMb) || 0;
    const cpuPercent = Number(msg.cpuPercent) || 0;
    const jobId = nextJobId++;
    armInfo = { jobId, pid: msg.pid, memoryMb, cpuPercent };
    send({
      id,
      ok: true,
      job_id: jobId,
      pid: msg.pid,
      in_job: true,
      kill_on_job_close: true,
      limit_flags: ["KILL_ON_JOB_CLOSE", "JOB_MEMORY", "PROCESS_MEMORY"],
      cpu_rate_control: { enabled: true, hard_cap: true, cpu_rate: Math.round(cpuPercent * 100) },
    });
    const limitMs = Number(env.FAKE_JOB_MEMORY_LIMIT_MS);
    if (Number.isFinite(limitMs) && limitMs >= 0) {
      const timer = setTimeout(() => {
        send({
          event: "memory_limit",
          job_id: jobId,
          message: 10,
          kind: "JOB_MEMORY_LIMIT",
          pid: msg.pid,
        });
      }, limitMs);
      timer.unref?.();
    }
    const zeroMs = Number(env.FAKE_JOB_ACTIVE_ZERO_MS);
    if (Number.isFinite(zeroMs) && zeroMs >= 0) {
      const timer = setTimeout(() => {
        send({ event: "active_process_zero", job_id: jobId, message: 9 });
      }, zeroMs);
      timer.unref?.();
    }
    return;
  }
  if (op === "query") {
    send({
      id,
      ok: true,
      job_id: armInfo?.jobId ?? null,
      process_ids: armInfo ? [armInfo.pid] : [],
      active_processes: armInfo ? 1 : 0,
    });
    return;
  }
  if (op === "terminate") {
    send({ id, ok: true, terminated: true, job_id: armInfo?.jobId ?? null });
    return;
  }
  if (op === "close") {
    send({ id, ok: true, closed: true, job_id: armInfo?.jobId ?? null });
    setTimeout(() => process.exit(0), 10);
    return;
  }
  send({ id, ok: false, reason: `unknown_op:${op}` });
});
rl.on("close", () => process.exit(0));
