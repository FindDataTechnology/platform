import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { CORE_INVARIANTS, resolveGovernance, listWorkflowTemplates } from "../lib/workflow-templates.js";
import {
  workflowStateMachine,
  transitionPacketWorkflow,
  transitionStageWorkflow,
  packetCompletionEvidence,
  stageCompletionEvidence,
  evaluatePreflight,
} from "../lib/tide-workflow-state.js";
import {
  acquireLease,
  listLeases,
  findActiveLease,
  quotaForRun,
  markLeaseTerminal,
  sweepOrphanLeases,
  leaseStorePath,
} from "../lib/tide-worktree-lease.js";
import {
  appendCiRun,
  runLocalCi,
  runGithubActionsCi,
  evaluateReleaseGate,
  recordReleaseApproval,
  integrationHeadSha,
} from "../lib/tide-ci-release.js";
import {
  resolveDevModeSelection,
  loadDevModeSnapshot,
  validateDevModeManifest,
} from "../lib/development-modes.js";
import { explainDevMode, diffDevModeFromDefault } from "../lib/development-mode-explain.js";
import { modeMain } from "../facet/cli/mode-commands.mjs";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";
import { MODE_DOC_SECTIONS, checkModeDocs } from "../scripts/check-mode-docs.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runModeCli(argv) {
  const out = [];
  const errs = [];
  return modeMain(argv, { log: (x) => out.push(x), logError: (x) => errs.push(x) }).then((code) => ({
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
  }));
}

async function runSprintCli(argv, deps = {}) {
  const out = [];
  const errs = [];
  const env = deps.env ?? { ...process.env };
  if (env.FACET_SPRINT_MIN_FREE_MB === undefined) env.FACET_SPRINT_MIN_FREE_MB = "0";
  const code = await sprintMain(argv, {
    ...deps,
    env,
    log: (line) => out.push(line),
    logError: (line) => errs.push(line),
  });
  return {
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  };
}

function git(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function mapRepo() {
  const dir = tmpDir("tide-gov-repo-");
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
  fs.mkdirSync(path.join(dir, "product-blueprints"), { recursive: true });
  fs.writeFileSync(path.join(dir, "product-blueprints", "alpha.yaml"), `schema: product-blueprint/v1
version: 1
title: Alpha
user_stories:
  - id: us-alpha-one
    title: Alpha one story
    as_a: tester
    i_want: alpha works
    so_that: we know
    status: ready
    acceptance:
      - id: A1
        given: a repo
        when: alpha runs
        then: it passes
`);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

test("governance templates pin core invariants and reject unsafe overrides", () => {
  const templates = listWorkflowTemplates({ repoRoot: REPO_ROOT });
  assert.ok(templates.templates.length >= 3);
  assert.ok(templates.templates.every((t) => t.ok === true), JSON.stringify(templates.templates));
  for (const inv of CORE_INVARIANTS) assert.ok(templates.templates.every((t) => t.invariants.includes(inv)), inv);

  const fast = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  assert.equal(fast.default, true);
  assert.equal(fast.execution.autoLand, false);
  assert.equal(fast.governance.template, "batch-ci-release@1");
  assert.deepEqual(fast.governance.invariants, [...CORE_INVARIANTS]);
  assert.equal(fast.governance.verification.perPacket, "targeted");
  assert.equal(fast.governance.verification.batch, "required");
  assert.equal(fast.governance.release.mode, "manual");
  assert.deepEqual(fast.governance.release.allowedCiProviders, ["github-actions"]);
  assert.equal(fast.governance.preflight.requireBlueprintStory, true);
  assert.equal(fast.governance.preflight.requireAcceptance, true);

  const bad = (params) => {
    const r = resolveGovernance({ governance: { template: "batch-ci-release@1", params }, repoRoot: REPO_ROOT });
    assert.equal(r.ok, false, JSON.stringify(params));
    return r.errors.join("; ");
  };
  assert.match(bad({ invariants: ["runtime-owned-state"] }), /invariants cannot be overridden/);
  assert.match(bad({ release: { allowPerPacketLand: true } }), /allowPerPacketLand cannot be true/);
  assert.match(bad({ worktree: { leaseRequired: false } }), /leaseRequired cannot be false/);
  assert.match(bad({ recovery: { granularity: "packet" } }), /recovery must be stage-level/);
  assert.match(bad({ verification: { batch: "optional" } }), /verification\.batch cannot be optional/);
  assert.match(bad({ release: { requiresApproval: false } }), /requiresApproval cannot be false/);
  assert.match(bad({ preflight: { requiredDocuments: ["../secret.md"] } }), /relative without \.\./);

  const good = resolveGovernance({
    governance: {
      template: "batch-ci-release@1",
      params: {
        verification: { perPacket: "full", ciProvider: "local" },
        release: { allowedCiProviders: ["github-actions", "local"] },
        worktree: { maxPerRun: 5 },
        preflight: { requiredDocuments: ["docs/check.md"] },
      },
    },
    repoRoot: REPO_ROOT,
  });
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.equal(good.governance.verification.perPacket, "full");
  assert.equal(good.governance.worktree.maxPerRun, 5);
  assert.deepEqual(good.governance.release.allowedCiProviders, ["github-actions", "local"]);
  assert.deepEqual(good.governance.preflight.requiredDocuments, ["docs/check.md"]);

  const exploration = resolveGovernance({ governance: { template: "exploration@1" }, repoRoot: REPO_ROOT });
  assert.equal(exploration.ok, true, JSON.stringify(exploration.errors));
  assert.equal(exploration.governance.release.mode, "none");

  // execution.autoLand=true is a hard manifest validation failure.
  const tempRepo = tmpDir("tide-gov-mode-repo-");
  try {
    const modeDir = path.join(tempRepo, "modes", "fast-sprint");
    fs.mkdirSync(modeDir, { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, "modes", "fast-sprint"), modeDir, { recursive: true });
    const manifestPath = path.join(modeDir, "mode.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.execution = { ...(manifest.execution ?? {}), autoLand: true };
    const validated = validateDevModeManifest(manifest, { expectedId: "fast-sprint", modeDir, repoRoot: REPO_ROOT });
    assert.equal(validated.ok, false);
    assert.ok(validated.errors.some((e) => /autoLand is not supported/.test(e)), JSON.stringify(validated.errors));
  } finally {
    fs.rmSync(tempRepo, { recursive: true, force: true });
  }
});

test("mode default resolution chain, playbook, diffFromDefault and generated docs", async () => {
  const dispatch = tmpDir("tide-gov-dispatch-");
  const activeFile = path.join(dispatch, "dev-mode");
  const baseEnv = { ...process.env, TIDE_DISPATCH_DIR: dispatch, TIDE_DEV_MODE: "", TIDE_SPRINT_DEV_MODE: "" };
  try {
    let sel = resolveDevModeSelection({ repoRoot: REPO_ROOT, env: baseEnv });
    assert.equal(sel.id, "fast-sprint");
    assert.equal(sel.source, "manifest-default");

    fs.writeFileSync(activeFile, "bdd\n");
    sel = resolveDevModeSelection({ repoRoot: REPO_ROOT, env: baseEnv });
    assert.equal(sel.id, "bdd");
    assert.equal(sel.source, "active-file");

    sel = resolveDevModeSelection({ explicit: "tdd", repoRoot: REPO_ROOT, env: baseEnv });
    assert.equal(sel.id, "tdd");
    assert.equal(sel.source, "explicit");

    sel = resolveDevModeSelection({ repoRoot: REPO_ROOT, env: { ...baseEnv, TIDE_DEV_MODE: "ddd" } });
    assert.equal(sel.id, "ddd");
    assert.equal(sel.source, "env");

    fs.writeFileSync(activeFile, "none\n");
    sel = resolveDevModeSelection({ repoRoot: REPO_ROOT, env: baseEnv });
    assert.equal(sel.id, "fast-sprint", "none clears override and falls back to manifest default");
    assert.equal(sel.source, "manifest-default");
    assert.equal(sel.selector, "none");

    fs.writeFileSync(activeFile, "auto\n");
    sel = resolveDevModeSelection({ repoRoot: REPO_ROOT, env: baseEnv });
    assert.equal(sel.id, null);
    assert.equal(sel.source, "auto");

    let r = await runModeCli(["use", "none", "--repo", REPO_ROOT, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.active, "none");
    assert.equal(r.out.effective.id, "fast-sprint");
    assert.equal(fs.readFileSync(activeFile, "utf8").trim(), "none");

    r = await runModeCli(["list", "--repo", REPO_ROOT, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.defaultMode, "fast-sprint");
    assert.equal(r.out.effective.id, "fast-sprint");
    const fast = r.out.modes.find((m) => m.id === "fast-sprint");
    const bdd = r.out.modes.find((m) => m.id === "bdd");
    assert.equal(fast.isDefault, true);
    assert.equal(bdd.isDefault, false);

    r = await runModeCli(["list", "--verbose", "--repo", REPO_ROOT, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const verboseFast = r.out.modes.find((m) => m.id === "fast-sprint");
    const verboseBdd = r.out.modes.find((m) => m.id === "bdd");
    assert.equal(verboseFast.playbook.schema, "tide-mode-playbook/1");
    assert.ok(verboseFast.playbook.phases.length >= 6);
    assert.ok(verboseFast.playbook.hardGuarantees.some((g) => g.id === "batch-ci-before-release"));
    assert.ok(verboseFast.playbook.hardGuarantees.some((g) => g.id === "explicit-release"));
    assert.ok(verboseFast.playbook.tunables.some((t) => t.path === "governance.preflight.requireAcceptance"));
    assert.equal(verboseBdd.diffFromDefault.isDefault, false);
    assert.equal(verboseBdd.diffFromDefault.defaultModeId, "fast-sprint");

    r = await runModeCli(["explain", "bdd", "--strict", "--repo", REPO_ROOT, "--file", activeFile]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.id, "bdd");
    assert.equal(r.out.playbook.modeId, "bdd");
    assert.equal(r.out.diffFromDefault.defaultModeId, "fast-sprint");
    assert.ok(Array.isArray(r.out.playbook.stateMachine.packet));
    assert.ok(r.out.playbook.stateMachine.packet.some((s) => s.id === "awaiting_release" && s.next.includes("landed")));

    const fastExplain = explainDevMode(loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT }));
    assert.equal(fastExplain.playbook.default, true);
    assert.equal(diffDevModeFromDefault(loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT }), loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT })).isDefault, true);

    // Generated docs exist, have exactly 7 fixed sections, and pass drift check.
    assert.equal(MODE_DOC_SECTIONS.length, 7);
    const docsDir = path.join(REPO_ROOT, "docs", "tide", "modes");
    const docFiles = fs.readdirSync(docsDir).filter((f) => f.endsWith(".md") && f !== "README.md");
    // 不锁死文档总数：每个内置模式都该有一篇生成的模式文档，但「恰好 N 篇」是
    // 会随新增模式变红的硬编码（orchestration-solution / pattern-shaping 各把它
    // 顶红过一次）。锁的是「每个模式都有文档」这件语义，这正是生成器存在的理由。
    const modeIds = fs
      .readdirSync(path.join(REPO_ROOT, "modes"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    assert.deepEqual(docFiles.map((f) => f.replace(/\.md$/, "")).sort(), modeIds, "每个内置模式都必须有生成的模式文档");
    for (const file of docFiles) {
      const content = fs.readFileSync(path.join(docsDir, file), "utf8");
      const headings = content.split("\n").filter((line) => /^## \d+\. /.test(line));
      assert.equal(headings.length, 7, file);
      assert.ok(content.includes("runtime-owned-state"), file);
    }
    assert.equal(checkModeDocs(["--repo", REPO_ROOT]), 0);
    assert.ok(fs.existsSync(path.join(REPO_ROOT, "docs", "tide", "workflow-governance.md")));
  } finally {
    fs.rmSync(dispatch, { recursive: true, force: true });
  }
});

test("workflow state machine and completion evidence reject marker-only completion", () => {
  const machine = workflowStateMachine();
  assert.ok(machine.packet.states.includes("awaiting_release"));
  assert.ok(machine.stage.states.includes("passed"));

  const packet = { id: "pkt-001", status: "queued", workflowState: "queued" };
  const tr = transitionPacketWorkflow(packet, "running", { actor: "test", reason: "start" });
  assert.equal(tr.changed, true);
  assert.equal(packet.workflowState, "running");
  assert.equal(packet.stateLog.length, 1);
  assert.equal(packet.stateLog[0].from, "queued");
  assert.throws(() => transitionPacketWorkflow(packet, "landed"), (err) => err.code === "WORKFLOW_INVALID_TRANSITION");

  // Same-state transitions are no-ops on stateLog, but must re-sync a drifted legacy `status`
  // (resetStaleRunningPackets used to leave status=interrupted with workflowState=running,
  // which made the resume call a silent no-op and kept the packet looking interrupted).
  const drifted = { id: "pkt-003", status: "interrupted", workflowState: "running" };
  const resync = transitionPacketWorkflow(drifted, "running", { actor: "test", reason: "resume" });
  assert.equal(resync.changed, false);
  assert.equal(drifted.status, "running");
  assert.equal(drifted.workflowState, "running");
  const stale = transitionPacketWorkflow(drifted, "interrupted", { actor: "test", reason: "stale runner reset", evidence: null });
  assert.equal(stale.changed, true);
  assert.equal(drifted.status, "interrupted");
  assert.equal(drifted.workflowState, "interrupted");

  const doneOnly = { id: "pkt-002", resultMarker: "DONE", status: "running", workflowState: "running" };
  const noEvidence = packetCompletionEvidence(doneOnly, { method: { stages: [] }, gateEval: { ok: true, blocking: [], gateResults: [], documentResults: [] } });
  assert.equal(noEvidence.ok, false);
  assert.ok(noEvidence.issues.some((i) => /no committed changes/.test(i)));

  const withEvidence = { ...doneOnly, commitSha: "abc123", changedFiles: ["src/a.js"] };
  const okEvidence = packetCompletionEvidence(withEvidence, { method: { stages: [] }, gateEval: { ok: true, blocking: [], gateResults: [{ id: "acceptance", status: "passed" }], documentResults: [] } });
  assert.equal(okEvidence.ok, true, JSON.stringify(okEvidence.issues));
  assert.equal(okEvidence.evidence.commitSha, "abc123");

  const blocked = packetCompletionEvidence({ ...withEvidence, resultMarker: "BLOCKED" }, { method: { stages: [] } });
  assert.equal(blocked.ok, false);
  assert.ok(blocked.issues.some((i) => /BLOCKED/.test(i)));

  const serialPacket = {
    id: "pkt-serial",
    resultMarker: "DONE",
    commitSha: "abc123",
    changedFiles: ["a"],
    stageResults: [{ stage: "red", status: "passed" }, { stage: "green", status: "failed" }],
  };
  const serialFail = packetCompletionEvidence(serialPacket, { method: { stageExecution: "serial", stages: [{ id: "red" }, { id: "green" }] } });
  assert.equal(serialFail.ok, false);
  assert.ok(serialFail.issues.some((i) => /stage green not passed/.test(i)));

  const stagePacket = { stageResults: [] };
  transitionStageWorkflow(stagePacket, 0, "passed", { actor: "test" });
  assert.equal(stagePacket.stageResults[0].status, "passed");
  const st = { stageResults: [{ stage: "red", status: "pending" }] };
  transitionStageWorkflow(st, 0, "running", { actor: "test" });
  transitionStageWorkflow(st, 0, "passed", { actor: "test", evidence: { commitSha: "a" } });
  assert.equal(st.stageResults[0].status, "passed");
  assert.ok(st.stageStateLog.length >= 2);
  assert.throws(() => transitionStageWorkflow(st, 0, "running"), (err) => err.code === "WORKFLOW_INVALID_TRANSITION");

  const stageNoEvidence = stageCompletionEvidence({}, { stage: "red", commit: { ok: true, changed: false, commitSha: "x" }, stageEval: { ok: true, gateResults: [], documentResults: [] } });
  assert.equal(stageNoEvidence.ok, false);
  const stageOk = stageCompletionEvidence({}, { stage: "red", commit: { ok: true, changed: true, commitSha: "x", changedFiles: ["a"] }, stageEval: { ok: true, gateResults: [{ id: "g1", stage: "red", status: "passed" }], documentResults: [] } });
  assert.equal(stageOk.ok, true, JSON.stringify(stageOk.issues));
});

test("preflight blocks missing source docs/acceptance before any model turn", () => {
  const wt = tmpDir("tide-gov-preflight-");
  try {
    fs.mkdirSync(path.join(wt, "product-blueprints"), { recursive: true });
    fs.mkdirSync(path.join(wt, "openspec", "changes", "chg-1"), { recursive: true });
    fs.writeFileSync(path.join(wt, "product-blueprints", "alpha.yaml"), "schema: product-blueprint/v1\nuser_stories: []\n");
    fs.writeFileSync(path.join(wt, "openspec", "changes", "chg-1", "tasks.md"), "- [ ] do it\n");
    const gov = resolveGovernance({
      governance: {
        template: "batch-ci-release@1",
        params: { preflight: { enabled: true, requireBlueprintStory: true, requireAcceptance: true, requiredDocuments: ["docs/check.md"] } },
      },
      repoRoot: REPO_ROOT,
    }).governance;

    let res = evaluatePreflight({ packet: { id: "pkt-1", changeId: "chg-1", source: "active_change" }, worktree: wt, governance: gov });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => /docs\/check\.md/.test(i)), "required document missing blocks");
    fs.mkdirSync(path.join(wt, "docs"), { recursive: true });
    fs.writeFileSync(path.join(wt, "docs", "check.md"), "ok\n");
    res = evaluatePreflight({ packet: { id: "pkt-1", changeId: "chg-1", source: "active_change" }, worktree: wt, governance: gov });
    assert.equal(res.ok, true, JSON.stringify(res.issues));

    res = evaluatePreflight({ packet: { id: "pkt-2", changeId: "missing-change", source: "active_change" }, worktree: wt, governance: gov });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => /active change source documents missing/.test(i)));

    // A packet whose final task was "archive the change" leaves the docs under
    // openspec/changes/archive/<date>-<id>/; resumed preflight must accept that.
    fs.mkdirSync(path.join(wt, "openspec", "changes", "archive", "2026-12-31-chg-2"), { recursive: true });
    fs.writeFileSync(path.join(wt, "openspec", "changes", "archive", "2026-12-31-chg-2", "tasks.md"), "- [x] done\n");
    res = evaluatePreflight({ packet: { id: "pkt-7", changeId: "chg-2", source: "active_change" }, worktree: wt, governance: gov });
    assert.equal(res.ok, true, "archived change source documents satisfy preflight: " + JSON.stringify(res.issues));

    res = evaluatePreflight({ packet: { id: "pkt-3", blueprint: "alpha", storyId: "us-alpha-one", acceptance: ["A1"] }, worktree: wt, governance: gov });
    assert.equal(res.ok, true, JSON.stringify(res.issues));
    res = evaluatePreflight({ packet: { id: "pkt-4", blueprint: "alpha", storyId: "us-alpha-one", acceptance: [] }, worktree: wt, governance: gov });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => /acceptance/.test(i)));
    res = evaluatePreflight({ packet: { id: "pkt-5", blueprint: "ghost", storyId: "us-ghost", acceptance: ["A1"] }, worktree: wt, governance: gov });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => /blueprint source document missing/.test(i)));

    const disabled = resolveGovernance({
      governance: { template: "batch-ci-release@1", params: { preflight: { enabled: false } } },
      repoRoot: REPO_ROOT,
    }).governance;
    res = evaluatePreflight({ packet: { id: "pkt-6" }, worktree: wt, governance: disabled });
    assert.equal(res.ok, true);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }

test("preflight accepts domain-pattern rollout packets grounded in domain-pattern.yaml", () => {
  const wt = tmpDir("tide-gov-preflight-dp-");
  try {
    const gov = resolveGovernance({
      governance: { template: "batch-ci-release@1", params: { preflight: { enabled: true, requireBlueprintStory: true, requireAcceptance: true } } },
      repoRoot: REPO_ROOT,
    }).governance;
    const packet = {
      id: "pkt-1",
      source: "domain_pattern",
      candidateId: "domain-pattern:serious-text:data-surfaces",
      acceptance: [{ id: "A1", text: "audit 中该模块 implementation.state=implemented" }],
    };
    let res = evaluatePreflight({ packet, worktree: wt, governance: gov });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => /domain-pattern source manifest missing/.test(i)));
    fs.writeFileSync(path.join(wt, "domain-pattern.yaml"), "schema: domain-pattern-adoption/v1\ndomain: serious-text\n");
    res = evaluatePreflight({ packet, worktree: wt, governance: gov });
    assert.equal(res.ok, true, JSON.stringify(res.issues));
    res = evaluatePreflight({ packet: { ...packet, acceptance: [] }, worktree: wt, governance: gov });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => /acceptance/.test(i)));
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});
});

test("worktree lease enforces quota, tracks kinds, and sweeps orphans", () => {
  const dispatch = tmpDir("tide-gov-lease-");
  try {
    const dirs = ["w1", "w2", "w3", "w4"].map((name) => {
      const dir = path.join(dispatch, name);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    });
    const runId = "sprint-lease";
    const first = acquireLease({ dispatchDir: dispatch, worktree: dirs[0], runId, packetId: "pkt-001", kind: "packet", maxPerRun: 1, env: process.env });
    assert.ok(first.leaseId);
    assert.equal(findActiveLease({ dispatchDir: dispatch, worktree: dirs[0] }).leaseId, first.leaseId);
    assert.throws(
      () => acquireLease({ dispatchDir: dispatch, worktree: dirs[1], runId, packetId: "pkt-002", kind: "packet", maxPerRun: 1, env: process.env }),
      (err) => err.code === "WORKTREE_LEASE_QUOTA",
    );
    // Integration/landing leases are runtime resources but do not consume packet quota.
    const integration = acquireLease({ dispatchDir: dispatch, worktree: dirs[1], runId, kind: "integration", maxPerRun: 1, env: process.env });
    assert.ok(integration.leaseId);
    assert.equal(quotaForRun({ dispatchDir: dispatch, runId, maxPerRun: 1 }).active, 1);
    assert.deepEqual(quotaForRun({ dispatchDir: dispatch, runId, maxPerRun: 1 }).remaining, 0);

    const second = acquireLease({ dispatchDir: dispatch, worktree: dirs[2], runId, packetId: "pkt-002", kind: "packet", maxPerRun: 2, ownerPid: 999999, env: process.env });
    const third = acquireLease({ dispatchDir: dispatch, worktree: dirs[3], runId, packetId: "pkt-003", kind: "packet", maxPerRun: 3, env: process.env });
    assert.ok(second.leaseId && third.leaseId);
    // Missing worktree and dead owner are swept (directory removed for dead-owner lease).
    fs.rmSync(dirs[3], { recursive: true, force: true });
    markLeaseTerminal({ dispatchDir: dispatch, leaseId: integration.leaseId });
    const swept = sweepOrphanLeases({ dispatchDir: dispatch, removeWorktrees: true, isAlive: (pid) => pid === process.pid });
    assert.ok(swept.swept.length >= 3, JSON.stringify(swept));
    assert.equal(fs.existsSync(dirs[2]), false, "dead-owner worktree removed");
    assert.ok(swept.swept.some((l) => l.worktree === dirs[2] && l.orphanReason === "dead-owner" && l.worktreeRemoved));
    assert.ok(swept.swept.some((l) => l.worktree === dirs[3] && l.orphanReason === "missing-worktree"));
    assert.ok(swept.swept.some((l) => l.worktree === dirs[1] && l.orphanReason === "terminal" && l.worktreeRemoved));
    assert.equal(swept.active, 1, "live packet lease remains active");
    assert.ok(fs.existsSync(leaseStorePath(dispatch)));
    assert.equal(listLeases({ dispatchDir: dispatch, activeOnly: true }).length, 1);
  } finally {
    fs.rmSync(dispatch, { recursive: true, force: true });
  }
});

test("batch CI receipts bind exact integration SHA and release gate requires CI + explicit approval", () => {
  const wt = tmpDir("tide-gov-ci-");
  try {
    const sha = "a".repeat(40);
    const governance = resolveGovernance({ governance: { template: "batch-ci-release@1" }, repoRoot: REPO_ROOT }).governance;
    const base = () => ({
      sprintId: "sprint-ci",
      integration: { headSha: sha, mergeSha: sha, branch: "sprint/sprint-ci/integration" },
      packets: [{ id: "pkt-001", status: "integrated", workflowState: "integrated" }],
      ciRuns: [],
      releases: [],
    });
    let sprint = base();
    let gate = evaluateReleaseGate(sprint, governance);
    assert.equal(gate.ok, false);
    assert.ok(gate.errors.some((e) => e.code === "RELEASE_CI_REQUIRED"));
    assert.ok(gate.errors.some((e) => e.code === "RELEASE_APPROVAL_REQUIRED"));

    const missing = runLocalCi(sprint, { command: null });
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, "CI_COMMAND_MISSING");

    const failing = runLocalCi(sprint, { command: "node -e \"process.exit(1)\"", cwd: wt });
    assert.equal(failing.ok, false);
    assert.equal(failing.error.code, "CI_COMMAND_FAILED");
    assert.equal(failing.run.status, "failed");
    assert.equal(failing.run.sha, sha);

    const localOk = runLocalCi(sprint, { command: "node -e \"console.log('batch-ok')\"", cwd: wt });
    assert.equal(localOk.ok, true, JSON.stringify(localOk));
    assert.equal(localOk.run.status, "passed");
    assert.equal(localOk.run.sha, sha);
    assert.equal(localOk.run.provider, "local");
    assert.ok(localOk.run.logDigest.startsWith("sha256:"));
    // Default allowedCiProviders is github-actions only: local evidence is not releasable.
    gate = evaluateReleaseGate(sprint, governance);
    assert.equal(gate.ok, false);
    assert.ok(gate.errors.some((e) => e.code === "RELEASE_CI_NOT_PASSED"));
    assert.equal(gate.ciRun, null);

    // A github-actions receipt bound to the exact SHA satisfies the CI prerequisite.
    sprint = base();
    const ghRun = appendCiRun(sprint, {
      provider: "github-actions",
      workflow: "ci.yml",
      sha,
      runId: 101,
      status: "passed",
      conclusion: "success",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    });
    gate = evaluateReleaseGate(sprint, governance);
    assert.equal(gate.ok, false);
    assert.deepEqual(gate.errors.map((e) => e.code), ["RELEASE_APPROVAL_REQUIRED"]);
    assert.equal(gate.ciRun.id, ghRun.id);

    const noBy = recordReleaseApproval(sprint, { by: "" });
    assert.equal(noBy.ok, false);
    assert.equal(noBy.error.code, "RELEASE_APPROVER_REQUIRED");
    const approved = recordReleaseApproval(sprint, { by: "alice", note: "reviewed", ciRun: gate.ciRun, sha });
    assert.equal(approved.ok, true);
    gate = evaluateReleaseGate(sprint, governance);
    assert.equal(gate.ok, true, JSON.stringify(gate.errors));
    assert.equal(gate.approval.approvedBy, "alice");
    assert.equal(gate.approval.ciRunId, ghRun.id);
    assert.equal(gate.approval.sha, sha);

    // CI evidence for an older SHA cannot release a newer integration commit.
    const moved = { ...sprint, integration: { ...sprint.integration, headSha: "b".repeat(40), mergeSha: "b".repeat(40) }, releases: [] };
    gate = evaluateReleaseGate(moved, governance);
    assert.equal(gate.ok, false);
    assert.ok(gate.errors.some((e) => e.code === "RELEASE_CI_SHA_MISMATCH"));
    assert.equal(integrationHeadSha(moved), "b".repeat(40));

    const noRelease = resolveGovernance({ governance: { template: "exploration@1" }, repoRoot: REPO_ROOT }).governance;
    gate = evaluateReleaseGate(sprint, noRelease);
    assert.equal(gate.ok, false);
    assert.ok(gate.errors.some((e) => e.code === "RELEASE_NOT_ALLOWED"));
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("GitHub Actions CI adapter requires GitHub remote and strictly matches headSha", () => {
  const sha = "c".repeat(40);
  const sprint = {
    sprintId: "sprint-gh",
    integration: { headSha: sha, mergeSha: sha, branch: "sprint/sprint-gh/integration" },
    packets: [{ id: "pkt-001", status: "integrated", workflowState: "integrated" }],
    ciRuns: [],
    releases: [],
  };
  const calls = [];
  const ghRunner = (args) => {
    calls.push(args);
    if (args[0] === "workflow" && args[1] === "run") return { status: 0, stdout: "", stderr: "" };
    if (args[0] === "run" && args[1] === "list") {
      return {
        status: 0,
        stdout: JSON.stringify([
          { databaseId: 11, headSha: "d".repeat(40), status: "completed", conclusion: "success", url: "https://github.com/example/repo/actions/runs/11" },
          { databaseId: 12, headSha: sha, status: "completed", conclusion: "success", url: "https://github.com/example/repo/actions/runs/12" },
        ]),
        stderr: "",
      };
    }
    return { status: 1, stdout: "", stderr: "unexpected gh call" };
  };
  const ok = runGithubActionsCi(sprint, {
    workflow: "ci.yml",
    runner: ghRunner,
    wait: false,
    pollMs: 100,
    env: { TIDE_CI_REMOTE_URL: "https://github.com/example/repo.git" },
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.run.status, "passed");
  assert.equal(ok.run.sha, sha);
  assert.equal(ok.run.runId, 12, "must pick the run matching integration headSha, not a newer/other SHA");
  assert.ok(calls.some((args) => args[0] === "workflow" && args[1] === "run" && args.includes(`sha=${sha}`)));

  const gitee = runGithubActionsCi({ ...sprint, ciRuns: [] }, {
    workflow: "ci.yml",
    runner: ghRunner,
    wait: false,
    env: { TIDE_CI_REMOTE_URL: "git@gitee.com:finddata/repo.git" },
  });
  assert.equal(gitee.ok, false);
  assert.equal(gitee.error.code, "CI_REMOTE_NOT_GITHUB");

  const failedRunner = (args) => {
    if (args[0] === "workflow" && args[1] === "run") return { status: 0, stdout: "", stderr: "" };
    if (args[0] === "run" && args[1] === "list") {
      return { status: 0, stdout: JSON.stringify([{ databaseId: 21, headSha: sha, status: "completed", conclusion: "failure", url: "https://github.com/example/repo/actions/runs/21" }]), stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  const failed = runGithubActionsCi({ ...sprint, ciRuns: [] }, {
    workflow: "ci.yml",
    runner: failedRunner,
    wait: false,
    env: { TIDE_CI_REMOTE_URL: "https://github.com/example/repo.git" },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.run.status, "failed");
  assert.equal(failed.error.code, "CI_RUN_FAILED");
});

test("sprint CLI preflight blocks before model execution, recovers at stage granularity, and sweeps leases", async () => {
  const repo = mapRepo();
  const store = tmpDir("tide-gov-sprint-store-");
  const dispatch = tmpDir("tide-gov-sprint-dispatch-");
  const env = { ...process.env, TIDE_DISPATCH_DIR: dispatch };
  try {
    let r = await runSprintCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "preflight-sprint", "--dir", store], { env });
    assert.equal(r.code, 0, JSON.stringify(r));
    const recordPath = path.join(store, "preflight-sprint.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(rec.packets.length, 1);
    const pkt = rec.packets[0];
    Object.assign(pkt, {
      blueprint: null,
      storyId: null,
      story: null,
      storyRef: null,
      candidateId: "change:missing-change",
      changeId: "missing-change",
      source: "active_change",
      group: "missing-change",
      acceptance: [],
      documents: [],
    });
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    let chatCalls = 0;
    r = await runSprintCli(["run", "--id", "preflight-sprint", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--no-auto-integrate", "--timeout-ms", "5000"], {
      env,
      sleep: async () => {},
      runChatTurn: async () => { chatCalls += 1; throw new Error("model must not be called when preflight fails"); },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(chatCalls, 0, "preflight failure happens before any ACP/model turn");
    let after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(after.packets[0].status, "blocked");
    assert.equal(after.packets[0].workflowState, "blocked");
    assert.match(String(after.packets[0].lastError), /preflight failed:.*active change source documents missing/);
    assert.equal(after.packets[0].preflight.ok, false);
    assert.ok(after.packets[0].stateLog.some((e) => e.to === "blocked"));

    // Supply the source document; recover requeues and the packet can then complete.
    fs.mkdirSync(path.join(repo, "openspec", "changes", "missing-change"), { recursive: true });
    fs.writeFileSync(path.join(repo, "openspec", "changes", "missing-change", "tasks.md"), "- [ ] implement\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-qm", "add change source doc"]);
    r = await runSprintCli(["recover", "--id", "preflight-sprint", "--dir", store], { env });
    assert.equal(r.code, 0, JSON.stringify(r));
    after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(after.packets[0].status, "queued");
    r = await runSprintCli(["run", "--id", "preflight-sprint", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--no-auto-integrate", "--timeout-ms", "5000"], {
      env,
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, "changed.txt"), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented", sessionId: "sid-preflight" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(after.packets[0].preflight.ok, true, JSON.stringify(after.packets[0].preflight));
    assert.equal(["awaiting_integration", "integrated"].includes(after.packets[0].status), true, JSON.stringify(after.packets[0]));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(dispatch, { recursive: true, force: true });
  }

  // Stage-level recovery on a serial mode preserves passed stages + commit.
  const repo2 = mapRepo();
  const store2 = tmpDir("tide-gov-recover-store-");
  try {
    const tdd = loadDevModeSnapshot("tdd", { repoRoot: REPO_ROOT });
    const stages = tdd.method.stages;
    const record = {
      schema: "facet-sprint/1",
      sprintId: "serial-recover",
      repoRoot: repo2,
      worktreeRoot: path.join(store2, "workbenches"),
      status: "partially_integrated",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      mode: "tdd",
      modeSnapshot: tdd,
      packets: [{
        id: "pkt-001",
        status: "verify_failed",
        workflowState: "verify_failed",
        branch: "sprint/serial-recover/pkt-001",
        stageIndex: 1,
        commitSha: "deadbeef",
        changedFiles: ["a.txt"],
        stageResults: [
          { stage: stages[0].id, status: "passed", commitSha: "deadbeef" },
          { stage: stages[1].id, status: "failed", detail: "still red" },
        ],
        documents: [],
      }],
    };
    const recPath = path.join(store2, "serial-recover.json");
    fs.writeFileSync(recPath, JSON.stringify(record, null, 2) + "\n");
    const r = await runSprintCli(["recover", "--id", "serial-recover", "--dir", store2], { env: { ...process.env, TIDE_DISPATCH_DIR: store2 } });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.recoveryGranularity, "stage");
    const rec = JSON.parse(fs.readFileSync(recPath, "utf8"));
    const packet = rec.packets[0];
    assert.equal(packet.status, "queued");
    assert.equal(packet.stageIndex, 1);
    assert.equal(packet.commitSha, "deadbeef");
    assert.equal(packet.stageResults[0].status, "passed");
    assert.ok(packet.recoveryLog.some((e) => e.scope === "stage" && e.action === "resume-failed-stage" && e.reusedStages.includes(stages[0].id)));
    assert.ok(packet.stateLog.some((e) => e.to === "queued" && e.evidence?.reusedStages?.includes(stages[0].id)));

    // Explicit --reset is the only path that wipes stage evidence and resets the branch.
    packet.status = "verify_failed";
    packet.workflowState = "verify_failed";
    packet.stageIndex = 1;
    packet.stageResults = [
      { stage: stages[0].id, status: "passed" },
      { stage: stages[1].id, status: "failed" },
    ];
    fs.writeFileSync(recPath, JSON.stringify(rec, null, 2) + "\n");
    const reset = await runSprintCli(["recover", "--id", "serial-recover", "--dir", store2, "--reset"], { env: { ...process.env, TIDE_DISPATCH_DIR: store2 } });
    assert.equal(reset.code, 0, JSON.stringify(reset));
    const recReset = JSON.parse(fs.readFileSync(recPath, "utf8"));
    assert.equal(recReset.packets[0].stageResults.length, 0);
    assert.equal(recReset.packets[0].stageIndex, 0);
    assert.equal(recReset.packets[0].commitSha, null);
    assert.match(recReset.packets[0].branch, /-reset1$/);
    assert.ok(recReset.packets[0].recoveryLog.some((e) => e.scope === "packet" && e.action === "reset-packet"));
  } finally {
    fs.rmSync(repo2, { recursive: true, force: true });
    fs.rmSync(store2, { recursive: true, force: true });
  }

  // CLI worktree sweep removes orphan worktrees and updates the lease ledger.
  const sweepDispatch = tmpDir("tide-gov-sweep-");
  try {
    const wt = path.join(sweepDispatch, "orphan-wt");
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(path.join(wt, "file.txt"), "orphan\n");
    const lease = acquireLease({ dispatchDir: sweepDispatch, worktree: wt, runId: "sweep-run", packetId: "pkt-001", kind: "packet", ownerPid: 999999, env: process.env });
    assert.ok(lease.leaseId);
    const r = await runSprintCli(["worktree", "sweep"], { env: { ...process.env, TIDE_DISPATCH_DIR: sweepDispatch } });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.ok(r.out.swept.length >= 1, JSON.stringify(r.out));
    assert.equal(fs.existsSync(wt), false, "orphan worktree directory removed");
    assert.equal(listLeases({ dispatchDir: sweepDispatch, activeOnly: true }).length, 0);
  } finally {
    fs.rmSync(sweepDispatch, { recursive: true, force: true });
  }
});
