#!/usr/bin/env node
// Decide whether tide-launch.sh should keep, defer, or replace the running
// fast-sprint supervisor.
//
// The launcher is re-exec'd whenever the runtime active release flips. The old
// launcher unconditionally killed the supervisor and spawned one from the new
// release, so an auto-upgrade (or even a same-release launchd restart) could
// interrupt an entire in-flight sprint. This gate keeps the supervisor alive
// across same-release restarts and defers cross-release replacement while a
// sprint loop is still busy; once the sprint drains, the next launcher tick
// replaces it with the current release's supervisor.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function guardPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function commandForPid(pid, { spawn = spawnSync } = {}) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return "";
  const res = spawn("ps", ["-p", String(n), "-o", "command="], { encoding: "utf8", timeout: 5000 });
  return res.status === 0 ? String(res.stdout || "").trim() : "";
}

export function parseSupervisorScript(command = "") {
  const m = String(command || "").match(/(\S*\/scripts\/tide-sprint-supervisor\.mjs)/);
  return m ? m[1] : null;
}

export function resolveDispatchDir(env = process.env) {
  return env.TIDE_DISPATCH_DIR || env.FACET_DISPATCH_DIR || path.join(os.homedir(), ".facet", "dispatch");
}

/**
 * Conservative busy check for release switches. Unlike sprintBusy()'s
 * slot-count heuristic, a live sprint loop in phase=running keeps the
 * supervisor pinned even if all slots are momentarily between packets
 * (verification/cleanup phase still owns live sessions and worktrees).
 */
export function sprintLifecycleBusy({ dispatchDir = resolveDispatchDir(), now = Date.now(), staleAfterMs = 180000, isAlive = guardPidAlive } = {}) {
  let hb = null;
  let hbReason = null;
  try {
    hb = JSON.parse(fs.readFileSync(path.join(dispatchDir, "sprint.heartbeat"), "utf8"));
  } catch {
    hbReason = "no-heartbeat";
  }
  const at = Number(hb?.at) || 0;
  if (hb && (!at || now - at > staleAfterMs)) hbReason = "stale-heartbeat";
  if (hb && !hbReason) {
    const running = Number(hb?.slotBudget?.running) || 0;
    const runners = Array.isArray(hb?.runners) ? hb.runners : [];
    const liveRunners = runners.filter((r) => isAlive(Number(r?.pid))).length;
    const phase = hb?.phase ?? null;
    const busy = liveRunners > 0 && (running > 0 || phase === "running");
    if (busy) return { busy: true, running, liveRunners, phase, reason: null };
  }
  // Fallback: a live sprint loop process recorded by the supervisor, even if
  // the heartbeat hasn't been refreshed yet (e.g. right after a crash/restart).
  try {
    const runner = JSON.parse(fs.readFileSync(path.join(dispatchDir, "sprint-runner.json"), "utf8"));
    if (runner?.pid && isAlive(Number(runner.pid))) {
      return { busy: true, running: Number(hb?.slotBudget?.running) || 0, liveRunners: 1, phase: hb?.phase ?? "running", reason: "live-runner" };
    }
  } catch { /* no live runner record */ }
  return { busy: false, running: Number(hb?.slotBudget?.running) || 0, liveRunners: 0, phase: hb?.phase ?? null, reason: hbReason };
}

export function decideSupervisorAction({ pid, isAlive = guardPidAlive, command = "", desiredScript, busy = false } = {}) {
  const pidNum = Number(pid);
  if (!Number.isInteger(pidNum) || pidNum <= 0 || !isAlive(pidNum)) return "spawn";
  if (!String(command || "").includes("tide-sprint-supervisor.mjs")) return "spawn";
  if (!desiredScript) return "keep";
  const desired = path.resolve(String(desiredScript));
  const existing = parseSupervisorScript(command);
  if (existing && path.resolve(existing) === desired) return "keep";
  if (String(command).includes(desired)) return "keep";
  if (busy) return "defer";
  return "replace";
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
}

function main(argv) {
  const cmd = argv[0];
  if (cmd !== "decide") {
    console.error("usage: tide-sprint-supervisor-guard.mjs decide --pid <pid> --script <path> --dispatch-dir <dir>");
    return 2;
  }
  const pid = argValue(argv, "--pid");
  const desiredScript = argValue(argv, "--script");
  const dispatchDir = argValue(argv, "--dispatch-dir") || resolveDispatchDir();
  const alive = guardPidAlive(pid);
  const command = alive ? commandForPid(pid) : "";
  const state = alive ? sprintLifecycleBusy({ dispatchDir }) : { busy: false };
  const action = decideSupervisorAction({ pid, isAlive: () => alive, command, desiredScript, busy: state.busy });
  process.stdout.write(`${action}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
