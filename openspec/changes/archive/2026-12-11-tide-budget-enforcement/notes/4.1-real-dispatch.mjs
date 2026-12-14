#!/usr/bin/env node
// tide-budget-enforcement 4.1 — REAL dispatch evidence, isolated ledger.
//
//   node openspec/changes/archive/2026-12-11-tide-budget-enforcement/notes/4.1-real-dispatch.mjs
//
// What is real here: a real `scripts/tide-run-backlog.mjs` process builds the
// wave, admits the task into `session_budget`, claims/starts/runs/settles it
// through the normal dispatch loop, and closes the row. The only fake piece is
// the harness binary (FACET_BIN) — it sleeps 9s and leaves a commit, so the
// turn is long enough to sample the OPEN state and its deliverable probe passes.
//
// The ledger is a throwaway /tmp db and the ACP preference plane is an isolated
// FACET_HOME: the shared ~/.facet/tide.db is never opened for write.
//
// Baseline: two live + five already-closed rows opened inside the window are
// seeded first. That reproduces the operator-recorded baseline
// `free=5 perHourRemaining=13 childrenRemaining=4` and makes the +1/-1 delta
// observable on top of non-empty `live` (the same aggregation the conductor
// path shares).
//
// Exit 0 only if every assertion below holds; writes the raw outputs next to
// this file.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Walk up to the repo root instead of counting `../`: this file moves one level
// deeper when the change is archived (notes/ -> archive/<date>-<id>/notes/).
function findRepo(start) {
  for (let d = start; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, "lib", "wave-ledger.js")) && fs.existsSync(path.join(d, "package.json"))) return d;
    if (path.dirname(d) === d) throw new Error(`repo root not found above ${start}`);
  }
}
const REPO = findRepo(HERE);
const SCRIPT = path.join(REPO, "scripts", "tide-run-backlog.mjs");
const CLI = path.join(REPO, "scripts", "tide.mjs");
const CHANGE = "budget-4-1-fixture";
const TASK_ID = `bl-${CHANGE}`;
const SLEEP_MS = 9000;
const LIMIT_ENV = {
  TIDE_SESSION_MAX_LIVE: "7",
  TIDE_SESSION_MAX_PER_HOUR: "20",
  TIDE_SESSION_MAX_CHILDREN: "4",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-4-1-"));
const work = path.join(root, "repo");
const home = path.join(root, "home");
const db = path.join(root, "tide.db");
const fake = path.join(root, "fake-facet.mjs");
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(home, { recursive: true });

// ── fixture repo: one change, one checkable task ────────────────────────────
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", ...opts });
sh("git", ["init", "-q"], { cwd: work });
sh("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
const changeDir = path.join(work, "openspec", "changes", CHANGE);
fs.mkdirSync(changeDir, { recursive: true });
fs.writeFileSync(path.join(changeDir, "tasks.md"), "# Tasks\n\n- [ ] 1.1 fixture task for 4.1\n");

// A fake facet turn: 9s (sample window), then a real commit (deliverable).
fs.writeFileSync(fake, `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
const i = process.argv.indexOf("--work");
const work = i >= 0 ? process.argv[i + 1] : process.cwd();
await new Promise((r) => setTimeout(r, ${SLEEP_MS}));
const name = "fixture-deliverable-" + process.pid + ".txt";
writeFileSync(path.join(work, name), "4.1 fixture turn\\n");
try {
  execFileSync("git", ["-C", work, "add", name], { stdio: "ignore" });
  execFileSync("git", ["-C", work, "-c", "user.email=fake@tide", "-c", "user.name=fake", "commit", "-q", "-m", "fixture deliverable"], { stdio: "ignore" });
} catch {}
console.log(JSON.stringify({ ok: true, text: "fixture done", stopReason: "end_turn", sessionId: "fixture-" + process.pid }));
`);

const childEnv = {
  ...process.env,
  ...LIMIT_ENV,
  FACET_BIN: fake,
  FACET_HOME: home,
  // The fixture judges dispatch/budget, not the CI gate (same as the change's
  // own test/tide-budget-enforcement.test.mjs).
  GATE_WIRE_DISABLED: "1",
  TIDE_CONVERGENCE_ROUNDS: "1",
};

const status = () =>
  sh(process.execPath, [CLI, "budget", "status", "--db", db], { cwd: work, env: childEnv });

// ── schema, then the baseline rows ──────────────────────────────────────────
const beforePristine = status(); // creates the schema; free=7 …
const seedDb = new Database(db);
seedDb.pragma("busy_timeout = 10000");
const now = Date.now();
const ins = seedDb.prepare(
  "INSERT INTO session_budget (session_id, task_id, parent_id, agent, opened_at, closed_at) VALUES (?, ?, ?, ?, ?, ?)",
);
ins.run("seed-live-1", null, null, "seed-lane", now - 15 * 60_000, null);
ins.run("seed-live-2", null, null, "seed-lane", now - 15 * 60_000, null);
for (let i = 1; i <= 5; i += 1) ins.run(`seed-closed-${i}`, null, null, "seed-lane", now - 10 * 60_000, now - 9 * 60_000);
seedDb.close();
const before = status();

// ── the real dispatch ───────────────────────────────────────────────────────
const child = spawn(
  process.execPath,
  [
    SCRIPT,
    "--changes", CHANGE,
    "--repo", work,
    "--cwd", work,
    "--db", db,
    "--harness", "doubao",
    "--limit", "1",
    "--allow-in-flight",
    // No ../fleet-packs role pack beside this tree; the deliberate packless A/B
    // path is the supported real-dispatch escape hatch (same as the test).
    "--no-role",
  ],
  { cwd: work, env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
);
let stdout = "";
let stderr = "";
child.stdout.on("data", (d) => { stdout += d; });
child.stderr.on("data", (d) => { stderr += d; });
const exited = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));

// Poll the ledger until the dispatch's own row is OPEN, then snapshot DURING.
const poll = new Database(db);
poll.pragma("busy_timeout = 10000");
const deadline = Date.now() + 120_000;
let duringRow = null;
let during = null;
while (Date.now() < deadline) {
  const row = poll
    .prepare("SELECT session_id, task_id, parent_id, agent, opened_at, closed_at FROM session_budget WHERE task_id = ?")
    .get(TASK_ID);
  if (row && row.closed_at === null) {
    during = status();
    duringRow = row;
    break;
  }
  await sleep(120);
}
const exit = await exited;
const after = status();
const rows = poll
  .prepare("SELECT session_id, task_id, parent_id, agent, opened_at, closed_at FROM session_budget ORDER BY opened_at, session_id")
  .all();
const openCount = (at = Date.now()) =>
  poll.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n;
const finalOpen = openCount();
const refusals = poll.prepare("SELECT task_id, reason FROM session_budget_refusals").all();
const taskRow = poll
  .prepare("SELECT task_id, status, evidence_ref FROM task_ledger WHERE task_id = ?")
  .get(TASK_ID);
poll.close();

// ── assertions (the numbers, not the prose, are the judge) ──────────────────
const failures = [];
const expect = (ok, what) => { if (!ok) failures.push(what); };
const num = (s, k) => {
  const m = new RegExp(`${k}=([0-9]+)`).exec(s);
  return m ? Number(m[1]) : null;
};
expect(num(beforePristine, "free") === 7, `pristine db free=7 (got ${num(beforePristine, "free")})`);
expect(num(before, "free") === 5, `seeded before free=5 (got ${num(before, "free")})`);
expect(num(before, "perHourRemaining") === 13, `seeded before perHourRemaining=13 (got ${num(before, "perHourRemaining")})`);
expect(num(before, "childrenRemaining") === 4, `seeded before childrenRemaining=4 (got ${num(before, "childrenRemaining")})`);
expect(duringRow !== null, "the dispatched task had an OPEN session_budget row while the turn ran");
expect(num(during, "free") === 4, `during free=4 (live 2→3) (got ${num(during, "free")})`);
expect(num(after, "free") === 5, `after free=5 (live 3→2) (got ${num(after, "free")})`);
const taskRows = rows.filter((r) => r.task_id === TASK_ID);
expect(taskRows.length === 1, `exactly one session_budget row for ${TASK_ID} (got ${taskRows.length})`);
expect(taskRows[0]?.closed_at != null, "the task's budget row was CLOSED after the turn");
expect(taskRows[0]?.agent === "doubao", `agent is the resolved harness name (got ${taskRows[0]?.agent})`);
expect(finalOpen === 2, `only the two seeded live rows remain open (got ${finalOpen})`);
expect(refusals.length === 0, `no refusals (got ${refusals.map((r) => r.reason).join(",")})`);
expect(taskRow != null, `task_ledger has ${TASK_ID} (the dispatch really ran)`);

// ── evidence files ──────────────────────────────────────────────────────────
const fmt = (r) =>
  `${r.session_id}\ttask=${r.task_id ?? "-"}\tparent=${r.parent_id ?? "-"}\tagent=${r.agent ?? "-"}\topened=${new Date(r.opened_at).toISOString()}\t${r.closed_at == null ? "OPEN" : `closed=${new Date(r.closed_at).toISOString()}`}`;
const statusFile = [
  `# tide budget status — isolated ledger ${db}`,
  "",
  "## pristine (schema just created)",
  beforePristine.trimEnd(),
  "",
  "## before seed done (2 live + 7 opened-in-window)",
  before.trimEnd(),
  "",
  "## during dispatch (task row OPEN)",
  (during ?? "(never observed OPEN)").trimEnd(),
  "",
  "## after dispatch (task row CLOSED)",
  after.trimEnd(),
  "",
].join("\n");
fs.writeFileSync(path.join(HERE, "4.1-budget-status.txt"), statusFile);
fs.writeFileSync(path.join(HERE, "4.1-dispatch.log"), `$ tide-run-backlog --changes ${CHANGE} --db ${db} … --no-role\n\n[stdout]\n${stdout}\n[stderr]\n${stderr}\n[exit] ${JSON.stringify(exit)}\n`);
fs.writeFileSync(
  path.join(HERE, "4.1-session-budget.txt"),
  `session_budget rows (${db}):\n${rows.map(fmt).join("\n")}\n\nopen now: ${finalOpen}\ntask_ledger(${TASK_ID}): ${JSON.stringify(taskRow)}\nrefusals: ${JSON.stringify(refusals)}\n`,
);
const summary = {
  change: CHANGE,
  taskId: TASK_ID,
  isolated: { db, facetHome: home, sharedDbTouched: false },
  limits: { maxLive: 7, maxNewPerHour: 20, maxChildrenPerSession: 4 },
  pristine: beforePristine.trim(),
  before: before.trim(),
  during: during ? during.trim() : null,
  after: after.trim(),
  duringRow,
  taskRow,
  openAtEnd: finalOpen,
  refusals,
  childExit: exit,
  assertions: failures.length === 0 ? "PASS" : failures,
};
fs.writeFileSync(path.join(HERE, "4.1-summary.json"), `${JSON.stringify(summary, null, 2)}\n`);

console.log(statusFile);
console.log(`dispatch exit=${JSON.stringify(exit)}  task=${JSON.stringify(taskRow)}`);
console.log(failures.length === 0 ? "4.1 PASS — live +1/-1 matches session_budget" : `4.1 FAIL —\n  - ${failures.join("\n  - ")}`);
process.exit(failures.length === 0 ? 0 : 1);
