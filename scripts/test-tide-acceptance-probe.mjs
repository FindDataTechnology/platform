#!/usr/bin/env node
// ── Tide gate acceptance probe (wire-tide-gate-verdict-into-settle 3.1) ─────
//
// The gate's acceptance check used to be handed a fake verdict list, which
// proved the aggregation and nothing about real criteria. These cases drive
// the probe against files on disk, so "acceptance pass" means the criterion
// was actually read — and unreadable stays unknown, never pass.
//
// Run with:
//   node --test scripts/test-tide-acceptance-probe.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildAcceptanceProbe } from "../server/tide-acceptance-probe.js";
import { runTideGate } from "../server/tide-gate.js";

const tempRoot = mkdtempSync(path.join(tmpdir(), "tide-acceptance-probe-"));
test.after(() => rmSync(tempRoot, { recursive: true, force: true }));

writeFileSync(path.join(tempRoot, "report.md"), "three actionable suggestions\n");

const taskWith = (acceptance) => ({ taskId: "t-probe", acceptance });
const fileCriterion = (expect, target = "report.md") => [
  { id: "f1", kind: "file-contains", target, expect },
];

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
