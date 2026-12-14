// tide-budget-enforcement 4.2 — concurrency fixture (process-level).
//
//   node --test openspec/changes/archive/2026-12-11-tide-budget-enforcement/notes/4.2-concurrency-fixture.test.mjs
//
// One REAL `tide-run-backlog.mjs` process and one in-process conductor round
// (`runConductorRound` from server/tide-conductor.js) share ONE sqlite ledger at
// the same time. Each path runs a fake turn that holds for ~9s, so the overlap
// window is wide enough to sample.
//
// The assertion is the aggregation contract, not a count of either path:
//   live(sessionBudgetStatus) == live(SELECT COUNT(*) WHERE closed_at IS NULL)
//   == 2 with one row from each path — same table, same predicate.
//
// NOTE: this is local fixture evidence. Task 4.2 stays UNTICKED in tasks.md: the
// board classifies it as environment-gated (real conductor + dispatch round on a
// machine with real harnesses). This file is what the env round re-runs.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";

// Walk up to the repo root instead of counting `../`: this file moves one level
// deeper when the change is archived (notes/ -> archive/<date>-<id>/notes/).
function findRepo(start) {
  for (let d = start; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, "lib", "wave-ledger.js")) && fs.existsSync(path.join(d, "package.json"))) return d;
    if (path.dirname(d) === d) throw new Error(`repo root not found above ${start}`);
  }
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = findRepo(HERE);
const load = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const {
  configureWaveLedgerDb,
  createWave,
  offerTask,
  sessionBudgetStatus,
  listBudgetRefusals,
} = await load("lib/wave-ledger.js");
const { buildTideTaskCard } = await load("server/tide-task-card.js");
const { registerTideCard } = await load("server/tide-dispatch.js");
const { runConductorRound } = await load("server/tide-conductor.js");
const SCRIPT = path.join(REPO, "scripts", "tide-run-backlog.mjs");
const CLI = path.join(REPO, "scripts", "tide.mjs");
const CHANGE = "budget-4-2-fixture";
const BACKLOG_TASK = `bl-${CHANGE}`;
const CONDUCTOR_TASK = "task-4-2-conductor";
const HOLD_MS = 9000;
const LIMITS = { maxLive: 7, maxNewPerHour: 20, maxChildrenPerSession: 4, windowMs: 3600_000 };
const LIMIT_ENV = {
  TIDE_SESSION_MAX_LIVE: String(LIMITS.maxLive),
  TIDE_SESSION_MAX_PER_HOUR: String(LIMITS.maxNewPerHour),
  TIDE_SESSION_MAX_CHILDREN: String(LIMITS.maxChildrenPerSession),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fixtureRepo(root) {
  const work = path.join(root, "repo");
  fs.mkdirSync(work, { recursive: true });
  const git = (args) => execFileSync("git", args, { cwd: work, encoding: "utf8" });
  git(["init", "-q"]);
  git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
  const dir = path.join(work, "openspec", "changes", CHANGE);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "tasks.md"), "# Tasks\n\n- [ ] 1.1 fixture task for 4.2\n");
  return work;
}

function fakeFacet(root) {
  const file = path.join(root, "fake-facet.mjs");
  fs.writeFileSync(file, `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
const i = process.argv.indexOf("--work");
const work = i >= 0 ? process.argv[i + 1] : process.cwd();
await new Promise((r) => setTimeout(r, ${HOLD_MS}));
const name = "fixture-deliverable-" + process.pid + ".txt";
writeFileSync(path.join(work, name), "4.2 fixture turn\\n");
try {
  execFileSync("git", ["-C", work, "add", name], { stdio: "ignore" });
  execFileSync("git", ["-C", work, "-c", "user.email=fake@tide", "-c", "user.name=fake", "commit", "-q", "-m", "fixture deliverable"], { stdio: "ignore" });
} catch {}
console.log(JSON.stringify({ ok: true, text: "fixture done", stopReason: "end_turn", sessionId: "fixture-" + process.pid }));
`);
  return file;
}

test("conductor + run-backlog 进程级并发：live 聚合同表同谓词", { timeout: 180_000 }, async () => {
  // The gate is not what this fixture judges; keep the legacy settle path.
  process.env.GATE_WIRE_DISABLED = "1";
  process.env.TIDE_CONVERGENCE_ROUNDS = "1";

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-4-2-"));
  const work = fixtureRepo(root);
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const fake = fakeFacet(root);
  const db = path.join(root, "tide.db");
  process.env.FACET_HOME = home;

  // One ledger for both paths. The conductor side works in THIS process.
  configureWaveLedgerDb(db);
  const w = createWave({ capacity: 3, wipMultiplier: 2, customId: `w-4-2-${Date.now()}` });
  const card = buildTideTaskCard({
    taskId: CONDUCTOR_TASK,
    title: "conductor side",
    prompt: "p",
    waveId: w.waveId,
    changeId: CHANGE,
    repo: work,
    baseSha: "a".repeat(40),
    branch: "b",
    fileWhitelist: ["f.js"],
    acceptance: [{ kind: "output-contains", expect: "ok" }],
    deadlineSeconds: 120,
  });
  registerTideCard(card);
  offerTask(CONDUCTOR_TASK);

  const childEnv = {
    ...process.env,
    ...LIMIT_ENV,
    FACET_BIN: fake,
    FACET_HOME: home,
    GATE_WIRE_DISABLED: "1",
    TIDE_CONVERGENCE_ROUNDS: "1",
  };
  const child = spawn(
    process.execPath,
    [SCRIPT, "--changes", CHANGE, "--repo", work, "--cwd", work, "--db", db,
      "--harness", "doubao", "--limit", "1", "--allow-in-flight", "--no-role"],
    { cwd: work, env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
  );
  let childOut = "";
  child.stdout.on("data", (d) => { childOut += d; });
  child.stderr.on("data", (d) => { childOut += d; });
  const childExited = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));

  const poll = new Database(db);
  poll.pragma("busy_timeout = 10000");
  const openRows = () =>
    poll.prepare("SELECT task_id, agent, opened_at, closed_at FROM session_budget WHERE closed_at IS NULL ORDER BY task_id").all();
  const countAll = () => poll.prepare("SELECT COUNT(*) AS n FROM session_budget").get().n;
  const waitFor = async (pred, what) => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (pred()) return;
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${what}\n${childOut}`);
  };

  try {
    // 1) Backlog path admits first (real process, cross-process row).
    await waitFor(() => openRows().some((r) => r.task_id === BACKLOG_TASK), "run-backlog admit");

    // 2) Conductor path admits in THIS process while the backlog turn is open.
    let conductorHolds = false;
    const managerRunner = {
      async runTask() {
        return { text: JSON.stringify({ chosen: [CONDUCTOR_TASK], reason: "concurrency fixture" }) };
      },
    };
    const workerRunner = {
      async runTask() {
        conductorHolds = true;
        await sleep(HOLD_MS);
        return { text: "work done", usage: {} };
      },
    };
    const roundP = runConductorRound({
      waveId: w.waveId,
      managerRunner,
      workerRunner,
      limits: LIMITS,
      heartbeatMs: 0,
    });

    // 3) Sample the overlap: two open rows, one per path.
    await waitFor(() => openRows().length === 2 && conductorHolds, "both paths in flight");
    const live = sessionBudgetStatus({ limits: LIMITS }).live; // library read (conductor process)
    const sqlLive = poll.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n;
    const rows = openRows();
    const cli = execFileSync(process.execPath, [CLI, "budget", "status", "--db", db], {
      cwd: work,
      encoding: "utf8",
      env: { ...process.env, ...LIMIT_ENV, FACET_HOME: home },
    });
    const snapshot = {
      at: new Date().toISOString(),
      live,
      sqlLive,
      totalRows: countAll(),
      openRows: rows.map((r) => ({ taskId: r.task_id, agent: r.agent })),
      cliStatus: cli.trim(),
      backlogRowSeenByConductorProcess: rows.some((r) => r.task_id === BACKLOG_TASK),
      conductorRowSeenByBacklogDbFile: rows.some((r) => r.task_id === CONDUCTOR_TASK),
    };
    fs.writeFileSync(path.join(HERE, "4.2-concurrency-snapshot.json"), `${JSON.stringify(snapshot, null, 2)}\n`);

    // Same table, same predicate: the library read and the raw SQL agree, and
    // each path owns exactly one of the two rows.
    assert.equal(live, 2, `sessionBudgetStatus().live (${live}) != 2\n${cli}`);
    assert.equal(sqlLive, live, "raw SQL live differs from sessionBudgetStatus()");
    assert.deepEqual(rows.map((r) => r.task_id), [BACKLOG_TASK, CONDUCTOR_TASK].sort());
    assert.deepEqual(rows.map((r) => r.agent).sort(), ["doubao", "tide-worker"]);
    assert.match(cli, /tide budget: free=5 /, "7-slot budget sees both live sessions");

    // 4) Both settle; nothing leaks.
    const round = await roundP;
    const childExit = await childExited;
    await waitFor(() => openRows().length === 0, "both paths closed");
    const after = sessionBudgetStatus({ limits: LIMITS });
    const refusals = listBudgetRefusals({ limit: 5 });
    const allRows = poll.prepare("SELECT task_id, agent, closed_at FROM session_budget ORDER BY task_id").all();

    assert.equal(round.dispatched, 1, "conductor really dispatched its task");
    assert.equal(round.budgetRefusals.length, 0);
    assert.ok([0, 1].includes(childExit.code), `backlog exit ${JSON.stringify(childExit)}`);
    assert.equal(after.live, 0, `live after settle (${after.live}) != 0`);
    assert.equal(refusals.length, 0, "no budget refusals on either path");
    assert.equal(allRows.length, 2);
    assert.ok(allRows.every((r) => r.closed_at != null), "every row closed");

    console.log(JSON.stringify({ ...snapshot, final: { live: after.live, rows: allRows, childExit, round: { dispatched: round.dispatched, budgetRefusals: round.budgetRefusals } } }, null, 2));
  } finally {
    poll.close();
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});
