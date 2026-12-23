// ── tide-runtime-truth 1.1/1.2: the two runtime-truth edges ─────────────────
//
// 1.1 — a repo with NO CI predicate source (no remote ∧ no verdict file ∧ no
// ci-snapshot) must judge `ci=not_applicable`, and the gate must count that as
// a SATISFIED slot without rewriting the word: `pass` stays pass, `unknown`
// stays unknown, and the read face names `inapplicable` separately.
//
// 1.2 — `task.gate` detail carries `codeOrigin` (`source` | `bundle`) decided
// by module URL: source-tree modules live under server/ or scripts/; the
// installed esbuild bundle is dist/facet.js. A reader can then tell which tree
// produced the verdict (G12).
//
// Run: node --test server/tide-gate-ci-not-applicable.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertMergeAllowed,
  codeOriginOf,
  ENV_GATED_PENDING,
  gateCheckSatisfied,
  gateEvidenceComplete,
  gateEventDetail,
  runTideGate,
  TIDE_CODE_ORIGIN,
} from "./tide-gate.js";
import {
  buildCiNotApplicableProbe,
  buildGithubCiProbe,
  ciNotApplicableOf,
  ciWorkflowAbsentOf,
  gitRemoteNamesOf,
  githubWorkflowNamesOf,
  NO_CI_PREDICATE_REASON,
  NO_CI_WORKFLOW_REASON,
} from "./tide-gate-probes.js";
import { verifierGateEvidenceOf } from "./tide-task-plan.js";

const TASK = { taskId: "rt-1", fileWhitelist: ["lib/a.js"] };
const CHANGED = ["lib/a.js"];

const PASS_PROBES = {
  acceptance: async () => [{ id: "a1", status: "pass", evidence: "node --test lib/a.test.js" }],
  openspecValidate: async () => ({ status: "pass", output: "valid" }),
};

const ciOf = (status, reason = null) => async () => ({ status, reason });

// ── the pure three-condition rule ───────────────────────────────────────────

test("ciNotApplicableOf: ALL three absent -> not_applicable with the one reason", () => {
  assert.deepEqual(
    ciNotApplicableOf({ file: null, snapshotSha: null, remotes: [] }),
    { status: "not_applicable", reason: NO_CI_PREDICATE_REASON },
  );
});

test("ciNotApplicableOf: one predicate source present keeps the old path (null)", () => {
  assert.equal(ciNotApplicableOf({ file: "/tmp/ci.json", snapshotSha: null, remotes: [] }), null);
  assert.equal(ciNotApplicableOf({ file: null, snapshotSha: "c".repeat(40), remotes: [] }), null);
  assert.equal(ciNotApplicableOf({ file: null, snapshotSha: null, remotes: ["origin"] }), null);
});

test("ciNotApplicableOf: unreadable remotes (null) is NOT 'no remote'", () => {
  // A probe must never launder "could not read" into "not applicable".
  assert.equal(ciNotApplicableOf({ file: null, snapshotSha: null, remotes: null }), null);
});

test("gitRemoteNamesOf: a failed git read returns null, never []", () => {
  assert.equal(gitRemoteNamesOf("/no/such/repo", { exec: () => { throw new Error("no git"); } }), null);
  assert.equal(gitRemoteNamesOf("", { exec: () => "origin\n" }), null);
  assert.deepEqual(gitRemoteNamesOf("/repo", { exec: () => "" }), []);
  assert.deepEqual(gitRemoteNamesOf("/repo", { exec: () => "origin\nupstream\n" }), ["origin", "upstream"]);
});

// ── the workflow-inventory rule (2026-12-18, logto-manifest-in-infra) ───────
//
// fd-infra-deploy has a github remote but its workflows are mirror-to-gitee /
// substrate-kernel-health — nothing the "CI" filter can ever match, so every
// deploy-repo card answered ci=unknown forever. The judge does not exist.

test("ciWorkflowAbsentOf: no CI-shaped workflow -> not_applicable with its own reason", () => {
  assert.deepEqual(
    ciWorkflowAbsentOf({ workflowNames: ["mirror-to-gitee", "substrate-kernel-health"] }),
    { status: "not_applicable", reason: NO_CI_WORKFLOW_REASON },
  );
});

test("ciWorkflowAbsentOf: a matching workflow (exact or containing) keeps the old path (null)", () => {
  assert.equal(ciWorkflowAbsentOf({ workflowNames: ["CI", "image-publish"] }), null);
  assert.equal(ciWorkflowAbsentOf({ workflowNames: ["ci"] }), null); // engine repos ship lowercase
  assert.equal(ciWorkflowAbsentOf({ workflowNames: ["unit-and-lint-ci"] }), null);
});

test("ciWorkflowAbsentOf: unreadable inventory (null/not array) is NOT 'no workflow'", () => {
  assert.equal(ciWorkflowAbsentOf({ workflowNames: null }), null);
  assert.equal(ciWorkflowAbsentOf({}), null);
  // An EMPTY list is readable and means no workflows at all — that IS the case.
  assert.deepEqual(ciWorkflowAbsentOf({ workflowNames: [] }), { status: "not_applicable", reason: NO_CI_WORKFLOW_REASON });
});

test("githubWorkflowNamesOf: a failed gh read returns null, never []", () => {
  assert.equal(githubWorkflowNamesOf("o/r", { exec: () => { throw new Error("gh down"); } }), null);
  assert.equal(githubWorkflowNamesOf(null), null);
  assert.deepEqual(githubWorkflowNamesOf("o/r", { exec: () => "CI\nimage\n" }), ["CI", "image"]);
});

test("githubCiProbe: no run + no CI-shaped workflow -> not_applicable, not unknown", async () => {
  // gh `run list` answers [] and `workflow list` says none are CI-shaped:
  // the permanent-unknown card becomes a judged not_applicable.
  const exec = (cmd, args) => {
    if (cmd !== "gh") throw new Error("unexpected cmd");
    const a = args.join(" ");
    if (a.includes("workflow list")) return { stdout: "mirror-to-gitee\nsubstrate-kernel-health\n" };
    if (a.includes("run list")) return { stdout: "[]" };
    if (a.includes("commits/")) return { stdout: `${"a".repeat(40)}\n` };
    throw new Error(`unexpected gh call: ${a}`);
  };
  const probe = buildGithubCiProbe({ slug: "o/r", sha: "a".repeat(40), gh: "gh", exec, workflowNamesOf: () => githubWorkflowNamesOf("o/r", { exec }) });
  const v = await probe();
  assert.equal(v.status, "not_applicable");
  assert.equal(v.reason, NO_CI_WORKFLOW_REASON);
});

test("githubCiProbe: no run but a CI-shaped workflow exists stays unknown (the old path)", async () => {
  const exec = (cmd, args) => {
    if (cmd !== "gh") throw new Error("unexpected cmd");
    const a = args.join(" ");
    if (a.includes("run list")) return { stdout: "[]" };
    if (a.includes("commits/")) return { stdout: `${"a".repeat(40)}\n` };
    throw new Error(`unexpected gh call: ${a}`);
  };
  const probe = buildGithubCiProbe({ slug: "o/r", sha: "a".repeat(40), gh: "gh", exec, workflowNamesOf: () => ["CI"] });
  const v = await probe();
  assert.equal(v.status, "unknown");
});

test("buildCiNotApplicableProbe: remote-less -> a real not_applicable probe", async () => {
  const probe = buildCiNotApplicableProbe({ repoLoc: "/repo", envFile: null, exec: () => "" });
  assert.equal(typeof probe, "function");
  assert.deepEqual(await probe(), { status: "not_applicable", reason: NO_CI_PREDICATE_REASON });
});

test("buildCiNotApplicableProbe: null (not injected) when any predicate source exists", () => {
  // A remote -> the github/snapshot chain keeps its judge.
  assert.equal(buildCiNotApplicableProbe({ repoLoc: "/repo", envFile: null, exec: () => "origin\n" }), null);
  // An explicit verdict file -> the file probe keeps its judge.
  assert.equal(
    buildCiNotApplicableProbe({ repoLoc: "/repo", file: "/tmp/ci.json", envFile: null, exec: () => "" }),
    null,
  );
  // A ci-snapshot sha -> the snapshot bridge keeps its judge.
  assert.equal(
    buildCiNotApplicableProbe({ repoLoc: "/repo", snapshotSha: "d".repeat(40), envFile: null, exec: () => "" }),
    null,
  );
  // Cannot read the repo -> unknown stays unknown (no probe override).
  assert.equal(
    buildCiNotApplicableProbe({ repoLoc: "/repo", envFile: null, exec: () => { throw new Error("boom"); } }),
    null,
  );
});

// ── 1.1: the gate keeps the word and folds it as satisfied ──────────────────

test("gate: remote-less ci -> not_applicable by name, verdict pass, missing [] + inapplicable [ci]", async () => {
  const gate = await runTideGate({
    task: TASK,
    evidence: { changedFiles: CHANGED },
    probes: { ...PASS_PROBES, ci: ciOf("not_applicable", NO_CI_PREDICATE_REASON) },
  });
  assert.equal(gate.verdict, "pass", JSON.stringify(gate.checks));
  assert.equal(gate.ok, true);
  assert.deepEqual(gate.missing, []);
  assert.deepEqual(gate.inapplicable, ["ci"]);
  const ci = gate.checks.find((c) => c.id === "ci");
  assert.equal(ci.status, "not_applicable", "the word is preserved, never rewritten to pass/unknown");
  assert.equal(ci.reason, NO_CI_PREDICATE_REASON, "not_applicable carries its reason");
  assert.equal(gateEvidenceComplete(gate), true);
  assert.equal(assertMergeAllowed({ gate, runtimePreset: "conductor" }).ok, true);
});

test("gate: a remote repo with no run stays unknown -> missing [ci], no inapplicable", async () => {
  // The normal chain answers unknown (blocked ② in tasks.md 1.1).
  const gate = await runTideGate({
    task: TASK,
    evidence: { changedFiles: CHANGED },
    probes: { ...PASS_PROBES, ci: ciOf("unknown", "no run for this commit") },
  });
  assert.equal(gate.verdict, "unknown");
  assert.equal(gate.ok, false);
  assert.deepEqual(gate.missing, ["ci"]);
  assert.deepEqual(gate.inapplicable, []);
  assert.equal(gateEvidenceComplete(gate), false);
  const merge = assertMergeAllowed({ gate, runtimePreset: "conductor" });
  assert.equal(merge.ok, false);
  assert.deepEqual(merge.missing, ["ci"]);
});

test("gate: a repo WITH a verdict file keeps the pass path byte for byte", async () => {
  const gate = await runTideGate({
    task: TASK,
    evidence: { changedFiles: CHANGED },
    probes: { ...PASS_PROBES, ci: ciOf("pass") },
  });
  assert.equal(gate.verdict, "pass");
  assert.deepEqual(gate.missing, []);
  assert.deepEqual(gate.inapplicable, []);
  assert.equal(gate.checks.find((c) => c.id === "ci").status, "pass");
});

test("gate: not_applicable does not mask a real failure elsewhere", async () => {
  const gate = await runTideGate({
    task: TASK,
    evidence: { changedFiles: CHANGED },
    probes: {
      ci: ciOf("not_applicable", NO_CI_PREDICATE_REASON),
      acceptance: async () => [{ id: "a1", status: "fail", evidence: "red" }],
      openspecValidate: PASS_PROBES.openspecValidate,
    },
  });
  assert.equal(gate.verdict, "block");
  assert.deepEqual(gate.missing, ["acceptance"]);
  assert.deepEqual(gate.inapplicable, ["ci"]);
  assert.equal(gateEvidenceComplete(gate), false);
});

test("gate: env_gated_pending still admits on satisfied checks + named device tail", async () => {
  const task = { ...TASK, taskClass: { codeableTaskIds: ["1.1"], envGatedTaskIds: ["1.2"] } };
  const gate = await runTideGate({
    task,
    evidence: { changedFiles: CHANGED },
    probes: {
      ci: ciOf("not_applicable", NO_CI_PREDICATE_REASON),
      acceptance: async () => [{ id: "1.1", status: "pass" }],
      openspecValidate: PASS_PROBES.openspecValidate,
    },
  });
  assert.equal(gate.verdict, ENV_GATED_PENDING, JSON.stringify(gate.checks));
  assert.deepEqual(gate.missing, []);
  assert.deepEqual(gate.envGatedPending.taskIds, ["1.2"]);
  const admission = assertMergeAllowed({ gate, runtimePreset: "conductor", allowEnvGatedPending: true });
  assert.equal(admission.ok, true, JSON.stringify(admission));
});

test("gate: env-gated-only acceptance with every item verified pass -> pass, not unknown", async () => {
  const task = { ...TASK, taskClass: { codeableTaskIds: [], envGatedTaskIds: ["t-tail"] } };
  const gate = await runTideGate({
    task,
    evidence: { changedFiles: CHANGED },
    probes: {
      ci: ciOf("pass"),
      acceptance: async () => [{ id: "t-tail", status: "pass" }],
      openspecValidate: PASS_PROBES.openspecValidate,
    },
  });
  assert.equal(gate.verdict, "pass", JSON.stringify(gate.checks));
  assert.deepEqual(gate.missing, []);
  assert.equal(gate.checks.find((c) => c.id === "acceptance").status, "pass");
});

test("gate: env-gated-only acceptance with a pending tail -> env_gated_pending with the tail named", async () => {
  const task = { ...TASK, taskClass: { codeableTaskIds: [], envGatedTaskIds: ["t-tail"] } };
  const gate = await runTideGate({
    task,
    evidence: { changedFiles: CHANGED },
    probes: {
      ci: ciOf("pass"),
      acceptance: async () => [{ id: "t-tail", status: "unknown" }],
      openspecValidate: PASS_PROBES.openspecValidate,
    },
  });
  assert.equal(gate.verdict, ENV_GATED_PENDING, JSON.stringify(gate.checks));
  assert.deepEqual(gate.missing, []);
  assert.deepEqual(gate.envGatedPending.taskIds, ["t-tail"]);
});

test("gateEvidenceComplete: unknown never satisfies; a duplicated id conflicts", () => {
  const ok = (ci) => ({
    verdict: "pass",
    checks: [
      { id: "file-whitelist", status: "pass" },
      ci,
      { id: "acceptance", status: "pass" },
      { id: "openspec", status: "pass" },
    ],
  });
  assert.equal(gateEvidenceComplete(ok({ id: "ci", status: "not_applicable" })), true);
  assert.equal(gateEvidenceComplete(ok({ id: "ci", status: "unknown" })), false);
  assert.equal(gateEvidenceComplete({
    verdict: "pass",
    checks: [
      { id: "file-whitelist", status: "pass" },
      { id: "ci", status: "pass" },
      { id: "ci", status: "unknown" },
      { id: "acceptance", status: "pass" },
      { id: "openspec", status: "pass" },
    ],
  }), false);
});

test("gateCheckSatisfied: pass | not_applicable satisfy, everything else does not", () => {
  assert.equal(gateCheckSatisfied({ status: "pass" }), true);
  assert.equal(gateCheckSatisfied({ status: "not_applicable" }), true);
  assert.equal(gateCheckSatisfied({ status: "unknown" }), false);
  assert.equal(gateCheckSatisfied({ status: "fail" }), false);
  assert.equal(gateCheckSatisfied(null), false);
});

// ── 1.2: codeOrigin — the tree that judged ─────────────────────────────────

test("codeOriginOf: source-tree module URLs are source; the bundle is bundle", () => {
  // URL literals fed to a PURE classifier — never resolved on this machine.
  assert.equal(codeOriginOf("file:///Users/x/repo/server/tide-gate.js"), "source"); // absolute-ok: pure classifier fixture
  assert.equal(codeOriginOf("file:///Users/x/repo/server/tide-dispatch.js"), "source"); // absolute-ok: pure classifier fixture
  assert.equal(codeOriginOf("file:///Users/x/repo/scripts/tide-run-backlog.mjs"), "source"); // absolute-ok: pure classifier fixture
  assert.equal(codeOriginOf("file:///Users/x/pkg/dist/facet.js"), "bundle"); // absolute-ok: pure classifier fixture
  assert.equal(codeOriginOf("data:text/javascript;base64,AAAA"), "bundle");
  assert.equal(codeOriginOf(null), "bundle");
  assert.equal(codeOriginOf(""), "bundle");
});

test("TIDE_CODE_ORIGIN is this module's own, honest answer", () => {
  // These unit tests import server/tide-gate.js from the repo, so the module
  // URL really is a source file; this pins that the constant is derived, not
  // hard-coded.
  assert.equal(TIDE_CODE_ORIGIN, "source");
});

test("gateEventDetail: the event names codeOrigin and keeps the evidence compact", () => {
  const gate = {
    verdict: "pass",
    missing: [],
    checks: [
      { id: "ci", status: "not_applicable", reason: NO_CI_PREDICATE_REASON },
      { id: "acceptance", status: "pass", reason: null },
    ],
  };
  const detail = gateEventDetail(
    gate,
    { changedFiles: ["lib/a.js"], exitCode: 0, workspace: "/w", output: "x".repeat(400) },
    "verifier",
    "bundle",
  );
  assert.equal(detail.codeOrigin, "bundle");
  assert.equal(detail.byRole, "verifier");
  assert.equal(detail.verdict, "pass");
  assert.deepEqual(detail.missing, []);
  assert.deepEqual(detail.checks, [
    { id: "ci", status: "not_applicable", reason: NO_CI_PREDICATE_REASON },
    { id: "acceptance", status: "pass", reason: null },
  ]);
  assert.equal(detail.evidence.output.length, 300, "output is sampled, not a transcript");
  assert.deepEqual(detail.evidence.changedFiles, ["lib/a.js"]);
  // Default names the tree this module runs from, never a guess.
  assert.equal(gateEventDetail(gate, {}).codeOrigin, TIDE_CODE_ORIGIN);
});

test("verifierGateEvidenceOf: not_applicable counts as satisfied evidence", () => {
  const detail = {
    byRole: "verifier",
    verdict: "pass",
    checks: [
      { id: "file-whitelist", status: "pass" },
      { id: "ci", status: "not_applicable" },
      { id: "acceptance", status: "pass" },
      { id: "openspec", status: "pass" },
    ],
  };
  const ok = verifierGateEvidenceOf("t-1", detail);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual(ok.failing, []);

  const unknownCi = verifierGateEvidenceOf("t-1", {
    ...detail,
    checks: detail.checks.map((c) => (c.id === "ci" ? { id: "ci", status: "unknown" } : c)),
  });
  assert.equal(unknownCi.ok, false);
  assert.deepEqual(unknownCi.failing, ["ci"]);
});
