#!/usr/bin/env node
// ── Tide gate acceptance probe (wire-tide-gate-verdict-into-settle 3.1/3.2) ──
//
// The gate's acceptance check used to be handed a fake verdict list, which
// proved the aggregation and nothing about real criteria. These cases drive
// the probe against files on disk, so "acceptance pass" means the criterion
// was actually read — and unreadable stays unknown, never pass.
//
// 3.2 adds the collector cases: a REAL temp git repo (base commit + a tracked
// edit + an untracked file + an out-of-whitelist file) feeds
// `collectGateEvidence`, and the criteria are judged against that worktree and
// against exit codes captured from real child processes.
//
// Run with:
//   node --test scripts/test-tide-acceptance-probe.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildAcceptanceProbe } from "../server/tide-acceptance-probe.js";
import { probeDeliverable } from "../server/tide-convergence.js";
import { runTideGate, changedFilesFromDeliverable, collectGateEvidence } from "../server/tide-gate.js";

const tempRoot = mkdtempSync(path.join(tmpdir(), "tide-acceptance-probe-"));
const tempRepos = [];
test.after(() => {
  for (const repo of tempRepos) rmSync(repo, { recursive: true, force: true });
  rmSync(tempRoot, { recursive: true, force: true });
});

writeFileSync(path.join(tempRoot, "report.md"), "three actionable suggestions\n");

const taskWith = (acceptance) => ({ taskId: "t-probe", acceptance });
const fileCriterion = (expect, target = "report.md") => [
  { id: "f1", kind: "file-contains", target, expect },
];

// ── 3.2 fixtures: real git, real files, real exit codes ────────────────────

function git(cwd, ...args) {
  return String(execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // Commit identity via env, so the fixture never mutates repo config.
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "tide test",
      GIT_AUTHOR_EMAIL: "tide@example.invalid",
      GIT_COMMITTER_NAME: "tide test",
      GIT_COMMITTER_EMAIL: "tide@example.invalid",
    },
  }) ?? "").trim();
}

// A worktree shaped like a real turn: one base commit, then a tracked edit,
// an untracked file and a file outside the card's whitelist.
function realWorktree() {
  const repo = mkdtempSync(path.join(tmpdir(), "tide-evidence-repo-"));
  tempRepos.push(repo);
  git(repo, "init", "-q");
  mkdirSync(path.join(repo, "lib"), { recursive: true });
  writeFileSync(path.join(repo, "lib", "a.js"), "export const answer = 41;\n");
  git(repo, "add", "lib/a.js");
  git(repo, "commit", "-q", "-m", "base");
  const baseSha = git(repo, "rev-parse", "HEAD");
  writeFileSync(path.join(repo, "lib", "a.js"), "export const answer = 42;\n");
  writeFileSync(path.join(repo, "lib", "untracked.js"), "// created by the turn\n");
  writeFileSync(path.join(repo, "lib", "secret.js"), "// outside the card's whitelist\n");
  return { repo, baseSha };
}

// A genuinely captured process exit code — not a literal standing in for one.
function realExitCode(code) {
  return spawnSync(process.execPath, ["-e", `process.exit(${code})`], { encoding: "utf8" }).status;
}

const gateProbes = (acceptance) => ({
  ci: async () => ({ status: "pass", runId: "ci-9" }),
  openspecValidate: async () => ({ status: "pass" }),
  acceptance,
});

test("file-contains hit -> pass, verified against the real file", async () => {
  const items = await buildAcceptanceProbe(taskWith(fileCriterion("actionable")), { workspace: tempRoot })();
  assert.equal(items.length, 1);
  assert.equal(items[0].id, "f1");
  assert.equal(items[0].status, "pass");
  assert.equal(items[0].evidence, 'file-contains report.md contains "actionable"');
});

test("file-contains miss -> fail, not unknown", async () => {
  const items = await buildAcceptanceProbe(taskWith(fileCriterion("absent")), { workspace: tempRoot })();
  assert.equal(items[0].status, "fail");
  assert.match(items[0].evidence, /substring not found/);
});

test("file unreadable (missing / outside workspace) -> unknown, never pass", async () => {
  const missing = await buildAcceptanceProbe(taskWith(fileCriterion("x", "nope.md")), { workspace: tempRoot })();
  assert.equal(missing[0].status, "unknown");
  assert.match(missing[0].evidence, /not evaluated/);

  const outside = await buildAcceptanceProbe(taskWith(fileCriterion("x", "../outside.md")), { workspace: tempRoot })();
  assert.equal(outside[0].status, "unknown");
});

test("llm-judged with no judge -> unknown (fail-closed), and says why", async () => {
  const task = taskWith([{ id: "j1", kind: "llm-judged", rubric: "reads like a human wrote it" }]);
  // runTideGate calls the hook WITH the task; exercise that path, not only `()`.
  const items = await buildAcceptanceProbe(task, { workspace: tempRoot })(task);
  assert.equal(items[0].id, "j1");
  assert.equal(items[0].status, "unknown");
  assert.match(items[0].evidence, /no judge supplied/);
});

test("exit-code reads the gate's exitCode; absence is unknown", async () => {
  const task = taskWith([{ id: "e", kind: "exit-code", expect: 0 }]);
  assert.equal((await buildAcceptanceProbe(task, { exitCode: 0 })())[0].status, "pass");
  assert.equal((await buildAcceptanceProbe(task, { exitCode: 2 })())[0].status, "fail");
  assert.equal((await buildAcceptanceProbe(task, {})())[0].status, "unknown");
  // Number(null) is 0 — an un-captured exit code must not read as a clean exit.
  assert.equal((await buildAcceptanceProbe(task, { exitCode: null })())[0].status, "unknown");
});

test("criteria under task.flow are read when not hoisted to the card", async () => {
  const task = { taskId: "t-flow", flow: { acceptance: fileCriterion("actionable") } };
  const items = await buildAcceptanceProbe(task, { workspace: tempRoot })();
  assert.equal(items[0].status, "pass");
});

test("no declared criteria -> no verdicts; the gate must report unknown, never pass", async () => {
  const items = await buildAcceptanceProbe({ taskId: "t-empty" }, {})();
  assert.deepEqual(items, []);
});

test("gate acceptance check runs the real evaluator: hit -> pass, miss -> block", async () => {
  const baseProbes = {
    ci: async () => ({ status: "pass", runId: "ci-9" }),
    openspecValidate: async () => ({ status: "pass" }),
  };

  const hitTask = { ...taskWith(fileCriterion("actionable")), taskId: "t-hit", fileWhitelist: ["report.md"] };
  const hitEvidence = { workspace: tempRoot, changedFiles: ["report.md"] };
  const hit = await runTideGate({
    task: hitTask,
    evidence: hitEvidence,
    probes: { ...baseProbes, acceptance: buildAcceptanceProbe(hitTask, hitEvidence) },
  });
  assert.equal(hit.verdict, "pass", JSON.stringify(hit.checks));
  const acceptance = hit.checks.find((c) => c.id === "acceptance");
  assert.equal(acceptance.status, "pass");
  assert.equal(acceptance.evidence.items[0].id, "f1");

  const missTask = { ...taskWith(fileCriterion("absent")), taskId: "t-miss", fileWhitelist: ["report.md"] };
  const miss = await runTideGate({
    task: missTask,
    evidence: hitEvidence,
    probes: { ...baseProbes, acceptance: buildAcceptanceProbe(missTask, hitEvidence) },
  });
  assert.equal(miss.verdict, "block");
  assert.equal(miss.checks.find((c) => c.id === "acceptance").status, "fail");
});

// ── 3.2: the evidence collector, against a real temp git repo ──────────────

test("3.2 real worktree: changedFiles = base diff + untracked, whitelist-UNfiltered", () => {
  const { repo, baseSha } = realWorktree();
  const deliverable = probeDeliverable({ cwd: repo, baseSha, fileWhitelist: ["lib/a.js"] });
  assert.equal(deliverable.reason, "deliverable_observed");
  // The probe's whitelist-filtered view must NOT be what the gate sees: `files`
  // is already filtered, so using it would make the whitelist check circular.
  assert.deepEqual(deliverable.files, ["lib/a.js"]);

  const evidence = collectGateEvidence({
    result: { text: "DONE abc", exitCode: realExitCode(0) },
    deliverable,
    cwd: repo,
  });
  assert.equal(evidence.workspace, repo);
  assert.equal(evidence.exitCode, 0);
  assert.equal(evidence.output, "DONE abc");
  assert.deepEqual([...evidence.changedFiles].sort(), ["lib/a.js", "lib/secret.js", "lib/untracked.js"]);
  assert.ok(evidence.changedFiles.includes("lib/untracked.js"), "untracked file must ride along");
  assert.ok(evidence.changedFiles.includes("lib/secret.js"), "outside-whitelist path must reach the gate");
});

test("3.2 file-contains judged on the real worktree through the collected workspace", async () => {
  const { repo, baseSha } = realWorktree();
  const evidence = collectGateEvidence({
    result: { text: "", exitCode: realExitCode(0) },
    deliverable: probeDeliverable({ cwd: repo, baseSha, fileWhitelist: ["lib/a.js"] }),
    cwd: repo,
  });

  const hit = await buildAcceptanceProbe(taskWith(fileCriterion("answer = 42", "lib/a.js")), evidence)();
  assert.equal(hit[0].status, "pass");

  // The file exists and was read; the needle is not in it -> a real fail, not unknown.
  const miss = await buildAcceptanceProbe(taskWith(fileCriterion("answer = 43", "lib/a.js")), evidence)();
  assert.equal(miss[0].status, "fail");
  assert.match(miss[0].evidence, /substring not found/);

  // Negative: a file the turn never created is unknown, never pass.
  const gone = await buildAcceptanceProbe(taskWith(fileCriterion("answer = 42", "lib/missing.js")), evidence)();
  assert.equal(gone[0].status, "unknown");
  assert.match(gone[0].evidence, /not evaluated/);
});

test("3.2 exit-code judged on a captured process exit code; uncaptured stays unknown", async () => {
  const task = taskWith([{ id: "e", kind: "exit-code", expect: 1 }]);
  const failedRun = collectGateEvidence({ result: { text: "", exitCode: realExitCode(1) } });
  assert.equal(failedRun.exitCode, 1);
  assert.equal((await buildAcceptanceProbe(task, failedRun)())[0].status, "pass");

  const cleanRun = collectGateEvidence({ result: { text: "", exitCode: realExitCode(0) } });
  assert.equal((await buildAcceptanceProbe(task, cleanRun)())[0].status, "fail");

  // No exit code captured is "cannot judge", not exit code 0 (Number(null) is 0).
  const uncaptured = collectGateEvidence({ result: { text: "" } });
  assert.equal(uncaptured.exitCode, null);
  assert.equal((await buildAcceptanceProbe(task, uncaptured)())[0].status, "unknown");
});

test("3.2 file-contains + exit-code together: a real green turn is a gate pass", async () => {
  const { repo, baseSha } = realWorktree();
  const task = {
    taskId: "t-real-green",
    fileWhitelist: ["lib/a.js", "lib/untracked.js", "lib/secret.js"],
    acceptance: [
      { id: "file", kind: "file-contains", target: "lib/a.js", expect: "answer = 42" },
      { id: "exit", kind: "exit-code", expect: 0 },
    ],
  };
  const evidence = collectGateEvidence({
    result: { text: "DONE", exitCode: realExitCode(0) },
    deliverable: probeDeliverable({ cwd: repo, baseSha, fileWhitelist: task.fileWhitelist }),
    cwd: repo,
  });
  const gate = await runTideGate({
    task,
    evidence,
    probes: gateProbes(buildAcceptanceProbe(task, evidence)),
  });
  assert.equal(gate.verdict, "pass", JSON.stringify(gate.checks));
});

test("3.2 unreadable worktree: changedFiles null, whitelist unknown — never pass", async () => {
  const missingRepo = path.join(tempRoot, "no-such-worktree");
  const deliverable = probeDeliverable({ cwd: missingRepo, baseSha: "deadbeef", fileWhitelist: ["lib/a.js"] });
  assert.equal(deliverable.reason, "cwd_missing");
  // null, not []: an unread worktree is "cannot judge", not "zero files changed".
  assert.equal(changedFilesFromDeliverable(deliverable), null);
  assert.equal(changedFilesFromDeliverable(null), null);
  assert.equal(changedFilesFromDeliverable({ reason: "not_a_git_worktree", anyFiles: ["lib/a.js"] }), null);

  const evidence = collectGateEvidence({ deliverable, cwd: missingRepo, result: { text: "", exitCode: 0 } });
  assert.equal(evidence.changedFiles, null);
  const task = { taskId: "t-unread", fileWhitelist: ["lib/a.js"] };
  const gate = await runTideGate({
    task,
    evidence,
    probes: gateProbes(async () => [{ id: "x", status: "pass" }]),
  });
  assert.equal(gate.checks.find((c) => c.id === "file-whitelist").status, "unknown");
  assert.equal(gate.verdict, "unknown");
});

test("3.2 outside-whitelist path from the real worktree blocks a plain card", async () => {
  const { repo, baseSha } = realWorktree();
  const task = { taskId: "t-plain", fileWhitelist: ["lib/a.js"] };
  const evidence = collectGateEvidence({
    result: { text: "", exitCode: realExitCode(0) },
    deliverable: probeDeliverable({ cwd: repo, baseSha, fileWhitelist: task.fileWhitelist }),
    cwd: repo,
  });
  const gate = await runTideGate({
    task,
    evidence,
    probes: gateProbes(async () => [{ id: "x", status: "pass" }]),
  });
  const whitelist = gate.checks.find((c) => c.id === "file-whitelist");
  assert.equal(whitelist.status, "fail");
  assert.match(whitelist.reason, /lib\/secret\.js/);
  assert.equal(gate.verdict, "block");
});
