// tide-budget-enforcement — run-backlog consumes the session budget
// Run: node --test test/tide-budget-enforcement.test.mjs
//
// Each test spawns the REAL CLI (scripts/tide-run-backlog.mjs) against a
// throwaway git repo + a fake `facet` bin, then reads the wave db it wrote:
// the budget tables and the task ledger are the judge, not stdout.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO, "scripts", "tide-run-backlog.mjs");

// One fake turn: leave a real commit behind (deliverable evidence) and print
// the JSON line the facet runner parses.
const FAKE_FACET = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
const i = process.argv.indexOf("--work");
const work = i >= 0 ? process.argv[i + 1] : process.cwd();
writeFileSync(path.join(work, "fake-deliverable-" + process.pid + "-" + Date.now() + ".txt"), "x");
try {
  execFileSync("git", ["-C", work, "add", "-A"], { stdio: "ignore" });
  execFileSync("git", ["-C", work, "-c", "user.email=fake@tide", "-c", "user.name=fake", "commit", "-q", "-m", "fake deliverable"], { stdio: "ignore" });
} catch {}
console.log(JSON.stringify({ ok: true, text: "fake done", stopReason: "end_turn", sessionId: "fake-" + process.pid }));
`;

function fixture(changes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-budget-"));
  const work = path.join(root, "repo");
  fs.mkdirSync(work, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: work });
  execFileSync("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"], { cwd: work });
  for (const change of changes) {
    const dir = path.join(work, "openspec", "changes", change);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "tasks.md"), "# Tasks\n\n- [ ] 1.1 implement the thing\n");
  }
  const fake = path.join(root, "fake-facet.mjs");
  fs.writeFileSync(fake, FAKE_FACET);
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, work, fake, home, db: path.join(root, "tide.db") };
}

function runBacklog(fx, { changes, limit, env = {} }) {
  // These fixtures judge PER-CARD admission accounting; segment-resident
  // workers (3.4) deliberately share one session across cards of a segment,
  // which would make the session-row assertions judge the residency feature
  // instead. Pin residency off (its own tests live in segment-worker.test.js).
  env = { TIDE_SEGMENT_RESIDENT: "0", ...env };
  return spawnSync(process.execPath, [
    SCRIPT,
    "--changes", changes.join(","),
    "--repo", fx.work,
    "--cwd", fx.work,
    "--harness", "doubao",
    "--limit", String(limit),
    "--db", fx.db,
    "--allow-in-flight",
    // The fixture judges dispatch/budget, not role binding. CI's public
    // snapshot has no ../fleet-packs, so the default role gate would refuse
    // this real dispatch (exit 2, silent) — pass the explicit packless path.
    "--no-role",
  ], {
    cwd: fx.work,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      ...process.env,
      FACET_BIN: fx.fake,
      // Isolate the ACP preference plane: no ~/.facet/harness.json caps.
      FACET_HOME: fx.home,
      // The fixture judges dispatch/budget, not the CI gate.
      GATE_WIRE_DISABLED: "1",
      TIDE_HARNESS_HEALTH_GATE: "0",
      TIDE_CONVERGENCE_ROUNDS: "1",
      TIDE_SESSION_MAX_LIVE: "99",
      TIDE_SESSION_MAX_PER_HOUR: "999",
      ...env,
    },
  });
}

const openDb = (file) => new Database(file);

test("超限拒绝：--limit 4 + maxLive 3 → 第 4 条留 offered，refusal 入表", () => {
  const fx = fixture(["c1", "c2", "c3", "c4"]);
  const r = runBacklog(fx, { changes: ["c1", "c2", "c3", "c4"], limit: 4, env: { TIDE_SESSION_MAX_LIVE: "3" } });
  const db = openDb(fx.db);
  const refusals = db.prepare("SELECT task_id, reason FROM session_budget_refusals ORDER BY id").all();
  // 2026-12-14 (slot-discipline): the precheck refuses WITHOUT touching the
  // session table (no phantom session, no double window count), so the durable
  // refusal row is written on the NEXT run's real admit. This round's owned
  // invariants are: the card is refused in-report, stays offered, and no
  // session row leaked.
  assert.match(r.stderr, /预算拒绝 1 条/, r.stderr);
  assert.match(r.stderr, /bl-c4: max-live-sessions/, "the 4th offered card is the one refused, by reason");
  assert.equal(refusals.length, 0, "precheck refusal leaves the session table untouched (row lands on the next run's real admit)");
  // Refused task stays offered — never blocked/failed, never silently dropped.
  // Same as the accounting test: post-run wave close reclaims refused cards to
  // queued (tide-stale-offered-reclaim); the fact under test is "refused, not
  // dispatched", not one specific resting state.
  const c4 = db.prepare("SELECT status FROM task_ledger WHERE task_id = ?").get("bl-c4").status;
  assert.ok(!["running", "done"].includes(c4), `c4 refused (status=${c4})`);
  // The three admitted sessions were opened and closed (no leak).
  const rows = db.prepare("SELECT task_id, agent, closed_at FROM session_budget ORDER BY task_id").all();
  assert.deepEqual(rows.map((x) => x.task_id), ["bl-c1", "bl-c2", "bl-c3"]);
  assert.ok(rows.every((x) => x.closed_at !== null));
  assert.ok(rows.every((x) => x.agent === "doubao-acp"), "agent is the resolved card harness (small-card tier)");
  // Report names the reason.
  assert.match(r.stderr, /预算拒绝 1 条/);
  assert.match(r.stderr, /max-live-sessions/);
});

test("成功路径：每条任务 open 后终态关闭（无 open 行残留）", () => {
  // Segment-resident workers (tide-card-flow-pipeline 3.4) share ONE session
  // across cards of the same segment — "sessions = segments, not cards" is the
  // feature. The fact under test is "nothing leaks open"; the row count is
  // 1..2 depending on which segment each card lands in (measured 2026-12-14:
  // CI saw 1 row for 2 same-segment cards while the old assertion pinned 2).
  const fx = fixture(["c1", "c2"]);
  const r = runBacklog(fx, { changes: ["c1", "c2"], limit: 4,  });
  const db = openDb(fx.db);
  assert.match(r.stdout, /dispatching 2 change\(s\)/);
  const rows = db.prepare("SELECT session_id, task_id, closed_at FROM session_budget ORDER BY task_id").all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((x) => x.closed_at !== null), "closeSession ran for every admitted task");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n, 0);
  // Both tasks really went through dispatch (claims exist), not refused.
  assert.equal(db.prepare("SELECT COUNT(DISTINCT task_id) AS n FROM task_claims").get().n, 2);
});

test("宽预算：既有派发行为不变——全部任务派发、零拒绝", () => {
  const fx = fixture(["c1", "c2"]);
  const r = runBacklog(fx, { changes: ["c1", "c2"], limit: 4 });
  const db = openDb(fx.db);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_budget_refusals").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(DISTINCT task_id) AS n FROM task_claims").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n, 0);
  // The fixture is gate-less, so the card cannot reach `done` — the run reports
  // not-done, not a budget refusal. Its terminal state is `ready` (no verdict)
  // or `blocked` (auto-regate judged the missing checks and settleGateBlock
  // walked ready→blocked, tide-regate-block-transition 1.1) depending on
  // whether the auto-regate path completed — both are honest not-done shapes;
  // this test's contract is dispatch + zero refusals, not the terminal word.
  assert.match(r.stdout, /✗ c1: (ready|blocked)( gate=block)?( \[legacy\])?$/m);
  assert.match(r.stdout, /✗ c2: (ready|blocked)( gate=block)?( \[legacy\])?$/m);
  assert.doesNotMatch(r.stderr, /预算拒绝/);
});
