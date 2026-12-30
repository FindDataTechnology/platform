// scripts/test-tide-gate-wire.mjs
// ── wire-tide-gate-verdict-into-settle 2.x: done must be gate-produced ──────
//
// The settle path used to land a CONVERGED turn in `ready` and trust some
// other lane to run the gate; nobody did, so worker technical debt passed as
// done. These tests drive the REAL chain end-to-end — real ledger (SQLite),
// real git worktree observation (probeDeliverable), real `runTideGate`, the
// real acceptance evaluator (buildAcceptanceProbe → evaluateAcceptance) and
// the real `openspec validate --strict` CLI — and assert the three exits plus
// the rollback switch:
//
//   · all four checks pass     -> done, with gate evidence in evidence_ref
//   · a file outside whitelist -> blocked
//   · an unwired CI verdict    -> unknown, stays ready (never folded to done)
//   · GATE_WIRE_DISABLED=1     -> byte-identical legacy settle (ready, no gate)
//
// Run: node --test scripts/test-tide-gate-wire.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import {
  configureWaveLedgerDb,
  createWave,
  offerTask,
  getTask,
  listTaskEvents,
} from "../lib/wave-ledger.js";
import { dispatchTask, gateWireEnabled, registerTideCard } from "../server/tide-dispatch.js";
import { buildTideTaskCard } from "../server/tide-task-card.js";
import { buildCiNotApplicableProbe, buildCiProbe, buildOpenSpecProbe, openspecVerdict } from "../server/tide-gate-probes.js";

const HAS_GIT = spawnSync("git", ["--version"], { stdio: "ignore" }).status === 0;
const HAS_OPENSPEC = spawnSync("openspec", ["--version"], { stdio: "ignore" }).status === 0;
const GATE_SKIP = !HAS_GIT
  ? "git is not installed"
  : !HAS_OPENSPEC
    ? "openspec CLI is not installed"
    : false;
// The rollback path never runs the gate, so it only needs a real git worktree.
const GIT_SKIP = !HAS_GIT ? "git is not installed" : false;

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-gate-wire-db-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}

function wave() {
  return createWave({ capacity: 3, wipMultiplier: 2, customId: `wave-${Date.now()}-${Math.random().toString(16).slice(2)}` });
}

// A real git worktree that is ALSO a real OpenSpec project root, so both the
// whitelist probe and the openspec probe read the same real tree. Everything
// here is committed as the base; the test then edits one or two files, which
// is exactly what a tide worker would leave behind.
function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-gate-wire-wt-"));
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  git("config", "user.email", "tide@example.test");
  git("config", "user.name", "tide");
  git("config", "commit.gpgsign", "false");
  writeOpenspecFixture(dir);
  fs.writeFileSync(path.join(dir, "allowed.js"), "// base\n");
  fs.writeFileSync(path.join(dir, "outside.js"), "// base\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  return { dir, git, baseSha: git("rev-parse", "HEAD").trim() };
}

// Minimal change that `openspec validate --strict` accepts (verified shape:
// ADDED requirement with SHALL + one scenario).
function writeOpenspecFixture(dir, changeId = "wire-demo") {
  const change = path.join(dir, "openspec", "changes", changeId);
  fs.mkdirSync(path.join(change, "specs", "demo"), { recursive: true });
  fs.writeFileSync(path.join(dir, "openspec", "config.yaml"), "schema: spec-driven\n");
  fs.writeFileSync(
    path.join(change, "proposal.md"),
    "# Proposal: wire demo\n\n## Why\n\nDemo.\n\n## What Changes\n\n- Add a check.\n",
  );
  fs.writeFileSync(
    path.join(change, "tasks.md"),
    "# Tasks\n\n## 1. Implementation\n\n- [ ] 1.1 Do the thing.\n",
  );
  fs.writeFileSync(
    path.join(change, "specs", "demo", "spec.md"),
    "## ADDED Requirements\n\n### Requirement: Wire Demo\n\nThe system SHALL run the demo check.\n\n"
      + "#### Scenario: Demo runs\n\n- **WHEN** the demo is invoked\n- **THEN** the check passes\n",
  );
}

// Tasks enter the ledger the way production does: a run card through
// registerTideCard, so dispatch reads the same card shape it always has.
function taskFor(w, repo, overrides = {}) {
  const card = buildTideTaskCard({
    taskId: overrides.taskId ?? `wire-${Math.random().toString(16).slice(2)}`,
    title: "gate wire",
    prompt: "让 allowed.js 包含 // wired",
    waveId: w.waveId,
    changeId: "changeId" in overrides ? overrides.changeId : "wire-demo",
    repo: repo.dir,
    baseSha: repo.baseSha,
    branch: "tide/wire-test",
    fileWhitelist: overrides.fileWhitelist ?? ["allowed.js"],
    acceptance: overrides.acceptance ?? [
      { id: "file-wired", kind: "file-contains", target: "allowed.js", expect: "// wired" },
    ],
    deadlineSeconds: 600,
  });
  return registerTideCard(card);
}

// The runner envelope is the dispatcher's only view of the turn. It ends the
// turn normally here; convergence is then decided on the real worktree the
// probe reads, exactly as in production.
function fakeRunner(result = {}) {
  const calls = [];
  return {
    name: "wire-test-runner",
    calls,
    async runTask(task, ctx) {
      calls.push({ taskId: task.taskId, attempt: ctx.attempt });
      return { text: `done:${task.taskId}`, stopReason: "end_turn", usage: { totalTokens: 1 }, ...result };
    },
  };
}

function ciVerdictFile(dir, verdict = { status: "pass", runId: "ci-wire-1" }) {
  const file = path.join(dir, "ci-verdict.json");
  fs.writeFileSync(file, JSON.stringify(verdict));
  return file;
}

const kindsOf = (taskId) => listTaskEvents(taskId).map((e) => e.kind);

test("gate wiring switch: env rollback is live and truthful", () => {
  assert.equal(gateWireEnabled({}), true);
  assert.equal(gateWireEnabled({ GATE_WIRE_DISABLED: "1" }), false);
  assert.equal(gateWireEnabled({ GATE_WIRE_DISABLED: "true" }), false);
  assert.equal(gateWireEnabled({ GATE_WIRE_DISABLED: "0" }), true);
  assert.equal(gateWireEnabled({ GATE_WIRE_DISABLED: "false" }), true);
  assert.equal(gateWireEnabled({ TIDE_TASK_LEDGER_DISABLED: "1" }), false);
});

// No external toolchain needed: these pin the degradation rules the gate
// depends on when openspec (or a CI verdict) is absent.
test("openspec/CI probes degrade to unknown, never to pass", async () => {
  assert.equal((await buildOpenSpecProbe({ root: null })({ changeId: "wire-demo" })).status, "unknown");
  const enoent = Object.assign(new Error("spawn openspec ENOENT"), { code: "ENOENT" });
  assert.equal((await buildOpenSpecProbe({ root: "/tmp", exec: async () => { throw enoent; } })({ changeId: "wire-demo" })).status, "unknown");
  // The CLI's own unknown-item shape is a "cannot locate", not a failure.
  assert.equal(openspecVerdict(JSON.stringify({
    status: [{ severity: "error", code: "unknown_item", message: "Unknown item 'x'" }],
  }), "x").status, "unknown");
  // Only a parsed item verdict may pass or fail.
  assert.equal(openspecVerdict(JSON.stringify({ items: [{ id: "c", valid: false, issues: [{ level: "ERROR", message: "no scenario" }] }] }), "c").status, "fail");
  assert.equal(openspecVerdict(JSON.stringify({ items: [{ id: "c", valid: true, issues: [] }] }), "c").status, "pass");
  assert.equal(openspecVerdict("not json", "c").status, "unknown");
  assert.equal((await buildCiProbe({ file: "/no/such/ci-verdict.json" })()).status, "unknown");
});

test("converged turn + all four checks pass -> done, gate evidence recorded", { skip: GATE_SKIP }, async () => {
  const dbDir = freshDb();
  const repo = tempRepo();
  const beforeCi = process.env.TIDE_CI_VERDICT_FILE;
  try {
    const w = wave();
    const t = taskFor(w, repo);
    offerTask(t.taskId);
    // A real uncommitted change in the whitelisted file: convergence sees it,
    // the gate's whitelist check sees the same path.
    fs.appendFileSync(path.join(repo.dir, "allowed.js"), "\n// wired\n");
    // Configured the way a host does it: the default ci probe reads this file.
    process.env.TIDE_CI_VERDICT_FILE = ciVerdictFile(dbDir);

    const r = await dispatchTask({
      taskId: t.taskId,
      agent: "w1",
      runner: fakeRunner(),
      cwd: repo.dir,
      heartbeatMs: 0,
    });

    assert.equal(r.convergence?.verdict, "converged", JSON.stringify(r.convergence));
    assert.equal(r.gate?.verdict, "pass", JSON.stringify(r.gate?.checks));
    assert.deepEqual(r.gate.checks.map((c) => c.id), ["file-whitelist", "ci", "acceptance", "openspec"]);
    assert.equal(r.gate.checks.every((c) => c.status === "pass"), true, JSON.stringify(r.gate.checks));
    assert.equal(r.status, "done");

    const task = getTask(t.taskId);
    assert.equal(task.status, "done");
    assert.equal(task.evidenceRef?.verdict, "pass", "done must carry the gate summary");
    assert.deepEqual(task.evidenceRef.checks.map((c) => c.id), ["file-whitelist", "ci", "acceptance", "openspec"]);
    assert.equal(task.evidenceRef.checks.every((c) => c.status === "pass"), true);

    const events = listTaskEvents(t.taskId);
    const gateEvent = events.find((e) => e.kind === "task.gate");
    assert.ok(gateEvent, "task.gate event should record what the gate saw");
    assert.equal(gateEvent.detail.verdict, "pass");
    // tide-runtime-truth 1.2: the event names the tree that judged. These
    // tests import server/ modules from the repo, so it must say `source`.
    assert.equal(gateEvent.detail.codeOrigin, "source");
    // `anyFiles` (not the whitelist-filtered `files`): the check is not circular.
    assert.deepEqual(gateEvent.detail.evidence.changedFiles, ["allowed.js"]);
    const settledEvent = events.find((e) => e.kind === "task.gate_settled");
    assert.ok(settledEvent, "task.gate_settled event should exist");
    assert.equal(settledEvent.detail.verdict, "pass");
    // The acceptance check came from the real evaluator reading the real file.
    const acceptance = r.gate.checks.find((c) => c.id === "acceptance");
    assert.match(String(acceptance.evidence?.items?.[0]?.evidence ?? ""), /file-contains allowed\.js contains/);
  } finally {
    if (beforeCi === undefined) delete process.env.TIDE_CI_VERDICT_FILE;
    else process.env.TIDE_CI_VERDICT_FILE = beforeCi;
    fs.rmSync(dbDir, { recursive: true, force: true });
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("remote-less repo: ci=not_applicable is satisfied end to end -> done", { skip: GATE_SKIP }, async () => {
  const dbDir = freshDb();
  const repo = tempRepo(); // git init only — no remote, exactly the G8 shape
  try {
    const w = wave();
    const t = taskFor(w, repo);
    offerTask(t.taskId);
    fs.appendFileSync(path.join(repo.dir, "allowed.js"), "\n// wired\n");
    // The probe the backlog injects for a card with no CI predicate source.
    const ci = buildCiNotApplicableProbe({ repoLoc: repo.dir, envFile: null, exec: execFileSync });
    assert.equal(typeof ci, "function", "no remote + no verdict file must yield the not_applicable probe");

    const r = await dispatchTask({
      taskId: t.taskId,
      agent: "w1",
      runner: fakeRunner(),
      cwd: repo.dir,
      heartbeatMs: 0,
      gateProbes: { ci },
    });

    assert.equal(r.gate?.verdict, "pass", JSON.stringify(r.gate?.checks));
    const ciCheck = r.gate.checks.find((c) => c.id === "ci");
    assert.equal(ciCheck.status, "not_applicable", "the word survives the whole chain");
    assert.deepEqual(r.gate.missing, []);
    assert.deepEqual(r.gate.inapplicable, ["ci"]);
    // The ledger's ready→done admission must agree with the gate (1.1 read
    // face): a satisfied not_applicable is not "not all pass".
    assert.equal(r.status, "done");
    assert.equal(getTask(t.taskId).status, "done");

    const gateEvent = listTaskEvents(t.taskId).find((e) => e.kind === "task.gate");
    assert.ok(gateEvent, "task.gate event should record the not_applicable verdict");
    assert.equal(gateEvent.detail.verdict, "pass");
    assert.equal(gateEvent.detail.codeOrigin, "source");
    assert.equal(gateEvent.detail.checks.find((c) => c.id === "ci").status, "not_applicable");
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true });
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("a changed file outside the whitelist -> blocked", { skip: GATE_SKIP }, async () => {
  const dbDir = freshDb();
  const repo = tempRepo();
  try {
    const w = wave();
    // No changeId: the exhaustive-whitelist branch. A CHANGE-bound card with
    // the same evidence judges `unknown` (derived scope is not exhaustive) —
    // that other semantic is pinned in test-tide-task-fields.mjs.
    const t = taskFor(w, repo, { changeId: null });
    offerTask(t.taskId);
    fs.appendFileSync(path.join(repo.dir, "allowed.js"), "\n// wired\n");
    fs.appendFileSync(path.join(repo.dir, "outside.js"), "\n// intruder\n");

    const r = await dispatchTask({
      taskId: t.taskId,
      agent: "w1",
      runner: fakeRunner(),
      cwd: repo.dir,
      heartbeatMs: 0,
      ciVerdictFile: ciVerdictFile(dbDir),
    });

    assert.equal(r.convergence?.verdict, "converged");
    assert.equal(r.gate?.verdict, "block", JSON.stringify(r.gate?.checks));
    const whitelist = r.gate.checks.find((c) => c.id === "file-whitelist");
    assert.equal(whitelist.status, "fail");
    assert.match(String(whitelist.reason), /outside\.js/);
    assert.equal(r.status, "blocked");

    const task = getTask(t.taskId);
    assert.equal(task.status, "blocked", "a whitelist fail must not land in done");
    // completeTask normalizes the gate's "block" to its own "fail" verdict.
    assert.equal(task.evidenceRef?.verdict, "fail");
    const settledEvent = listTaskEvents(t.taskId).find((e) => e.kind === "task.gate_settled");
    assert.ok(settledEvent);
    assert.equal(settledEvent.detail.verdict, "fail");
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true });
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("acceptance fail from the real evaluator -> blocked", { skip: GATE_SKIP }, async () => {
  const dbDir = freshDb();
  const repo = tempRepo();
  try {
    const w = wave();
    // The file changed, but it does not contain the declared substring: the
    // real buildAcceptanceProbe must read the file and say fail — a stub that
    // always passes would let this through.
    const t = taskFor(w, repo, {
      acceptance: [{ id: "file-wired", kind: "file-contains", target: "allowed.js", expect: "// wired" }],
    });
    offerTask(t.taskId);
    fs.appendFileSync(path.join(repo.dir, "allowed.js"), "\n// unwired\n");

    const r = await dispatchTask({
      taskId: t.taskId,
      agent: "w1",
      runner: fakeRunner(),
      cwd: repo.dir,
      heartbeatMs: 0,
      ciVerdictFile: ciVerdictFile(dbDir),
    });

    assert.equal(r.convergence?.verdict, "converged", "the file did change; acceptance is the failing check");
    const acceptance = r.gate.checks.find((c) => c.id === "acceptance");
    assert.equal(acceptance.status, "fail");
    assert.match(String(acceptance.reason), /file-wired/);
    assert.equal(r.status, "blocked");
    assert.equal(getTask(t.taskId).status, "blocked");
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true });
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("an unwired CI verdict -> unknown, stays ready (never folded to done)", { skip: GATE_SKIP }, async () => {
  const dbDir = freshDb();
  const repo = tempRepo();
  try {
    const w = wave();
    const t = taskFor(w, repo);
    offerTask(t.taskId);
    fs.appendFileSync(path.join(repo.dir, "allowed.js"), "\n// wired\n");

    const r = await dispatchTask({
      taskId: t.taskId,
      agent: "w1",
      runner: fakeRunner(),
      cwd: repo.dir,
      heartbeatMs: 0,
      // Configured but absent: the probe must answer unknown, not pass/fail.
      ciVerdictFile: path.join(dbDir, "no-such-ci-verdict.json"),
    });

    assert.equal(r.gate?.verdict, "unknown", JSON.stringify(r.gate?.checks));
    assert.deepEqual(r.gate.missing, ["ci"]);
    assert.equal(r.gate.checks.find((c) => c.id === "file-whitelist").status, "pass");
    assert.equal(r.status, "ready");

    const task = getTask(t.taskId);
    assert.equal(task.status, "ready", "unknown must not become done");
    assert.equal(task.evidenceRef?.verdict, "unknown");
    const events = listTaskEvents(t.taskId);
    assert.ok(events.some((e) => e.kind === "task.gate_unknown"));
    assert.equal(events.some((e) => e.kind === "task.gate_settled"), false);
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true });
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("GATE_WIRE_DISABLED=1 restores the legacy settle-ok path byte for byte", { skip: GIT_SKIP }, async () => {
  const dbDir = freshDb();
  const repo = tempRepo();
  const before = process.env.GATE_WIRE_DISABLED;
  try {
    const w = wave();
    const t = taskFor(w, repo);
    offerTask(t.taskId);
    fs.appendFileSync(path.join(repo.dir, "allowed.js"), "\n// wired\n");

    process.env.GATE_WIRE_DISABLED = "1";
    const r = await dispatchTask({
      taskId: t.taskId,
      agent: "w1",
      runner: fakeRunner(),
      cwd: repo.dir,
      heartbeatMs: 0,
      ciVerdictFile: ciVerdictFile(dbDir),
    });

    assert.equal(r.status, "ready");
    assert.equal(r.gate, undefined, "the rollback path must not run the gate");
    const task = getTask(t.taskId);
    assert.equal(task.status, "ready");
    assert.equal(task.evidenceRef?.text, `done:${t.taskId}`, "legacy evidence_ref preserved verbatim");
    const kinds = kindsOf(t.taskId);
    assert.equal(kinds.some((k) => k.startsWith("task.gate")), false, "no gate event on the legacy path");
    assert.ok(kinds.includes("task.settled"));
  } finally {
    if (before === undefined) delete process.env.GATE_WIRE_DISABLED;
    else process.env.GATE_WIRE_DISABLED = before;
    fs.rmSync(dbDir, { recursive: true, force: true });
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("only a converged turn is gated: an unobservable worktree keeps the legacy settle", async () => {
  const dbDir = freshDb();
  try {
    const w = wave();
    const repo = { dir: path.join(os.tmpdir(), `tide-gate-wire-absent-${Math.random().toString(16).slice(2)}`), baseSha: "0".repeat(40) };
    const t = taskFor(w, repo);
    offerTask(t.taskId);
    const r = await dispatchTask({
      taskId: t.taskId,
      agent: "w1",
      runner: fakeRunner(),
      cwd: repo.dir,
      heartbeatMs: 0,
    });
    assert.equal(r.convergence?.verdict, "inconclusive");
    assert.equal(r.status, "ready");
    assert.equal(r.gate, undefined);
    assert.equal(kindsOf(t.taskId).some((k) => k.startsWith("task.gate")), false);
  } finally {
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
});
