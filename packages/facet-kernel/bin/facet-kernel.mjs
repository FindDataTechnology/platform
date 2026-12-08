#!/usr/bin/env node
// ── facet-kernel local runtime (facet-work-route D2 / task 6.1) ──────────────
//
// The ONLY place the work route gets an OS timer. The engine is a pure state
// machine; this driver calls `tick(now)` on a schedule, so a machine with no
// host (no 壹座, no AI harness) can still declare cadence and run tool tasks.
//
//   facet-kernel up [--root DIR] [--space NAME] [--interval-ms N] [--once]
//
// A tool executor is wired from the environment so a bare machine can actually
// execute a task:
//   FACET_WORK_TOOL_ENDPOINT=http://127.0.0.1:8931/mcp
//   FACET_WORK_TOOL_NAME=library::list_library
// SIGTERM/SIGINT stop the timer and close the store; exit code 0.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createWorkEngine, createToolExecutor } from "../src/work.js";
import { createWorkStore } from "../src/work-store.js";

function argValue(argv, name, fallback) {
  const index = argv.indexOf(name);
  if (index === -1) return fallback;
  const next = argv[index + 1];
  return next === undefined || next.startsWith("--") ? fallback : next;
}

function isEntrypoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

export async function runDriver({
  root = process.env.FACET_ROOT || path.join(os.homedir(), ".facet"),
  space = process.env.FACET_WORK_SPACE || "default",
  intervalMs = Number(process.env.FACET_WORK_TICK_MS || 30_000),
  once = false,
  holder = `driver-${process.pid}`,
  log = (line) => console.log(line),
} = {}) {
  const store = createWorkStore({ dir: path.join(root, "work") });
  const executors = [];
  if (process.env.FACET_WORK_TOOL_ENDPOINT && process.env.FACET_WORK_TOOL_NAME) {
    executors.push(createToolExecutor({
      name: "local-tool",
      capabilities: String(process.env.FACET_WORK_TOOL_CAPABILITIES || "").split(",").filter(Boolean),
      endpoint: process.env.FACET_WORK_TOOL_ENDPOINT,
      toolName: process.env.FACET_WORK_TOOL_NAME,
    }));
  }
  const engine = createWorkEngine({ store, space, holder, executors });
  let stopped = false;
  let timer = null;

  const tickOnce = async () => {
    const now = Date.now();
    const result = await engine.tick(now);
    log(JSON.stringify({
      driver: "facet-kernel",
      backend: store.backend,
      space,
      now: new Date(now).toISOString(),
      ok: result.ok,
      ...(result.ok ? {} : { code: result.code, busyHolder: result.holder }),
      triggers: result.triggers?.length ?? 0,
      settled: result.settled ?? [],
      skipped: result.skipped ?? [],
      summary: engine.summary(),
    }));
    return result;
  };

  if (once) {
    await tickOnce();
    store.close();
    return 0;
  }

  // Wait one interval before the first tick: a driver start must not race a
  // host's own boot pass (same-space tick lease still protects, belt+braces).
  const kick = async () => {
    if (stopped) return;
    try {
      await tickOnce();
    } catch (err) {
      log(JSON.stringify({ driver: "facet-kernel", error: err?.message || String(err) }));
    }
  };
  log(JSON.stringify({ driver: "facet-kernel", event: "up", backend: store.backend, space, intervalMs, pid: process.pid }));
  // Referenced timer on purpose: the driver is the process's reason to live.
  // A host embedding the engine does NOT import this file and has no timer.
  timer = setInterval(kick, intervalMs);

  const stop = (signal) => {
    if (stopped) return;
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    try { store.close(); } catch { /* already closed */ }
    log(JSON.stringify({ driver: "facet-kernel", event: "stopped", signal, pid: process.pid }));
    process.exit(0);
  };
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("SIGINT", () => stop("SIGINT"));
  // Keep the process alive even though the timer is unref'd.
  await new Promise(() => {});
  return 0;
}

if (isEntrypoint()) {
  const argv = process.argv.slice(2);
  const command = argv[0] && !argv[0].startsWith("--") ? argv[0] : "up";
  if (command !== "up" && command !== "tick") {
    console.error(`unknown command '${command}' (expected: up | tick)`);
    process.exit(2);
  }
  const intervalMs = Number(argValue(argv, "--interval-ms", process.env.FACET_WORK_TICK_MS || 30_000));
  if (!Number.isFinite(intervalMs) || intervalMs < 1) {
    console.error("--interval-ms must be a positive number");
    process.exit(2);
  }
  const once = command === "tick" || argv.includes("--once");
  await runDriver({
    root: argValue(argv, "--root", process.env.FACET_ROOT || path.join(os.homedir(), ".facet")),
    space: argValue(argv, "--space", process.env.FACET_WORK_SPACE || "default"),
    intervalMs,
    once,
  });
}
