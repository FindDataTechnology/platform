import test from "node:test";
import assert from "node:assert/strict";
import { runTideGate, assertMergeAllowed, mergeTideTask, assertReviewAttempt, TIDE_GATE_CHECKS } from "./tide-gate.js";

const TASK = {
  taskId: "t-1",
  fileWhitelist: ["lib/a.js", "server/b.js"],
};

const PASS_PROBES = {
  ci: async () => ({ status: "pass", runId: "ci-9", url: "https://ci/9" }),
  acceptance: async () => [
    { id: "a1", status: "pass", evidence: "node --test lib/a.test.js" },
    { id: "a2", status: "pass", evidence: "curl /health" },
  ],
  openspecValidate: async () => ({ status: "pass", output: "valid" }),
};

test("all four checks pass -> verdict pass, conductor may merge", async () => {
  const gate = await runTideGate({ task: TASK, evidence: { changedFiles: ["lib/a.js"] }, probes: PASS_PROBES });
  assert.equal(gate.verdict, "pass", JSON.stringify(gate.checks));
  assert.deepEqual(gate.checks.map((c) => c.id), TIDE_GATE_CHECKS);
  assert.equal(gate.checks.every((c) => c.status === "pass"), true);
  assert.equal(gate.missing.length, 0);
  assert.equal(assertMergeAllowed({ gate, runtimePreset: "conductor" }).ok, true);
});

test("no CI probe -> unknown, never pass; conductor merge rejected naming ci", async () => {
  const gate = await runTideGate({
    task: TASK,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: { acceptance: PASS_PROBES.acceptance, openspecValidate: PASS_PROBES.openspecValidate },
  });
  assert.equal(gate.verdict, "unknown");
  assert.equal(gate.ok, false);
  assert.deepEqual(gate.missing, ["ci"]);
  const merge = assertMergeAllowed({ gate, runtimePreset: "conductor" });
  assert.equal(merge.ok, false);
  assert.equal(merge.code, "MERGE_GATE_NOT_PASS");
  assert.deepEqual(merge.missing, ["ci"]);
});

test("a changed file outside the whitelist -> block", async () => {
  const gate = await runTideGate({
    task: TASK,
    evidence: { changedFiles: ["lib/a.js", "lib/secret.js"] },
    probes: PASS_PROBES,
  });
  assert.equal(gate.verdict, "block");
  assert.equal(gate.checks.find((c) => c.id === "file-whitelist").status, "fail");
  assert.match(gate.checks.find((c) => c.id === "file-whitelist").reason, /lib\/secret\.js/);
});

test("change-bound card outside the derived scope -> pass with a recorded note", async () => {
  const gate = await runTideGate({
    task: { ...TASK, changeId: "electrify-tide-gate" },
    evidence: { changedFiles: ["lib/a.js", "lib/extra.js"] },
    probes: PASS_PROBES,
  });
  const fw = gate.checks.find((c) => c.id === "file-whitelist");
  assert.equal(fw.status, "pass");
  assert.match(fw.reason, /1 path\(s\) outside derived scope — recorded, not blocking/);
  assert.deepEqual(fw.evidence.outside, ["lib/extra.js"]);
  assert.equal(gate.verdict, "pass");
  assert.equal(assertMergeAllowed({ gate, runtimePreset: "conductor" }).ok, true);
});

test("missing acceptance verdicts -> unknown; a failed criterion -> block", async () => {
  const unknown = await runTideGate({
    task: TASK,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: { ...PASS_PROBES, acceptance: async () => [{ id: "a1", status: "unknown" }] },
  });
  assert.equal(unknown.verdict, "unknown");
  assert.equal(unknown.checks.find((c) => c.id === "acceptance").status, "unknown");

  const failed = await runTideGate({
    task: TASK,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: { ...PASS_PROBES, acceptance: async () => [{ id: "a1", status: "fail" }] },
  });
  assert.equal(failed.verdict, "block");
});

test("openspec strict fail -> block", async () => {
  const gate = await runTideGate({
    task: TASK,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: { ...PASS_PROBES, openspecValidate: async () => ({ status: "fail", reason: "unknown requirement" }) },
  });
  assert.equal(gate.verdict, "block");
  assert.equal(gate.checks.find((c) => c.id === "openspec").status, "fail");
});

test("worker or gate lane cannot merge even with a full pass", async () => {
  const gate = await runTideGate({ task: TASK, evidence: { changedFiles: ["lib/a.js"] }, probes: PASS_PROBES });
  for (const runtimePreset of ["worker", "gate"]) {
    const res = assertMergeAllowed({ gate, runtimePreset });
    assert.equal(res.ok, false);
    assert.equal(res.code, "MERGE_REQUIRES_CONDUCTOR");
  }
});

test("merge entry refuses a non-pass gate before calling merge", async () => {
  const gate = await runTideGate({
    task: TASK,
    evidence: { changedFiles: ["lib/a.js"] },
    probes: { ...PASS_PROBES, ci: async () => ({ status: "unknown" }) },
  });
  let called = 0;
  const res = await mergeTideTask({ task: TASK, gate, merge: async () => { called += 1; } });
  assert.equal(res.merged, false);
  assert.equal(res.code, "MERGE_GATE_NOT_PASS");
  assert.equal(called, 0);
});

test("merge entry refuses a worker before calling merge, and merges once on conductor pass", async () => {
  const gate = await runTideGate({ task: TASK, evidence: { changedFiles: ["lib/a.js"] }, probes: PASS_PROBES });
  let called = 0;
  const denied = await mergeTideTask({ task: TASK, gate, runtimePreset: "worker", merge: async () => { called += 1; } });
  assert.equal(denied.merged, false);
  assert.equal(denied.code, "MERGE_REQUIRES_CONDUCTOR");
  assert.equal(called, 0);

  const ok = await mergeTideTask({ task: TASK, gate, runtimePreset: "conductor", merge: async () => "sha-1" });
  assert.equal(ok.merged, true);
  assert.equal(ok.result, "sha-1");
});

test("review must be its own attempt on the gate lane", () => {
  assert.deepEqual(assertReviewAttempt({ implementationAttempt: 1, reviewAttempt: 2 }), {
    ok: true,
    implementationAttempt: 1,
    reviewAttempt: 2,
  });
  assert.equal(
    assertReviewAttempt({ implementationAttempt: 1, reviewAttempt: 1 }).code,
    "REVIEW_REQUIRES_SEPARATE_ATTEMPT",
  );
  assert.equal(
    assertReviewAttempt({ implementationAttempt: 1, reviewAttempt: 2, runtimePreset: "worker" }).code,
    "REVIEW_REQUIRES_GATE_LANE",
  );
  assert.equal(assertReviewAttempt({}).code, "REVIEW_ATTEMPT_REQUIRED");
});

test("a remote-less repo's not_applicable CI does not block a green card", async () => {
  // tide-runtime-truth 1.1 consumption half (b7's half-fix report 2026-12-12):
  // the probe said not_applicable, tide-gate.js:194 collapsed it to unknown and
  // the card could never complete. not_applicable is JUDGED ("no judge to
  // miss"), so it must neither fail nor muddy the aggregate.
  const probes = {
    ...PASS_PROBES,
    ci: async () => ({ status: "not_applicable", reason: "no CI predicate source for a remote-less repo" }),
  };
  const gate = await runTideGate({ task: TASK, evidence: { changedFiles: ["lib/a.js"] }, probes });
  assert.equal(gate.checks.find((c) => c.id === "ci").status, "not_applicable");
  assert.equal(gate.verdict, "pass", "not_applicable must not read as unknown/fail");
  assert.deepEqual(gate.missing, []);
});
