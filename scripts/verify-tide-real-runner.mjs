// Real-machine tide acceptance (tide-v2-task-lease-acp-workers ⑦).
// Runs one task twice through the same real ACP agent: manual adapter.turn vs
// dispatchTask + AcpTaskRunner. Then proves duplicate dispatch is arbitrated by
// the DB claim, and stale reaping re-dispatch bumps attempt.
//
// Requires a local `claude-code-acp` install (default /tmp/tide-acp/node_modules/.bin)
// (real-machine acceptance, not a unit shard: see scripts/verify-*.mjs convention)
// and a logged-in Claude Code. No repo files are modified.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";
import { AcpTaskRunner } from "../agent-runner/acp-task-runner.js";
import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  getTask,
  offerTask,
  claimTask,
  reapStaleTasks,
  listTaskEvents,
} from "../lib/wave-ledger.js";
import { buildTideTaskCard } from "../server/tide-task-card.js";
import { dispatchTask, registerTideCard } from "../server/tide-dispatch.js";

const ACP_BIN = process.env.TIDE_ACP_BIN ?? "/tmp/tide-acp/node_modules/.bin/claude-code-acp";
if (!fs.existsSync(ACP_BIN)) throw new Error(`TIDE_ACP_BIN missing: ${ACP_BIN}`);
// The ACP adapter runs the Claude Agent SDK and does not read ~/.claude/settings
// on its own; pass the local Claude env (auth token + proxy base URL) through.
const claudeSettings = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude/settings.json"), "utf8"));
const CLAUDE_ENV = { ...(claudeSettings.env ?? {}) };
const TOKEN = "TIDE-ECHO-OK-42";
const PROMPT = `Reply with exactly this token and nothing else: ${TOKEN}`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-real-"));
const dbPath = path.join(dir, "fleets.db");
configureWaveLedgerDb(dbPath);
const wave = createWave({ customId: `w-real-${Date.now()}`, fleetId: "fleet-real", capacity: 2 });

function adapter() {
  return new AcpHarnessAdapter({
    key: "tide-real",
    spawnSpec: {
      command: ACP_BIN,
      args: [],
      cwd: dir,
      env: { ...process.env, ...CLAUDE_ENV, NO_COLOR: "1" },
    },
    log: { warn: () => {}, info: () => {}, debug: () => {} },
  });
}

function extractToken(text) {
  const hit = String(text ?? "").match(/TIDE-ECHO-OK-[0-9]+/);
  return hit ? hit[0] : null;
}

const report = { dir, db: dbPath, waveId: wave.waveId };

// ── A. manual run ───────────────────────────────────────────────────────────
const manualAdapter = adapter();
await manualAdapter.start();
const manual = await manualAdapter.turn("manual:real:1", PROMPT, { cwd: dir });
const manualToken = extractToken(manual.text);
report.manual = { token: manualToken, text: manual.text.trim(), usage: manual.usage ?? null };
await manualAdapter.releaseSession("manual:real:1");
await manualAdapter.stop();
assert.equal(manualToken, TOKEN, `manual turn did not return ${TOKEN}: ${manual.text}`);

// ── B. tide dispatch of the same task ──────────────────────────────────────
const tideAdapter = adapter();
await tideAdapter.start();
const tideRunner = new AcpTaskRunner({ adapter: tideAdapter, log: { warn: () => {} } });
const card = buildTideTaskCard({
  taskId: "t-real-1",
  title: "真机回声对照",
  prompt: PROMPT,
  waveId: wave.waveId,
  changeId: "tide-v2-task-lease-acp-workers",
  repo: dir,
  baseSha: "a".repeat(40),
  branch: "integrate/tide",
  fileWhitelist: ["VERSION"],
  acceptance: [{ kind: "output-contains", expect: TOKEN }],
  deadlineSeconds: 300,
});
registerTideCard(card);
offerTask("t-real-1");
const dispatched = await dispatchTask({
  taskId: "t-real-1",
  agent: "tide-worker-real",
  runner: tideRunner,
  cwd: dir,
  heartbeatMs: 0,
});
const tideToken = extractToken(dispatched.result?.text);
const tideTask = getTask("t-real-1");
report.tide = {
  ok: dispatched.ok,
  status: tideTask.status,
  attempt: dispatched.attempt,
  token: tideToken,
  text: dispatched.result?.text?.trim() ?? null,
  openSessionsAfterRun: tideAdapter.listSessions(),
};
await tideAdapter.stop();
assert.equal(dispatched.ok, true, JSON.stringify(dispatched));
assert.equal(tideTask.status, "done");
assert.equal(dispatched.attempt, 1);
assert.equal(tideToken, manualToken, `tide dispatch text differs from manual: ${tideToken} vs ${manualToken}`);
assert.deepEqual(report.tide.openSessionsAfterRun, [], "AcpTaskRunner finally must release the session");

// ── C. duplicate dispatch: partial unique index arbitrates, one winner ────
const duplicateCard = buildTideTaskCard({
  taskId: "t-dup-1",
  title: "重复派发",
  prompt: PROMPT,
  waveId: wave.waveId,
  repo: dir,
  baseSha: "a".repeat(40),
  branch: "integrate/tide",
  fileWhitelist: ["VERSION"],
  acceptance: [{ kind: "output-contains", expect: TOKEN }],
  deadlineSeconds: 300,
});
registerTideCard(duplicateCard);
offerTask("t-dup-1");
const fakeRunner = {
  name: "fake-duplicate",
  calls: 0,
  async runTask() {
    this.calls += 1;
    return { text: TOKEN };
  },
};
const [a, b] = await Promise.all([
  dispatchTask({ taskId: "t-dup-1", agent: "tide-race-a", runner: fakeRunner, cwd: dir, heartbeatMs: 0 }),
  dispatchTask({ taskId: "t-dup-1", agent: "tide-race-b", runner: fakeRunner, cwd: dir, heartbeatMs: 0 }),
]);
const winner = [a, b].filter((r) => r.ok);
const loser = [a, b].filter((r) => !r.ok);
assert.equal(winner.length, 1, `expected exactly one winner, got ${JSON.stringify([a, b])}`);
assert.equal(loser.length, 1);
assert.equal(loser[0].stage, "claim");
assert.equal(loser[0].code, "busy");
assert.equal(loser[0].constraint, "SQLITE_CONSTRAINT_UNIQUE");
assert.equal(fakeRunner.calls, 1, "loser must not reach the runner");
report.duplicate = {
  winner: { attempt: winner[0].attempt, status: winner[0].status },
  loser: { stage: loser[0].stage, code: loser[0].code, constraint: loser[0].constraint, holder: loser[0].holder },
  runnerCalls: fakeRunner.calls,
  finalStatus: getTask("t-dup-1").status,
};

// ── D. stale reap then re-dispatch: attempt +1 ─────────────────────────────
const staleBase = Date.now() - 60 * 60 * 1000;
createTask({
  taskId: "t-stale-1",
  waveId: wave.waveId,
  repo: dir,
  baseSha: "a".repeat(40),
  branch: "integrate/tide",
  fileWhitelist: ["VERSION"],
  acceptance: [{ kind: "output-contains", expect: TOKEN }],
});
offerTask("t-stale-1", { now: staleBase });
const claim1 = claimTask("t-stale-1", { agent: "tide-stale-a", now: staleBase });
assert.equal(claim1.ok, true);
assert.equal(claim1.claim.attempt, 1);
const reaped = reapStaleTasks({ now: Date.now() + 1000 });
assert.equal(reaped.closed.some((r) => r.taskId === "t-stale-1"), true, JSON.stringify(reaped));
assert.equal(getTask("t-stale-1").status, "ready");
offerTask("t-stale-1", { now: Date.now() });
const claim2 = claimTask("t-stale-1", { agent: "tide-stale-b", now: Date.now() });
assert.equal(claim2.ok, true);
assert.equal(claim2.claim.attempt, 2);
report.stale = {
  attempt1: claim1.claim.attempt,
  reaped: reaped.closed.filter((r) => r.taskId === "t-stale-1"),
  statusAfterReap: "ready",
  attempt2: claim2.claim.attempt,
  events: listTaskEvents("t-stale-1").map((e) => e.kind),
};

assert.equal(report.manual.token, report.tide.token);
console.log(JSON.stringify({ ok: true, ...report }, null, 2));
fs.rmSync(dir, { recursive: true, force: true });
