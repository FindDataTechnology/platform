// facet work command family (openspec: facet-work-runtime 1.2).
//
// Exercises the real surface in temp FACET_ROOTs:
//   (1) facet work declare/list/show/ledger/pause/resume/cancel/run-now/tick/up
//   (2) real ACP stdio child (scripts/lib/dsh-contracts/fake-acp-agent.mjs via
//       FACET_WORK_ACP_SPEC) driven by `facet work run-now` → committed,
//       ledger executor=harness + output contains "fake acp ok"
//   (3) no ACP agent available → not_executed/no_executor, never a fake commit
//   (4) same root/space concurrent tick: one wins, one BUSY; same window runs once
//   (5) pause blocks ticks; resume re-arms the next future window; cancel →
//       abandoned; run-now leaves a recurring task's cadence nextAt unchanged
//   (+) early interception in facet.js does not disturb parseArgs; `up` stops
//       cleanly on SIGTERM; explicit harness selection never silently falls back.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { workMain } from "./work-commands.mjs";
import { detectWorkHarnessAvailability, parseWorkAcpSpec, resolveWorkAcpAgent } from "./work-session.mjs";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const FAKE_AGENT = path.join(REPO_ROOT, "scripts/lib/dsh-contracts/fake-acp-agent.mjs");

const T0 = Date.parse("2026-12-23T00:00:00.000Z");
const MIN = 60_000;
const T0_ISO = new Date(T0).toISOString();
const iso = (ms) => new Date(ms).toISOString();

function tempRoot(prefix = "facet-work-cli-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "FACET_WORK_ACP_SPEC",
    "FACET_ACP_BIN",
    "FACET_WORK_SPACE",
    "FACET_WORK_NODE_PROFILE",
    "FACET_HARNESS_CONFIG",
    "FACET_WORK_TICK_MS",
    "FACET_WORK_TOOL_ENDPOINT",
    "FACET_WORK_TOOL_NAME",
    "FACET_WORK_TOOL_CAPABILITIES",
    "FACET_WORK_TOOL_TOKEN",
    "FACET_WORK_TOOL_EXECUTOR",
    "FACET_WORK_TOOL_TIMEOUT_MS",
  ]) delete env[key];
  return { ...env, FACET_WORK_STORE_BACKEND: "sqlite", ...extra };
}

function runCli(args, { env = {}, cwd = REPO_ROOT } = {}) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: cleanEnv(env),
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", signal: res.signal, error: res.error ?? null };
}

function lastJson(text) {
  const lines = String(text).split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try {
      return JSON.parse(lines[i]);
    } catch { /* keep scanning */ }
  }
  throw new Error(`expected a JSON line in output, got:\n${text}`);
}

function card(id, { cadence = null, input = {}, acceptance = [{ id: "ran", kind: "command-succeeds" }] } = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "say ok", ...input },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance,
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    ...(cadence ? { cadence } : {}),
  };
}

function recurringCadence() {
  return { every: { number: 1, unit: "minute" }, anchor: T0_ISO };
}

function fakeSession({ text = "ok", stopReason = "end_turn", delayMs = 0, calls = null } = {}) {
  return {
    async turn(prompt, options) {
      if (calls) calls.turns.push({ prompt, options });
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { text, stopReason };
    },
    async stop() {
      if (calls) calls.stops += 1;
    },
  };
}

function makeDeps(extra = {}) {
  const logs = [];
  const errors = [];
  const { env: extraEnv = {}, ...rest } = extra;
  return {
    logs,
    errors,
    deps: {
      env: { FACET_WORK_STORE_BACKEND: "sqlite", ...extraEnv },
      log: (line) => logs.push(String(line)),
      logError: (line) => errors.push(String(line)),
      ...rest,
    },
  };
}

function payloadOf(logs) {
  return lastJson(logs.join("\n"));
}

// ── work-session resolution (pure / no spawn) ───────────────────────────────

test("work-session: FACET_WORK_ACP_SPEC parsing and explicit harness selection (no silent fallback)", async () => {
  const specDoc = {
    command: process.execPath,
    args: [FAKE_AGENT, "--mode=normal"],
    env: { FAKE_ACP_REPLY: "spec reply" },
    harness: "fake",
  };
  const rawSpec = JSON.stringify(specDoc);

  const parsed = parseWorkAcpSpec(rawSpec);
  assert.equal(parsed.command, process.execPath);
  assert.deepEqual(parsed.args, [FAKE_AGENT, "--mode=normal"]);
  assert.deepEqual(parsed.env, { FAKE_ACP_REPLY: "spec reply" });
  assert.equal(parsed.harness, "fake");
  assert.equal(parsed.origin, "FACET_WORK_ACP_SPEC");

  assert.throws(() => parseWorkAcpSpec("{not json"), (err) => err.code === "INVALID_ACP_SPEC");
  assert.throws(() => parseWorkAcpSpec(JSON.stringify({ args: [] })), (err) => err.code === "INVALID_ACP_SPEC");

  // explicit harness matching the spec resolves to that spec, never reads credentials
  const agent = await resolveWorkAcpAgent({ cwd: REPO_ROOT, explicitHarness: "fake", env: { FACET_WORK_ACP_SPEC: rawSpec }, config: {} });
  assert.equal(agent.harness, "fake");
  assert.equal(agent.source, "spec");
  assert.equal(agent.credentialKind, "neutral");
  assert.equal(agent.command, process.execPath);
  assert.deepEqual(agent.args, [FAKE_AGENT, "--mode=normal"]);

  // explicit harness that contradicts the spec is an error, not a fallback
  await assert.rejects(
    () => resolveWorkAcpAgent({ cwd: REPO_ROOT, explicitHarness: "some-other-harness", env: { FACET_WORK_ACP_SPEC: rawSpec }, config: {} }),
    (err) => err.code === "UNKNOWN_HARNESS" && /some-other-harness/.test(err.message),
  );

  // unknown harness with no spec/catalog overlap is an error, not a fallback
  await assert.rejects(
    () => resolveWorkAcpAgent({ cwd: REPO_ROOT, explicitHarness: "definitely-not-a-harness-xyz", env: {}, config: {} }),
    (err) => err.code === "UNKNOWN_HARNESS",
  );

  const availability = await detectWorkHarnessAvailability({ env: { FACET_WORK_ACP_SPEC: rawSpec }, cwd: REPO_ROOT });
  assert.equal(availability.available, true);
  assert.equal(availability.source, "FACET_WORK_ACP_SPEC");
});

// ── facet.js early interception ─────────────────────────────────────────────

test("facet.js intercepts `facet work` early: list exits 0 in empty FACET_ROOT, parseArgs untouched", () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    const env = { FACET_ROOT: root, HOME: home, FACET_HOME: home, PLATFORM_DATA_DIR: path.join(root, "platform") };

    const list = runCli(["work", "list", "--json"], { env });
    assert.equal(list.code, 0, `list failed: ${list.stderr}`);
    const payload = lastJson(list.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.space, "local");
    assert.deepEqual(payload.tasks, []);
    assert.ok(["sqlite", "jsonl"].includes(payload.backend));

    // existing facet CLI parseArgs still works beside the work interception
    const version = runCli(["--version"], { env });
    assert.equal(version.code, 0, version.stderr);
    assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+/);

    // unknown subcommand → structured error, exit 2
    const unknown = runCli(["work", "not-a-subcommand"], { env });
    assert.equal(unknown.code, 2);
    const err = lastJson(unknown.stderr);
    assert.equal(err.ok, false);
    assert.equal(err.error.code, "UNKNOWN_COMMAND");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── full command family (module path, temp FACET_ROOT) ──────────────────────

test("facet work lifecycle: declare/list/show/run-now/ledger/pause/tick/resume/cancel on one root", async () => {
  const root = tempRoot();
  try {
    const calls = { turns: [], stops: 0 };
    const base = {
      harnessAvailability: { available: true, source: "test" },
      openSession: async () => fakeSession({ text: "cycle ok", calls }),
    };
    const setup = makeDeps(base);
    const rootFlag = ["--root", root];

    // declare
    let rc = await workMain(["declare", "--card", JSON.stringify(card("life", { cadence: recurringCadence() })), "--now", T0_ISO, ...rootFlag], setup.deps);
    assert.equal(rc, 0);
    let payload = payloadOf(setup.logs);
    assert.equal(payload.ok, true);
    assert.equal(payload.task.id, "life");
    assert.equal(payload.task.state, "pending");
    assert.equal(payload.task.nextAt, iso(T0 + MIN));

    // list (fresh process-equivalent: new workMain call, same root)
    const l = makeDeps();
    rc = await workMain(["list", ...rootFlag], l.deps);
    assert.equal(rc, 0);
    const listed = payloadOf(l.logs);
    assert.equal(listed.ok, true);
    assert.equal(listed.tasks.length, 1);
    assert.equal(listed.tasks[0].id, "life");
    assert.equal(listed.tasks[0].nextRun, iso(T0 + MIN));

    // show
    const s = makeDeps();
    rc = await workMain(["show", "life", ...rootFlag], s.deps);
    assert.equal(rc, 0);
    const shown = payloadOf(s.logs);
    assert.equal(shown.task.card.input.prompt, "say ok");
    assert.equal(shown.nextRun, iso(T0 + MIN));

    // run-now before the due window: commits, recurring nextAt stays the same future window
    const r = makeDeps(base);
    rc = await workMain(["run-now", "life", "--now", iso(T0 + 30_000), ...rootFlag], r.deps);
    assert.equal(rc, 0);
    const ran = payloadOf(r.logs);
    assert.equal(ran.ok, true);
    assert.equal(ran.state, "committed");
    assert.equal(ran.verdict, "pass");
    assert.equal(ran.executor, "harness");
    assert.equal(ran.task.lastRunState, "committed");
    assert.equal(ran.task.nextAt, iso(T0 + MIN), "run-now keeps the cadence's next future window");
    assert.equal(ran.task.runs, 1);
    assert.equal(calls.turns.length, 1);
    assert.equal(calls.turns[0].prompt, "say ok");
    assert.deepEqual(calls.turns[0].options, { taskId: "life" });
    assert.equal(calls.stops, 1);

    // ledger --task <id>
    const led = makeDeps();
    rc = await workMain(["ledger", "--task", "life", ...rootFlag], led.deps);
    assert.equal(rc, 0);
    const ledger = payloadOf(led.logs);
    assert.equal(ledger.count, 1);
    assert.equal(ledger.ledger[0].task, "life");
    assert.equal(ledger.ledger[0].executor, "harness");
    assert.equal(ledger.ledger[0].kind, "harness");
    assert.equal(ledger.ledger[0].outcome, "pass");
    assert.equal(ledger.ledger[0].output, "cycle ok");

    // pause blocks ticks
    const p = makeDeps(base);
    rc = await workMain(["pause", "life", ...rootFlag], p.deps);
    assert.equal(rc, 0);
    assert.equal(payloadOf(p.logs).task.paused, true);

    const tickPaused = makeDeps(base);
    rc = await workMain(["tick", "--once", "--now", iso(T0 + 2 * MIN), ...rootFlag], tickPaused.deps);
    assert.equal(rc, 0);
    const pausedTick = payloadOf(tickPaused.logs);
    assert.equal(pausedTick.ok, true);
    assert.equal(pausedTick.triggers.length, 0);
    assert.equal(pausedTick.settled.length, 0);

    const afterPause = makeDeps();
    rc = await workMain(["show", "life", ...rootFlag], afterPause.deps);
    assert.equal(payloadOf(afterPause.logs).task.runs, 1, "paused tick did not run the task");

    // resume continues from the next FUTURE window (no replay of paused windows)
    const res = makeDeps(base);
    rc = await workMain(["resume", "life", "--now", iso(T0 + 2 * MIN), ...rootFlag], res.deps);
    assert.equal(rc, 0);
    const resumed = payloadOf(res.logs);
    assert.equal(resumed.task.paused, false);
    assert.equal(resumed.task.nextAt, iso(T0 + 3 * MIN));

    const tickStillEarly = makeDeps(base);
    rc = await workMain(["tick", "--once", "--now", iso(T0 + 2 * MIN), ...rootFlag], tickStillEarly.deps);
    assert.equal(payloadOf(tickStillEarly.logs).triggers.length, 0);

    const tickDue = makeDeps(base);
    rc = await workMain(["tick", "--once", "--now", iso(T0 + 3 * MIN), ...rootFlag], tickDue.deps);
    assert.equal(rc, 0);
    const dueTick = payloadOf(tickDue.logs);
    assert.equal(dueTick.ok, true);
    assert.equal(dueTick.triggers.length, 1);
    assert.equal(dueTick.settled[0].state, "committed");

    const led2 = makeDeps();
    rc = await workMain(["ledger", "--task", "life", ...rootFlag], led2.deps);
    assert.equal(payloadOf(led2.logs).count, 2);

    // cancel → abandoned, nextAt null, later tick does not fire
    const c = makeDeps(base);
    rc = await workMain(["cancel", "life", "--now", iso(T0 + 3 * MIN + 5_000), ...rootFlag], c.deps);
    assert.equal(rc, 0);
    const cancelled = payloadOf(c.logs);
    assert.equal(cancelled.task.state, "abandoned");
    assert.equal(cancelled.task.nextAt, null);

    const afterCancel = makeDeps();
    rc = await workMain(["show", "life", ...rootFlag], afterCancel.deps);
    const shownCancelled = payloadOf(afterCancel.logs);
    assert.equal(shownCancelled.task.state, "abandoned");
    assert.equal(shownCancelled.task.nextAt, null);

    const tickCancelled = makeDeps(base);
    rc = await workMain(["tick", "--once", "--now", iso(T0 + 4 * MIN), ...rootFlag], tickCancelled.deps);
    assert.equal(payloadOf(tickCancelled.logs).triggers.length, 0);

    // structured error for unknown task; usage error exit 2
    const missing = makeDeps();
    rc = await workMain(["show", "no-such-task", ...rootFlag], missing.deps);
    assert.equal(rc, 1);
    const missingErr = lastJson(missing.errors.join("\n"));
    assert.equal(missingErr.ok, false);
    assert.equal(missingErr.error.code, "NO_TASK");

    const usage = makeDeps();
    rc = await workMain(["declare", ...rootFlag], usage.deps);
    assert.equal(rc, 2);
    assert.equal(lastJson(usage.errors.join("\n")).error.code, "USAGE");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── single-clock concurrency ────────────────────────────────────────────────

test("concurrent tick on same root/space: one wins, one BUSY; same window never double-runs", async () => {
  const root = tempRoot();
  try {
    const rootFlag = ["--root", root];
    const declare = makeDeps({ harnessAvailability: { available: true }, openSession: async () => fakeSession({ text: "conc ok" }) });
    const rcDecl = await workMain(["declare", "--card", JSON.stringify(card("conc", { cadence: recurringCadence() })), "--now", T0_ISO, ...rootFlag], declare.deps);
    assert.equal(rcDecl, 0);

    const slowDeps = (logs, errors) => ({
      env: { FACET_WORK_STORE_BACKEND: "sqlite" },
      harnessAvailability: { available: true },
      openSession: async () => fakeSession({ text: "conc ok", delayMs: 150 }),
      log: (line) => logs.push(String(line)),
      logError: (line) => errors.push(String(line)),
    });
    const logsA = [];
    const logsB = [];
    const errA = [];
    const errB = [];
    const [rcA, rcB] = await Promise.all([
      workMain(["tick", "--once", "--now", iso(T0 + MIN), ...rootFlag], slowDeps(logsA, errA)),
      workMain(["tick", "--once", "--now", iso(T0 + MIN), ...rootFlag], slowDeps(logsB, errB)),
    ]);
    assert.equal(rcA, 0, errA.join("\n"));
    assert.equal(rcB, 0, errB.join("\n"));

    const payloads = [payloadOf(logsA), payloadOf(logsB)];
    const winners = payloads.filter((p) => p.ok === true);
    const losers = payloads.filter((p) => p.ok === false);
    assert.equal(winners.length, 1, `expected exactly one winning tick, got ${JSON.stringify(payloads)}`);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].code, "BUSY");
    assert.ok(losers[0].holder, "BUSY names the current tick holder");
    assert.equal(winners[0].triggers.length, 1);
    assert.equal(winners[0].settled[0].state, "committed");

    // Exactly one run/ledger/evidence record for that task window.
    const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
    try {
      assert.equal(store.listRecords("run", { taskId: "conc" }).length, 1);
      assert.equal(store.listRecords("ledger", { taskId: "conc" }).length, 1);
      assert.equal(store.listRecords("evidence", { taskId: "conc" }).length, 1);
    } finally {
      store.close();
    }

    // Replaying tick at the same instant/window triggers nothing new.
    const replay = makeDeps({ harnessAvailability: { available: true }, openSession: async () => fakeSession({ text: "conc ok" }) });
    const rcReplay = await workMain(["tick", "--once", "--now", iso(T0 + MIN), ...rootFlag], replay.deps);
    assert.equal(rcReplay, 0);
    const replayPayload = payloadOf(replay.logs);
    assert.equal(replayPayload.ok, true);
    assert.equal(replayPayload.triggers.length, 0);

    const store2 = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
    try {
      assert.equal(store2.listRecords("run", { taskId: "conc" }).length, 1, "same window must not produce a second run");
    } finally {
      store2.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── real ACP stdio child end-to-end through the CLI ─────────────────────────

test("canonical work root without a Postgres URL fails closed and creates no local sqlite/jsonl book", () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    // No FACET_WORK_STORE_URL and no core-env snapshot; cleanEnv's test-only
    // sqlite override must NOT apply to the canonical root.
    const env = cleanEnv({ HOME: home, FACET_HOME: home, PATH: process.env.PATH || "/usr/bin:/bin" });
    delete env.FACET_ROOT;
    const res = runCli(["work", "list", "--json"], { env, cwd: root });
    assert.equal(res.code, 1, `expected fail-closed, got stdout=${res.stdout} stderr=${res.stderr}`);
    const err = lastJson(res.stderr);
    assert.equal(err.ok, false);
    assert.equal(err.error.code, "PG_URL_REQUIRED");
    assert.equal(fs.existsSync(path.join(home, ".facet", "work", "work.sqlite")), false, "no sqlite book was created");
    assert.equal(fs.existsSync(path.join(home, ".facet", "work", "work.events.jsonl")), false, "no jsonl book was created");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work CLI e2e: FACET_WORK_ACP_SPEC fake ACP agent commits and ledger records output", () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    const workdir = path.join(root, "cwd");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(workdir, { recursive: true });

    const spec = JSON.stringify({ command: process.execPath, args: [FAKE_AGENT, "--mode=normal"] });
    const env = {
      FACET_ROOT: root,
      HOME: home,
      FACET_HOME: home,
      FACET_WORK_ACP_SPEC: spec,
      PLATFORM_DATA_DIR: path.join(root, "platform"),
    };
    const cardPath = path.join(root, "card.json");
    fs.writeFileSync(cardPath, JSON.stringify(card("fake-e2e", {
      input: { prompt: "say ok", cwd: workdir },
      acceptance: [
        { id: "ran", kind: "command-succeeds" },
        { id: "out", kind: "output-contains", expect: "fake acp ok" },
      ],
      cadence: { at: "2027-01-01T00:00:00.000Z" },
    })));

    const decl = runCli(["work", "declare", "--card", cardPath, "--now", T0_ISO], { env });
    assert.equal(decl.code, 0, decl.stderr);
    assert.equal(lastJson(decl.stdout).ok, true);

    const run = runCli(["work", "run-now", "fake-e2e", "--json", "--now", iso(T0 + MIN)], { env });
    assert.equal(run.code, 0, run.stderr);
    assert.ok(run.stdout.includes("committed"), "run-now output mentions committed");
    const ran = lastJson(run.stdout);
    assert.equal(ran.ok, true);
    assert.equal(ran.state, "committed");
    assert.equal(ran.verdict, "pass");
    assert.equal(ran.executor, "harness");
    assert.equal(ran.task.lastRunState, "committed");

    const led = runCli(["work", "ledger", "--task", "fake-e2e", "--json"], { env });
    assert.equal(led.code, 0, led.stderr);
    const ledgerPayload = lastJson(led.stdout);
    assert.equal(ledgerPayload.ok, true);
    assert.equal(ledgerPayload.count, 1);
    const row = ledgerPayload.ledger[0];
    assert.equal(row.executor, "harness");
    assert.equal(row.kind, "harness");
    assert.equal(row.outcome, "pass");
    assert.match(row.output ?? "", /fake acp ok/);
    assert.doesNotMatch(led.stdout, /sk-[A-Za-z0-9]{8,}|Bearer\s+\S+/);

    const show = runCli(["work", "show", "fake-e2e", "--json"], { env });
    assert.equal(show.code, 0, show.stderr);
    const shown = lastJson(show.stdout);
    assert.equal(shown.ok, true);
    assert.equal(shown.task.state, "committed");
    assert.equal(shown.task.lastRunState, "committed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work CLI e2e: relative --cwd resolves to absolute at the boundary", () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    const spec = JSON.stringify({ command: process.execPath, args: [FAKE_AGENT, "--mode=normal"] });
    const env = {
      FACET_ROOT: root,
      HOME: home,
      FACET_HOME: home,
      FACET_WORK_ACP_SPEC: spec,
      PLATFORM_DATA_DIR: path.join(root, "platform"),
    };
    const cardPath = path.join(root, "card-rel-cwd.json");
    fs.writeFileSync(cardPath, JSON.stringify(card("rel-cwd", { input: { prompt: "say ok" } })));
    const decl = runCli(["work", "declare", "--card", cardPath, "--now", T0_ISO], { env });
    assert.equal(decl.code, 0, decl.stderr);
    // `--cwd .` is relative: accepted at the CLI boundary, must not trip the
    // ACP session's absolute-cwd contract.
    const run = runCli(["work", "run-now", "rel-cwd", "--json", "--cwd", "."], { env, cwd: REPO_ROOT });
    assert.equal(run.code, 0, run.stderr);
    const ran = lastJson(run.stdout);
    assert.equal(ran.state, "committed");
    assert.equal(ran.executor, "harness");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── honest degradation: no ACP agent available ──────────────────────────────

test("facet work CLI without any ACP agent: harness task is not_executed/no_executor, no committed ledger", () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    const emptyBin = path.join(root, "empty-bin");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(emptyBin, { recursive: true });
    const env = {
      // isolate the whole host: no catalog binaries on PATH, no HOME installs,
      // no FACET_WORK_ACP_SPEC / FACET_ACP_BIN (cleanEnv strips them)
      PATH: emptyBin,
      HOME: home,
      FACET_HOME: home,
      FACET_ROOT: root,
      PLATFORM_DATA_DIR: path.join(root, "platform"),
    };
    const cardPath = path.join(root, "noagent.json");
    fs.writeFileSync(cardPath, JSON.stringify(card("no-agent", {
      input: { prompt: "say ok", cwd: root },
      cadence: { at: iso(T0 + MIN) },
    })));

    const decl = runCli(["work", "declare", "--card", cardPath, "--now", T0_ISO], { env });
    assert.equal(decl.code, 0, decl.stderr);
    assert.equal(lastJson(decl.stdout).ok, true);

    const tick = runCli(["work", "tick", "--once", "--now", iso(T0 + MIN)], { env });
    assert.equal(tick.code, 0, tick.stderr);
    const ticked = lastJson(tick.stdout);
    assert.equal(ticked.ok, true);
    assert.equal(ticked.triggers.length, 1);
    assert.equal(ticked.settled[0].state, "not_executed");
    assert.equal(ticked.settled[0].reason, "no_executor");

    const show = runCli(["work", "show", "no-agent", "--json"], { env });
    assert.equal(show.code, 0, show.stderr);
    const shown = lastJson(show.stdout);
    assert.equal(shown.task.state, "not_executed");
    assert.equal(shown.task.stateReason, "no_executor");
    assert.equal(shown.task.lastRunState, "not_executed");

    const led = runCli(["work", "ledger", "--task", "no-agent", "--json"], { env });
    assert.equal(led.code, 0, led.stderr);
    assert.equal(lastJson(led.stdout).count, 0, "no committed ledger row may be fabricated");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── allowed_harnesses is binding on the `facet work` execution path ─────────

test("work-session: allowed_harnesses restricts harness resolution (no out-of-list fallback)", async () => {
  const rawSpec = JSON.stringify({ command: process.execPath, args: [FAKE_AGENT, "--mode=normal"], harness: "fake" });
  const allowed = await resolveWorkAcpAgent({
    cwd: REPO_ROOT,
    explicitHarness: null,
    env: { FACET_WORK_ACP_SPEC: rawSpec },
    config: {},
    allowedHarnesses: ["fake"],
  });
  assert.equal(allowed.harness, "fake");

  await assert.rejects(
    () => resolveWorkAcpAgent({
      cwd: REPO_ROOT,
      explicitHarness: null,
      env: { FACET_WORK_ACP_SPEC: rawSpec },
      config: {},
      allowedHarnesses: ["claude"],
    }),
    (err) => err.code === "HARNESS_NOT_ALLOWED" && /HARNESS_NOT_ALLOWED/.test(err.message) && /claude/.test(err.message),
  );
  await assert.rejects(
    () => resolveWorkAcpAgent({
      cwd: REPO_ROOT,
      explicitHarness: "fake",
      env: { FACET_WORK_ACP_SPEC: rawSpec },
      config: {},
      allowedHarnesses: ["claude"],
    }),
    (err) => err.code === "HARNESS_NOT_ALLOWED",
  );
});

test("facet work CLI e2e: allowed_harnesses out-of-list harness fails honestly; in-list commits", () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    const workdir = path.join(root, "cwd");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(workdir, { recursive: true });
    const spec = JSON.stringify({ command: process.execPath, args: [FAKE_AGENT, "--mode=normal"], harness: "fake" });
    const env = {
      FACET_ROOT: root,
      HOME: home,
      FACET_HOME: home,
      FACET_WORK_ACP_SPEC: spec,
      PLATFORM_DATA_DIR: path.join(root, "platform"),
    };

    // Card only allows "claude"; the configured spec resolves harness "fake" →
    // must NOT commit with an out-of-list harness.
    const deniedCard = card("allowed-deny", {
      input: { prompt: "say ok", cwd: workdir },
      cadence: { at: iso(T0 + MIN) },
    });
    deniedCard.allowed_harnesses = ["claude"];
    const deniedPath = path.join(root, "denied.json");
    fs.writeFileSync(deniedPath, JSON.stringify(deniedCard));
    const declDenied = runCli(["work", "declare", "--card", deniedPath, "--now", T0_ISO], { env });
    assert.equal(declDenied.code, 0, declDenied.stderr);

    const runDenied = runCli(["work", "run-now", "allowed-deny", "--json", "--now", iso(T0 + MIN)], { env });
    assert.equal(runDenied.code, 0, runDenied.stderr);
    const denied = lastJson(runDenied.stdout);
    assert.notEqual(denied.state, "committed");
    assert.equal(denied.state, "predicate_failed");
    assert.equal(denied.task.lastRunState, "predicate_failed");

    const deniedLedger = lastJson(runCli(["work", "ledger", "--task", "allowed-deny", "--json"], { env }).stdout);
    assert.equal(deniedLedger.count, 1);
    assert.equal(deniedLedger.ledger[0].outcome, "fail");
    assert.doesNotMatch(String(deniedLedger.ledger[0].output ?? ""), /fake acp ok/);

    const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
    try {
      const ev = store.listRecords("evidence", { taskId: "allowed-deny" });
      assert.equal(ev.length, 1);
      assert.equal(ev[0].evidence.success, false);
      assert.match(String(ev[0].evidence.error), /HARNESS_NOT_ALLOWED/);
    } finally {
      store.close();
    }

    // Card allows "fake" and the spec harness is "fake" → commits normally.
    const allowedCard = card("allowed-ok", {
      input: { prompt: "say ok", cwd: workdir },
      cadence: { at: iso(T0 + MIN) },
    });
    allowedCard.allowed_harnesses = ["fake"];
    const allowedPath = path.join(root, "allowed.json");
    fs.writeFileSync(allowedPath, JSON.stringify(allowedCard));
    const declAllowed = runCli(["work", "declare", "--card", allowedPath, "--now", T0_ISO], { env });
    assert.equal(declAllowed.code, 0, declAllowed.stderr);

    const runAllowed = runCli(["work", "run-now", "allowed-ok", "--json", "--now", iso(T0 + MIN)], { env });
    assert.equal(runAllowed.code, 0, runAllowed.stderr);
    const okRun = lastJson(runAllowed.stdout);
    assert.equal(okRun.state, "committed");
    assert.equal(okRun.executor, "harness");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── cancel negative controls (in-flight cancel, no revival) ─────────────────

test("facet work cancel semantics: in-flight cancel never commits; canceled task not revived by run-now/resume", async () => {
  const root = tempRoot();
  try {
    const env = { FACET_WORK_STORE_BACKEND: "sqlite" };
    const rootFlag = ["--root", root];
    const declare = makeDeps({ env });
    const rcDecl = await workMain(
      ["declare", "--card", JSON.stringify(card("race", { cadence: recurringCadence() })), "--now", T0_ISO, ...rootFlag],
      declare.deps,
    );
    assert.equal(rcDecl, 0);

    let releaseTurn;
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const gate = new Promise((resolve) => { releaseTurn = resolve; });
    let stops = 0;
    const runDeps = makeDeps({
      env,
      harnessAvailability: { available: true },
      openSession: async () => ({
        async turn() {
          markStarted();
          await gate;
          return { text: "late ok", stopReason: "end_turn" };
        },
        async stop() { stops += 1; },
      }),
    });
    const running = workMain(["run-now", "race", "--now", iso(T0), ...rootFlag], runDeps.deps);
    await started;

    const cancelDeps = makeDeps({ env });
    const rcCancel = await workMain(["cancel", "race", "--now", iso(T0 + 1_000), ...rootFlag], cancelDeps.deps);
    assert.equal(rcCancel, 0, cancelDeps.errors.join("\n"));
    assert.equal(payloadOf(cancelDeps.logs).task.state, "abandoned");

    releaseTurn();
    const rcRun = await running;
    assert.equal(rcRun, 0, runDeps.errors.join("\n"));
    const ran = payloadOf(runDeps.logs);
    assert.notEqual(ran.state, "committed", `in-flight cancel must never settle committed: ${JSON.stringify(ran)}`);
    assert.equal(ran.state, "abandoned");
    assert.equal(ran.task.state, "abandoned");
    assert.equal(ran.task.nextAt, null);
    assert.equal(stops, 1, "the executor still stops its session exactly once");

    const ledgerDeps = makeDeps({ env });
    const rcLedger = await workMain(["ledger", "--task", "race", ...rootFlag], ledgerDeps.deps);
    assert.equal(rcLedger, 0);
    assert.equal(payloadOf(ledgerDeps.logs).count, 0, "no pass ledger row fabricated for a cancelled in-flight run");

    // cancel → run-now: terminal, not revived
    const reviveRun = makeDeps({
      env,
      harnessAvailability: { available: true },
      openSession: async () => fakeSession({ text: "ok" }),
    });
    const rcReviveRun = await workMain(["run-now", "race", "--now", iso(T0 + 2 * MIN), ...rootFlag], reviveRun.deps);
    assert.equal(rcReviveRun, 1);
    assert.equal(lastJson(reviveRun.errors.join("\n")).error.code, "TERMINAL_STATE");

    // cancel → resume: terminal, not revived
    const reviveResume = makeDeps({ env });
    const rcReviveResume = await workMain(["resume", "race", "--now", iso(T0 + 2 * MIN), ...rootFlag], reviveResume.deps);
    assert.equal(rcReviveResume, 1);
    assert.equal(lastJson(reviveResume.errors.join("\n")).error.code, "TERMINAL_STATE");

    const showAfter = makeDeps({ env });
    const rcShow = await workMain(["show", "race", ...rootFlag], showAfter.deps);
    assert.equal(rcShow, 0);
    const shown = payloadOf(showAfter.logs);
    assert.equal(shown.task.state, "abandoned");
    assert.equal(shown.task.nextAt, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── explicit harness that does not match the config → honest failure ────────

test("facet work unknown harness with mismatched spec: predicate_failed, never committed", async () => {
  const root = tempRoot();
  try {
    const spec = JSON.stringify({ command: process.execPath, args: [FAKE_AGENT, "--mode=normal"], harness: "fake" });
    const base = { env: { FACET_WORK_ACP_SPEC: spec }, harnessAvailability: { available: true, source: "FACET_WORK_ACP_SPEC" } };
    const declare = makeDeps(base);
    let rc = await workMain(["declare", "--card", JSON.stringify(card("wrong-harness", {
      input: { prompt: "say ok", cwd: root, harness: "other-harness" },
      cadence: { at: iso(T0 + MIN) },
    })), "--now", T0_ISO, "--root", root], declare.deps);
    assert.equal(rc, 0);

    const run = makeDeps(base);
    rc = await workMain(["run-now", "wrong-harness", "--now", iso(T0 + MIN), "--root", root], run.deps);
    assert.equal(rc, 0);
    const ran = payloadOf(run.logs);
    assert.equal(ran.state, "predicate_failed");
    assert.notEqual(ran.state, "committed");
    assert.equal(ran.task.lastRunState, "predicate_failed");

    const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
    try {
      const evidence = store.listRecords("evidence", { taskId: "wrong-harness" });
      assert.equal(evidence.length, 1);
      assert.equal(evidence[0].evidence.success, false);
      assert.match(String(evidence[0].evidence.error), /UNKNOWN_HARNESS|unknown/i);
      const ledger = store.listRecords("ledger", { taskId: "wrong-harness" });
      assert.equal(ledger.length, 1);
      assert.equal(ledger[0].outcome, "fail");
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── resident driver `up` ────────────────────────────────────────────────────

test("facet work up: periodic ticks and clean SIGTERM stop with stopped event", async () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    const emptyBin = path.join(root, "empty-bin");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(emptyBin, { recursive: true });
    const env = cleanEnv({
      PATH: emptyBin,
      HOME: home,
      FACET_HOME: home,
      FACET_ROOT: root,
      PLATFORM_DATA_DIR: path.join(root, "platform"),
    });

    const child = spawn(process.execPath, [CLI, "work", "up", "--interval-ms", "100"], { cwd: REPO_ROOT, env });
    let stdout = "";
    let stderr = "";
    let sent = false;
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      if (!sent && stdout.includes('"event":"up"') && stdout.includes('"event":"tick"')) {
        sent = true;
        child.kill("SIGTERM");
      }
    });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });

    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* gone */ }
        reject(new Error(`up did not exit after SIGTERM; stdout=${stdout}\nstderr=${stderr}`));
      }, 10_000);
      child.on("error", (err) => { clearTimeout(timer); reject(err); });
      child.on("exit", (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });

    assert.equal(result.code, 0, `up must exit 0 on SIGTERM (got code=${result.code} signal=${result.signal}); stderr=${stderr}`);
    assert.ok(stdout.includes('"event":"up"'), "up event emitted");
    assert.ok(stdout.includes('"event":"stopped"'), "stopped event emitted");
    assert.ok(stdout.includes('"signal":"SIGTERM"'), "stopped event names the signal");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work up: SIGTERM while a tick is in flight waits for the tick and still emits stopped", async () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    const workdir = path.join(root, "cwd");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(workdir, { recursive: true });
    const spec = JSON.stringify({ command: process.execPath, args: [FAKE_AGENT, "--mode=normal"], harness: "fake" });
    const agentLog = path.join(root, "agent.log");
    const env = cleanEnv({
      HOME: home,
      FACET_HOME: home,
      FACET_ROOT: root,
      FACET_WORK_ACP_SPEC: spec,
      FAKE_ACP_LOG: agentLog,
      FAKE_ACP_PARK_MS: "1200",
      PLATFORM_DATA_DIR: path.join(root, "platform"),
    });
    const nowMs = Date.now();
    const cardPath = path.join(root, "due-now.json");
    fs.writeFileSync(cardPath, JSON.stringify(card("due-now", {
      input: { prompt: "say ok", cwd: workdir },
      cadence: { at: iso(nowMs - 120_000) },
    })));
    // Declare "in the past" so the task's due instant is already reached when
    // `up` boots: the boot tick fires the real ACP agent immediately.
    const decl = runCli(["work", "declare", "--card", cardPath, "--now", iso(nowMs - 180_000)], { env });
    assert.equal(decl.code, 0, decl.stderr);

    const child = spawn(process.execPath, [CLI, "work", "up", "--interval-ms", "100"], { cwd: REPO_ROOT, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });

    // Wait until the ACP agent has received the prompt — the tick is in flight.
    const deadline = Date.now() + 8_000;
    let inFlight = false;
    while (Date.now() < deadline) {
      if (fs.existsSync(agentLog) && fs.readFileSync(agentLog, "utf8").includes('"event":"session/prompt"')) {
        inFlight = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(inFlight, `tick never reached the ACP agent; stdout=${stdout}\nstderr=${stderr}`);
    // Send SIGTERM while the agent is still parked mid-turn.
    child.kill("SIGTERM");

    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* gone */ }
        reject(new Error(`up did not exit after SIGTERM during in-flight tick; stdout=${stdout}\nstderr=${stderr}`));
      }, 10_000);
      child.on("error", (err) => { clearTimeout(timer); reject(err); });
      child.on("exit", (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });

    assert.equal(result.code, 0, `up must exit 0 after in-flight tick + SIGTERM; stderr=${stderr}`);
    assert.ok(stdout.includes('"event":"up"'), "up event emitted");
    assert.ok(stdout.includes('"event":"tick"'), "in-flight tick still logged its settlement");
    assert.ok(stdout.includes('"event":"stopped"'), "stopped event emitted even while a tick was in flight");
    assert.ok(stdout.includes('"signal":"SIGTERM"'), "stopped event names the signal");
    assert.ok(
      stdout.indexOf('"event":"stopped"') > stdout.indexOf('"event":"tick"'),
      `stopped must come after the in-flight tick settled; stdout=${stdout}`,
    );
    assert.ok(stdout.includes('"taskId":"due-now"'), `the in-flight tick recorded its settlement; stdout=${stdout}\nstderr=${stderr}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
// ── Fleet mode through the CLI: --node / --capabilities / nodes ─────────────

test("facet work --node: two nodes tick the same root — per-node tick leases, the task runs once; `nodes` lists both", async () => {
  const root = tempRoot();
  try {
    const rootFlag = ["--root", root];
    const decl = makeDeps({ harnessAvailability: { available: true }, openSession: async () => fakeSession({ text: "fleet ok" }) });
    const rcDecl = await workMain(["declare", "--card", JSON.stringify(card("fleet-one", { cadence: recurringCadence() })), "--now", T0_ISO, ...rootFlag], decl.deps);
    assert.equal(rcDecl, 0, decl.errors.join("\n"));

    const slowDeps = (logs, errors) => ({
      env: { FACET_WORK_STORE_BACKEND: "sqlite" },
      harnessAvailability: { available: true },
      openSession: async () => fakeSession({ text: "fleet ok", delayMs: 100 }),
      log: (line) => logs.push(String(line)),
      logError: (line) => errors.push(String(line)),
    });
    const logsA = []; const logsB = []; const errA = []; const errB = [];
    const [rcA, rcB] = await Promise.all([
      workMain(["tick", "--once", "--now", iso(T0 + MIN), "--node", "win-a", "--capabilities", "windows,git", ...rootFlag], slowDeps(logsA, errA)),
      workMain(["tick", "--once", "--now", iso(T0 + MIN), "--node", "win-b", "--capabilities", "windows", ...rootFlag], slowDeps(logsB, errB)),
    ]);
    assert.equal(rcA, 0, errA.join("\n"));
    assert.equal(rcB, 0, errB.join("\n"));
    const payloads = [payloadOf(logsA), payloadOf(logsB)];
    assert.ok(payloads.every((p) => p.ok === true), `each node has its own tick lease (no cross-node BUSY): ${JSON.stringify(payloads)}`);
    assert.equal(payloads[0].node, "win-a");
    assert.equal(payloads[1].node, "win-b");
    const settled = payloads.flatMap((p) => p.settled).filter((item) => !item.skipped);
    assert.equal(settled.length, 1, "exactly one node settled the task");
    assert.equal(settled[0].state, "committed");
    assert.equal(payloads.flatMap((p) => p.triggers).length, 1);

    const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
    try {
      assert.equal(store.listRecords("run", { taskId: "fleet-one" }).length, 1);
      assert.equal(store.listRecords("ledger", { taskId: "fleet-one" }).length, 1);
    } finally {
      store.close();
    }

    const nodesOut = makeDeps({ env: {} });
    const rcNodes = await workMain(["nodes", "--json", "--now", iso(T0 + MIN + 1000), ...rootFlag], nodesOut.deps);
    assert.equal(rcNodes, 0, nodesOut.errors.join("\n"));
    const nodesPayload = payloadOf(nodesOut.logs);
    assert.equal(nodesPayload.count, 2);
    const a = nodesPayload.nodes.find((n) => n.nodeId === "win-a");
    assert.deepEqual(a.capabilities, ["git", "windows"]);
    assert.equal(a.status, "online");
    assert.equal(a.heartbeatAt, T0 + MIN);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work --store: a shared PG ledger carries declare → node tick → ledger read across CLI calls", { skip: process.env.FACET_WORK_STORE_TEST_URL ? false : "FACET_WORK_STORE_TEST_URL not set — postgres not exercised" }, async () => {
  const url = process.env.FACET_WORK_STORE_TEST_URL;
  const space = `fleet-cli-${process.pid}-${Date.now().toString(36)}`;
  const taskId = `fleet-pg-${process.pid}-${Date.now().toString(36)}`;
  const flags = ["--store", url, "--space", space];
  const deps = makeDeps({ harnessAvailability: { available: true }, openSession: async () => fakeSession({ text: "pg ok" }) });
  const rcDecl = await workMain(["declare", "--card", JSON.stringify(card(taskId, { cadence: { at: iso(T0 + MIN) } })), "--now", T0_ISO, ...flags], deps.deps);
  assert.equal(rcDecl, 0, deps.errors.join("\n"));
  assert.equal(payloadOf(deps.logs).backend, "postgres");

  const tickDeps = makeDeps({ harnessAvailability: { available: true }, openSession: async () => fakeSession({ text: "pg ok" }) });
  const rcTick = await workMain(["tick", "--once", "--now", iso(T0 + MIN), "--node", "win-xinru2", "--capabilities", "windows,harness", ...flags], tickDeps.deps);
  assert.equal(rcTick, 0, tickDeps.errors.join("\n"));
  const tick = payloadOf(tickDeps.logs);
  assert.equal(tick.ok, true);
  assert.equal(tick.backend, "postgres");
  assert.deepEqual(tick.settled.map((item) => [item.taskId, item.state]), [[taskId, "committed"]]);

  // A second connection (another machine's view) reads the same ledger.
  const store = createWorkStore({ url });
  try {
    assert.equal(store.getTask(taskId).state, "committed");
    const run = store.listRecords("run", { taskId });
    assert.equal(run.length, 1);
    const node = store.getNode("win-xinru2");
    assert.ok(node && node.capabilities.includes("windows"));
  } finally {
    store.close();
  }
});
// ── steward-duty executor (openspec: facet-work-duty-executor 1.2) ──────────
// The duty executor ships BESIDE the plain harness one and is selected by
// `requires.capabilities`, not by card shape: a card declaring
// capabilities=["steward-duty"] must land on it, and a plain prompt card must
// keep landing on "harness" without ever touching the duty seam.

function dutyPack(dir, { withPlanner = true } = {}) {
  const packDir = path.join(dir, "duty-pack");
  fs.mkdirSync(packDir, { recursive: true });
  const agents = [
    ...(withPlanner ? [{
      id: "planner",
      name: "值守规划岗",
      persona: "你是值守规划岗：只读巡检，只输出 JSON 判词。",
      serving: { card: { skills: [{ id: "watch.observe" }, { id: "watch.report" }] } },
    }] : []),
    { id: "steward", name: "主理人", persona: "你是主理人。", serving: { card: { skills: [{ id: "watch.escalate" }] } } },
  ];
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "duty-pack", name: "值守包", version: "1.0.0", agents, skills: [], mcpServers: [],
  }, null, 2));
  return packDir;
}

function dutyVerdict(status = "healthy") {
  return {
    status,
    summary: status === "healthy" ? "泵心跳新鲜" : "泵心跳 16 分钟未更新",
    evidence: [{ command: "read pump.heartbeat", result: "age=120ms" }],
    changes: [],
    escalate: status === "issue" ? { to: "steward", reason: "泵可能停摆", options: ["重启泵"] } : null,
    needsUserDecision: status === "issue",
  };
}

function dutyCard(id, { cwd, pack } = {}) {
  return {
    schema: "run-card/1",
    id,
    // the kernel's run-card contract requires input.prompt on every card; a
    // duty card carries both and the executor turns the ROUND's duty prompt.
    input: { prompt: "tide-watch 值守：只读巡检并按 runbook 输出 JSON 判词", duty: { duty: "tide-watch", pack, fixture: { heartbeatAgeMs: 120, diskFreeGb: 14 } }, cwd },
    requires: { kinds: ["harness"], capabilities: ["steward-duty"] },
    acceptance: [{ id: "dutied", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
  };
}

test("facet work: duty card runs on the built-in steward-duty executor and commits on the verdict", async () => {
  const root = tempRoot("facet-work-duty-cli-");
  try {
    const reports = path.join(root, "reports");
    const pack = dutyPack(root);
    const verdict = dutyVerdict("healthy");
    const cardDoc = dutyCard("duty-life", { cwd: root, pack });

    const calls = { ctxs: [] };
    const base = {
      harnessAvailability: { available: true, source: "test" },
      env: { STEWARD_DUTY_REPORT_DIR: reports, FACET_WORK_STORE_BACKEND: "sqlite" },
      dutyOpenSession: async (ctx) => {
        calls.ctxs.push(ctx);
        return {
          chat: { ok: true, exitCode: 0, elapsedMs: 5, harness: "fake" },
          session: { async turn() { return { text: JSON.stringify(verdict), stopReason: "end_turn" }; } },
        };
      },
      // the plain seam must NOT be used for a duty card
      openSession: async () => { throw new Error("plain harness executor was chosen for a duty card"); },
    };
    const rootFlag = ["--root", root];

    const setup = makeDeps(base);
    const rcDecl = await workMain(["declare", "--card", JSON.stringify(cardDoc), "--now", T0_ISO, ...rootFlag], setup.deps);
    assert.equal(rcDecl, 0, JSON.stringify(setup.errors));
    assert.equal(payloadOf(setup.logs).task.id, "duty-life");

    const run = makeDeps(base);
    const rcRun = await workMain(["run-now", "duty-life", "--now", iso(T0 + 30_000), ...rootFlag], run.deps);
    assert.equal(rcRun, 0, JSON.stringify(run.errors));
    const ran = payloadOf(run.logs);
    assert.equal(ran.ok, true);
    assert.equal(ran.state, "committed");
    assert.equal(ran.verdict, "pass");
    assert.equal(ran.executor, "steward-duty", "the duty card landed on the steward-duty executor");
    assert.equal(calls.ctxs.length, 1);
    assert.match(calls.ctxs[0].prompt, /值守任务/);

    // one auditable report on disk, and the ledger names the same executor
    const reportFiles = fs.readdirSync(reports).filter((f) => f.endsWith(".json"));
    assert.equal(reportFiles.length, 1, `expected one duty report, got ${reportFiles.join(",")}`);
    const report = JSON.parse(fs.readFileSync(path.join(reports, reportFiles[0]), "utf8"));
    assert.equal(report.schema, "steward-duty-report/1");
    assert.equal(report.planned.assignee.id, "planner");
    assert.equal(report.verdict.status, "healthy");

    const led = makeDeps();
    const rcLed = await workMain(["ledger", "--task", "duty-life", ...rootFlag], led.deps);
    assert.equal(rcLed, 0);
    const ledgerRow = payloadOf(led.logs).ledger[0];
    assert.equal(ledgerRow.executor, "steward-duty");
    assert.equal(ledgerRow.kind, "harness");
    assert.equal(ledgerRow.outcome, "pass");
    assert.match(String(ledgerRow.output), /^\[healthy\] 泵心跳新鲜/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work: issue verdict commits (execution succeeded) and is never rewritten to healthy", async () => {
  const root = tempRoot("facet-work-duty-cli-");
  try {
    const reports = path.join(root, "reports");
    const pack = dutyPack(root);
    const issue = dutyVerdict("issue");
    const base = {
      harnessAvailability: { available: true, source: "test" },
      env: { STEWARD_DUTY_REPORT_DIR: reports, FACET_WORK_STORE_BACKEND: "sqlite" },
      dutyOpenSession: async () => ({
        chat: { ok: true, exitCode: 0, elapsedMs: 5, harness: "fake" },
        session: { async turn() { return { text: JSON.stringify(issue), stopReason: "end_turn" }; } },
      }),
    };
    const rootFlag = ["--root", root];

    const setup = makeDeps(base);
    const rc = await workMain(["declare", "--card", JSON.stringify(dutyCard("duty-issue", { cwd: root, pack })), "--now", T0_ISO, ...rootFlag], setup.deps);
    assert.equal(rc, 0, JSON.stringify(setup.errors));

    const run = makeDeps(base);
    const rcRun = await workMain(["run-now", "duty-issue", "--now", iso(T0 + 30_000), ...rootFlag], run.deps);
    assert.equal(rcRun, 0, JSON.stringify(run.errors));
    const ran = payloadOf(run.logs);
    assert.equal(ran.state, "committed", "issue is an execution success");
    assert.equal(ran.executor, "steward-duty");

    const reportFiles = fs.readdirSync(reports).filter((f) => f.endsWith(".json"));
    assert.equal(reportFiles.length, 1);
    const report = JSON.parse(fs.readFileSync(path.join(reports, reportFiles[0]), "utf8"));
    assert.equal(report.verdict.status, "issue");
    assert.deepEqual(report.verdict.output.escalate, issue.escalate);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work: a duty card with no eligible role fails before opening a session (predicate_failed)", async () => {
  const root = tempRoot("facet-work-duty-cli-");
  try {
    const reports = path.join(root, "reports");
    const pack = dutyPack(root, { withPlanner: false });
    const calls = { ctxs: [] };
    const base = {
      harnessAvailability: { available: true, source: "test" },
      env: { STEWARD_DUTY_REPORT_DIR: reports, FACET_WORK_STORE_BACKEND: "sqlite" },
      dutyOpenSession: async (ctx) => { calls.ctxs.push(ctx); throw new Error("must not be opened"); },
    };
    const rootFlag = ["--root", root];

    const setup = makeDeps(base);
    const rc = await workMain(["declare", "--card", JSON.stringify(dutyCard("duty-norole", { cwd: root, pack })), "--now", T0_ISO, ...rootFlag], setup.deps);
    assert.equal(rc, 0, JSON.stringify(setup.errors));

    const run = makeDeps(base);
    const rcRun = await workMain(["run-now", "duty-norole", "--now", iso(T0 + 30_000), ...rootFlag], run.deps);
    assert.equal(rcRun, 0, JSON.stringify(run.errors));
    const ran = payloadOf(run.logs);
    assert.equal(ran.ok, true);
    assert.equal(ran.verdict, "fail", "NO_ELIGIBLE_ROLE is not a pass");
    assert.equal(ran.state, "predicate_failed");
    assert.equal(ran.executor, "steward-duty");
    assert.equal(calls.ctxs.length, 0, "no ACP session for a role that does not exist");
    assert.equal(fs.existsSync(reports), false, "no report without a verdict");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work: a plain input.prompt harness card still uses the harness executor and never touches the duty seam", async () => {
  const root = tempRoot("facet-work-duty-cli-");
  try {
    const calls = { turns: [] };
    const dutyCalls = { ctxs: [] };
    const base = {
      harnessAvailability: { available: true, source: "test" },
      openSession: async () => fakeSession({ text: "plain ok", calls }),
      dutyOpenSession: async (ctx) => { dutyCalls.ctxs.push(ctx); throw new Error("duty seam used for a plain card"); },
    };
    const rootFlag = ["--root", root];

    const setup = makeDeps(base);
    const rc = await workMain(["declare", "--card", JSON.stringify(card("plain-card")), "--now", T0_ISO, ...rootFlag], setup.deps);
    assert.equal(rc, 0, JSON.stringify(setup.errors));

    const run = makeDeps(base);
    const rcRun = await workMain(["run-now", "plain-card", "--now", iso(T0 + 30_000), ...rootFlag], run.deps);
    assert.equal(rcRun, 0, JSON.stringify(run.errors));
    const ran = payloadOf(run.logs);
    assert.equal(ran.state, "committed");
    assert.equal(ran.executor, "harness", "plain cards keep the original executor");
    assert.equal(calls.turns.length, 1);
    assert.equal(calls.turns[0].prompt, "say ok");
    assert.equal(dutyCalls.ctxs.length, 0, "the duty seam is never opened for a plain card");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work CLI e2e: a duty card through facet.js opens a pack+role ACP session and commits", () => {
  const root = tempRoot("facet-work-duty-e2e-");
  try {
    const home = path.join(root, "home");
    const reports = path.join(root, "reports");
    fs.mkdirSync(home, { recursive: true });
    const pack = dutyPack(root);
    const verdict = dutyVerdict("healthy");
    // The repo's fake ACP agent: no network, no model. It appends an mcp= tag
    // whenever session/new carries MCP rows; this e2e test is about the duty
    // contract/report path (Core auto-mount is covered in work-session tests),
    // so disable the automatic facet-core row to keep the reply exact JSON.
    const spec = JSON.stringify({ command: process.execPath, args: [FAKE_AGENT, "--mode=normal"] });
    const env = {
      FACET_ROOT: root,
      HOME: home,
      FACET_HOME: home,
      PLATFORM_DATA_DIR: path.join(root, "platform"),
      FACET_WORK_ACP_SPEC: spec,
      FAKE_ACP_REPLY: JSON.stringify(verdict),
      STEWARD_DUTY_REPORT_DIR: reports,
      FACET_CORE_MCP: "0",
    };

    const decl = runCli(["work", "declare", "--card", JSON.stringify(dutyCard("duty-e2e", { cwd: root, pack })), "--now", T0_ISO], { env });
    assert.equal(decl.code, 0, decl.stderr);

    // The fleet duty node declares `--capabilities steward-duty`; the plain
    // "harness" executor must still not steal the duty card by name ordering.
    const run = runCli(["work", "run-now", "duty-e2e", "--json", "--now", iso(T0 + MIN), "--capabilities", "steward-duty"], { env });
    assert.equal(run.code, 0, run.stderr);
    const ran = lastJson(run.stdout);
    assert.equal(ran.ok, true);
    assert.equal(ran.state, "committed", `expected committed, got ${JSON.stringify(ran)}`);
    assert.equal(ran.verdict, "pass");
    assert.equal(ran.executor, "steward-duty", "facet.js hands the duty card to the steward-duty executor");

    const reportFiles = fs.readdirSync(reports).filter((f) => f.endsWith(".json"));
    assert.equal(reportFiles.length, 1, `expected one report, got ${reportFiles.join(",")}`);
    const report = JSON.parse(fs.readFileSync(path.join(reports, reportFiles[0]), "utf8"));
    assert.equal(report.schema, "steward-duty-report/1");
    assert.equal(report.planned.assignee.id, "planner");
    assert.equal(report.verdict.status, "healthy");
    assert.equal(report.chat.ok, true);

    // the pack+role context really reached the CLI path: the session ran the
    // planner's duty prompt (the round builds it, not the card's input.prompt)
    const shown = runCli(["work", "show", "duty-e2e", "--json"], { env });
    assert.equal(shown.code, 0, shown.stderr);
    const task = lastJson(shown.stdout).task;
    assert.equal(task.lastRunState, "committed");
    assert.equal(task.card.input.prompt.startsWith("tide-watch 值守"), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


// ── deterministic tool executor (facet work × fd-open-data crawl cards) ─────

function crawlCard(overrides = {}) {
  return {
    schema: "run-card/1",
    id: "fd-crawl-task-7",
    title: "本地采集：试点价格",
    input: {
      prompt: "执行本地采集任务 #7（试点价格），排期 每天 22:00 UTC",
      arguments: { owner_kind: "internal", owner_id: "team-a", task_id: 7 },
    },
    requires: { kinds: ["tool"], capabilities: ["crawl-run"] },
    acceptance: [{ id: "crawl-delivered", kind: "output-contains", expect: "delivered" }],
    deadline: { seconds_max: 900 },
    cadence: { cron: "0 22 * * *", tz: "UTC" },
    ...overrides,
  };
}

test("facet work tool executor: FACET_WORK_TOOL_ENDPOINT registers a kind=tool executor; a crawl-run card runs ONE JSON-RPC tools/call and commits", async () => {
  const root = tempRoot();
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: parsed });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: parsed.id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ status: "delivered", task_id: 7, rows: 3 }) }],
          isError: false,
        },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/local/rpc`;
  try {
    const rootFlag = ["--root", root];
    // No ACP harness on this host: env has only the tool executor vars, so
    // detectWorkHarnessAvailability finds nothing — the tool executor must
    // still register or a crawl card could never run here.
    const env = {
      FACET_WORK_TOOL_ENDPOINT: endpoint,
      FACET_WORK_TOOL_CAPABILITIES: "crawl-run",
      FACET_WORK_TOOL_TOKEN: "t0ken",
    };

    const declare = makeDeps({ env });
    let rc = await workMain(["declare", "--card", JSON.stringify(crawlCard()), "--now", T0_ISO, ...rootFlag], declare.deps);
    assert.equal(rc, 0, declare.errors.join("\n"));
    assert.equal(payloadOf(declare.logs).task.nextAt, "2026-12-23T22:00:00.000Z");

    // before the cron window: nothing due, zero requests
    const early = makeDeps({ env });
    rc = await workMain(["tick", "--once", "--now", iso(T0 + 60_000), ...rootFlag], early.deps);
    assert.equal(rc, 0);
    assert.equal(payloadOf(early.logs).triggers.length, 0);
    assert.equal(requests.length, 0);

    // at the window: matched by requires {kinds:[tool], capabilities:[crawl-run]}
    const due = makeDeps({ env });
    rc = await workMain(["tick", "--once", "--now", "2026-12-23T22:00:05.000Z", ...rootFlag], due.deps);
    assert.equal(rc, 0, due.errors.join("\n"));
    const tick = payloadOf(due.logs);
    assert.equal(tick.ok, true);
    assert.equal(tick.triggers.length, 1);
    assert.equal(tick.settled[0].state, "committed");
    assert.equal(tick.settled[0].verdict, "pass");
    assert.equal(tick.settled[0].executor, "tool");

    assert.equal(requests.length, 1, "one tool card execution = one POST, no session handshake");
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, "/local/rpc");
    assert.equal(requests[0].auth, "Bearer t0ken");
    assert.equal(requests[0].body.jsonrpc, "2.0");
    assert.equal(requests[0].body.method, "tools/call");
    assert.equal(requests[0].body.params.name, "crawl_run_task");
    assert.deepEqual(requests[0].body.params.arguments, crawlCard().input.arguments);

    const led = makeDeps({ env });
    rc = await workMain(["ledger", "--task", "fd-crawl-task-7", ...rootFlag], led.deps);
    const ledger = payloadOf(led.logs);
    assert.equal(ledger.count, 1);
    assert.equal(ledger.ledger[0].executor, "tool");
    assert.match(String(ledger.ledger[0].output), /delivered/);
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work tool executor: no endpoint → tool card settles not_executed/no_executor (never harness); bad endpoint is a usage error", async () => {
  const root = tempRoot();
  try {
    const rootFlag = ["--root", root];
    const declare = makeDeps();
    let rc = await workMain(["declare", "--card", JSON.stringify(crawlCard()), "--now", T0_ISO, ...rootFlag], declare.deps);
    assert.equal(rc, 0, declare.errors.join("\n"));

    // availability forced true (a harness exists) yet the card requires kind=tool:
    // the harness executor must not steal it.
    const tick = makeDeps({ harnessAvailability: { available: true, source: "test" } });
    rc = await workMain(["tick", "--once", "--now", "2026-12-23T22:00:05.000Z", ...rootFlag], tick.deps);
    assert.equal(rc, 0, tick.errors.join("\n"));
    const settled = payloadOf(tick.logs).settled[0];
    assert.equal(settled.state, "not_executed");
    assert.equal(settled.reason, "no_executor");

    const bad = makeDeps({ env: { FACET_WORK_TOOL_ENDPOINT: "not-a-url" } });
    rc = await workMain(["list", ...rootFlag], bad.deps);
    assert.equal(rc, 2);
    assert.equal(lastJson(bad.errors.join("\n")).error.code, "USAGE");

    // flags work without env: --tool-endpoint + --tool-capabilities
    const viaFlags = makeDeps({ env: {} });
    rc = await workMain(["list", "--tool-endpoint", "http://127.0.0.1:1/rpc", "--tool-capabilities", "crawl-run", ...rootFlag], viaFlags.deps);
    assert.equal(rc, 0, viaFlags.errors.join("\n"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("facet work node profile: --node-profile 上报 cpu/mem/disk/gpu/os 画像，gpu=1 卡片跳过无 GPU 节点并在匹配节点执行（run 事件带 node/labels）", async () => {
  const root = tempRoot();
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      requests.push(parsed);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: parsed.id,
        result: { content: [{ type: "text", text: JSON.stringify({ status: "delivered", task_id: 7, rows: 3 }) }], isError: false },
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const env = {
    FACET_WORK_TOOL_ENDPOINT: `http://127.0.0.1:${port}/local/rpc`,
    FACET_WORK_TOOL_CAPABILITIES: "crawl-run",
  };
  try {
    const rootFlag = ["--root", root];
    const gpuCard = {
      ...crawlCard({ id: "gpu-crawl-task" }),
      requires: { kinds: ["tool"], capabilities: ["crawl-run"], resources: { gpu: 1 } },
    };
    const declare = makeDeps({ env });
    let rc = await workMain(["declare", "--card", JSON.stringify(gpuCard), "--now", T0_ISO, ...rootFlag], declare.deps);
    assert.equal(rc, 0, declare.errors.join("\n"));

    // Two GPU-less nodes: the work stays queued and each tick gives the no-match reason.
    const noGpuA = '{"cpu":4,"mem":8,"disk":100,"gpu":0,"os":"linux"}';
    const noGpuB = '{"cpu":8,"mem":16,"disk":200,"gpu":0,"os":"linux"}';
    for (const [node, prof] of [["node-a", noGpuA], ["node-b", noGpuB]]) {
      const tickDeps = makeDeps({ env });
      rc = await workMain([
        "tick", "--once", "--now", "2026-12-23T22:00:05.000Z",
        "--node", node, "--capabilities", "crawl-run", "--node-profile", prof, ...rootFlag,
      ], tickDeps.deps);
      assert.equal(rc, 0, tickDeps.errors.join("\n"));
      const tick = payloadOf(tickDeps.logs);
      assert.equal(tick.triggers.length, 0);
      assert.equal(tick.skipped.length, 1);
      assert.equal(tick.skipped[0].taskId, "gpu-crawl-task");
      assert.equal(tick.skipped[0].reason, "no_matching_node");
      assert.deepEqual(tick.skipped[0].detail.unmatched, [{ resource: "gpu", required: 1, actual: 0 }]);
      assert.equal(tick.skipped[0].detail.node, node);
      assert.equal(tick.skipped[0].detail.labels.gpu, "0");
      assert.equal(requests.length, 0, "GPU-less nodes never execute the gpu=1 work");
    }
    const pending = makeDeps({ env });
    rc = await workMain(["show", "gpu-crawl-task", ...rootFlag], pending.deps);
    assert.equal(rc, 0, pending.errors.join("\n"));
    assert.equal(payloadOf(pending.logs).task.state, "pending");
    assert.equal(payloadOf(pending.logs).task.runs, 0);

    // A matching node comes online: profile reported via env FACET_WORK_NODE_PROFILE.
    const gpuProfile = '{"cpu":8,"mem":16,"disk":200,"gpu":1,"os":"linux"}';
    const gpuTick = makeDeps({ env: { ...env, FACET_WORK_NODE_PROFILE: gpuProfile } });
    rc = await workMain([
      "tick", "--once", "--now", "2026-12-23T22:00:05.000Z",
      "--node", "node-gpu", "--capabilities", "crawl-run", ...rootFlag,
    ], gpuTick.deps);
    assert.equal(rc, 0, gpuTick.errors.join("\n"));
    const tick = payloadOf(gpuTick.logs);
    assert.equal(tick.triggers.length, 1);
    assert.equal(tick.settled[0].state, "committed");
    assert.equal(tick.settled[0].executor, "tool");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "tools/call");

    // nodes shows the reported profile + labels of both GPU-less and matching nodes.
    const nodesDeps = makeDeps({ env });
    rc = await workMain(["nodes", "--now", "2026-12-23T22:00:10.000Z", ...rootFlag], nodesDeps.deps);
    assert.equal(rc, 0, nodesDeps.errors.join("\n"));
    const nodes = payloadOf(nodesDeps.logs).nodes;
    const byId = Object.fromEntries(nodes.map((n) => [n.nodeId, n]));
    assert.deepEqual(byId["node-a"].profile, { cpu: 4, mem: 8, disk: 100, gpu: 0, os: "linux" });
    assert.deepEqual(byId["node-a"].labels, { cpu: "4", mem: "8", disk: "100", gpu: "0", os: "linux" });
    assert.equal(byId["node-gpu"].labels.gpu, "1");
    assert.equal(byId["node-gpu"].status, "online");

    // The run event persisted in the real work store records node and labels.
    const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
    try {
      const runs = store.listRecords("run", { taskId: "gpu-crawl-task" });
      assert.equal(runs.length, 1);
      assert.equal(runs[0].state, "committed");
      assert.equal(runs[0].node, "node-gpu");
      assert.deepEqual(runs[0].labels, { cpu: "8", mem: "16", disk: "200", gpu: "1", os: "linux" });
    } finally {
      store.close();
    }

    // Malformed --node-profile / env fails closed (usage error, no silent default).
    const bad = makeDeps({ env: { ...env, FACET_WORK_NODE_PROFILE: "{not json" } });
    rc = await workMain(["nodes", ...rootFlag], bad.deps);
    assert.equal(rc, 2);
    assert.equal(lastJson(bad.errors.join("\n")).error.code, "USAGE");
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
