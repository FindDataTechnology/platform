#!/usr/bin/env node
// ── facet-kernel local runtime driver (facet-work-route 6.1) ─────────────────
//
// The ONLY place a timer exists. The engine (`src/work.js`) is a pure state
// machine whose `tick(now)` is injected; this driver is one of the callers —
// a host with its own loop is another, and it must not run a second clock for
// the same scheduling space (the tick lease refuses it).
//
//   facet-kernel tick --once            one tick at the current instant
//   facet-kernel up [--interval-ms N]   tick on an OS timer until SIGTERM
//   facet-kernel declare --card <json>  declare a Run Card (file or inline JSON)
//   facet-kernel list | show <id> | summary
//   facet-kernel pause <id> | resume <id> | run-now <id> | cancel <id> | ledger [id]
//
// Root: --root / $FACET_ROOT / ~/.facet. Backend: auto (node:sqlite, else jsonl).
// Tool executor: set FACET_WORK_TOOL_ENDPOINT to run tool tasks with no AI
// harness and no host installed.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createWorkEngine, createToolExecutor } from "../src/work.js";
import { createWorkStore } from "../src/work-store.js";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const [key, inline] = token.slice(2).split("=");
      if (inline !== undefined) args[key] = inline;
      else if (argv[i + 1] && !argv[i + 1].startsWith("--")) args[key] = argv[++i];
      else args[key] = true;
    } else {
      args._.push(token);
    }
  }
  return args;
}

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

function buildEngine(args) {
  const executors = [];
  if (process.env.FACET_WORK_TOOL_ENDPOINT) {
    executors.push(
      createToolExecutor({
        name: process.env.FACET_WORK_TOOL_NAME ?? "local-tool",
        endpoint: process.env.FACET_WORK_TOOL_ENDPOINT,
        tool: process.env.FACET_WORK_TOOL ?? null,
        headers: process.env.FACET_WORK_TOOL_TOKEN ? { authorization: `Bearer ${process.env.FACET_WORK_TOOL_TOKEN}` } : {},
      }),
    );
  }
  const root = args.root ?? process.env.FACET_ROOT ?? path.join(os.homedir(), ".facet");
  const store = createWorkStore({ dir: path.join(root, "work") });
  return createWorkEngine({
    store,
    space: args.space ?? "local",
    holder: args.holder ?? `driver:${process.pid}`,
    executors,
    latenessMs: args["lateness-ms"] ? Number(args["lateness-ms"]) : undefined,
  });
}

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function readCard(args) {
  const raw = args.card;
  if (!raw) throw new Error("declare needs --card <path|json>");
  const text = fs.existsSync(raw) ? fs.readFileSync(raw, "utf8") : raw;
  return JSON.parse(text);
}

async function runDriver({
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

async function main() {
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
    return 0;
  }

  const args = parseArgs(process.argv.slice(2));
  const command = args._.pop() ?? "summary";
  const engine = buildEngine(args);

  if (command === "declare") {
    const declared = engine.declare(readCard(args));
    out(declared);
    return 0;
  }
  if (command === "tick") {
    const result = await engine.tick(args.once ? Date.now() : args.now ? Number(args.now) : Date.now());
    out(result);
    return 0;
  }
  if (command === "up") {
    const intervalMs = Math.max(50, Number(args["interval-ms"] ?? 60_000));
    out({
      event: "up",
      space: engine.space,
      holder: engine.holder,
      root: engine.store.root,
      backend: engine.store.backend,
      intervalMs,
    });
    let stopped = null;
    let running = false;
    const timer = setInterval(async () => {
      if (running) return; // a slow tick never stacks
      running = true;
      try {
        const result = await engine.tick(Date.now());
        out({ event: "tick", at: result.now, triggers: result.triggers.length, skipped: result.skipped.length, busy: result.busy });
      } catch (err) {
        out({ event: "tick_error", error: String(err?.message || err) });
      } finally {
        running = false;
      }
    }, intervalMs);
    await new Promise((resolve) => {
      const stop = (signal) => {
        if (stopped) return;
        stopped = signal;
        clearInterval(timer);
        resolve();
      };
      process.on("SIGTERM", () => stop("SIGTERM"));
      process.on("SIGINT", () => stop("SIGINT"));
    });
    engine.releaseSpace();
    out({ event: "stopped", signal: stopped });
    return 0;
  }
  if (command === "list") {
    out({ tasks: engine.list() });
    return 0;
  }
  if (command === "show") {
    out(engine.get(args._[0]));
    return 0;
  }
  if (command === "summary") {
    out(engine.summary());
    return 0;
  }
  if (command === "pause" || command === "resume" || command === "run-now" || command === "cancel") {
    const id = args._[0];
    if (!id) throw new Error(`${command} needs a task id`);
    if (command === "pause") out(engine.pause(id));
    else if (command === "resume") out(engine.resume(id));
    else if (command === "cancel") out(engine.cancel(id));
    else out(await engine.runNow(id));
    return 0;
  }
  if (command === "ledger") {
    out({ rows: engine.ledger({ taskId: args._[0] ?? null, limit: Number(args.limit ?? 50) }) });
    return 0;
  }
  out({ error: `unknown command '${command}'`, commands: ["tick", "up", "declare", "list", "show", "summary", "pause", "resume", "run-now", "cancel", "ledger"] });
  return 2;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    out({ error: String(err?.message || err), code: err?.code ?? null, ...(err?.legal ? { legal: err.legal } : {}) });
    process.exit(1);
  });
