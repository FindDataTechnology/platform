import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadDevModeSnapshot, validateDevModeManifest } from "../lib/development-modes.js";
import {
  createWorkstream,
  editWorkstream,
  cloneWorkstream,
  archiveWorkstream,
  readWorkstream,
  listWorkstreams,
  pauseWorkstream,
  resumeWorkstream,
  removeWorkstream,
  cancelWorkstreamRun,
  autoRecoverWorkstreamRuns,
  workstreamRunDetail,
  consecutiveFailedRuns,
  claimCandidates,
  listClaims,
  releaseClaimsForRun,
  reconcileClaims,
  summarizeWorkstream,
  activeRunsForWorkstream,
  findRecoverableWorkstreamRun,
  recoverWorkstreamRun,
} from "../lib/tide-workstreams.js";
import { readSprintRecord, saveSprintRecord } from "../lib/facet-sprint.js";
import {
  acquireGlobalSlot,
  globalSlotStatus,
  withLandLock,
  landLockStatus,
} from "../lib/tide-slot-pool.js";
import { tickWorkstreamById, workstreamMain } from "../facet/cli/workstream-commands.mjs";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";
import express from "express";
import { registerSprintRoutes, readSprintSnapshot, buildWorkstreamsPayload } from "../facet/sprint-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function git(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepo() {
  const dir = tmpDir("tide-ws-repo-");
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(dir, "product-blueprints"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
  fs.writeFileSync(path.join(dir, "product-blueprints", "alpha.yaml"), `schema: product-blueprint/v1
version: 1
title: Alpha
user_stories:
  - id: us-alpha-one
    title: Alpha one story
    status: ready
    acceptance:
      - id: acc-alpha-one
        statement: Alpha one acceptance
  - id: us-alpha-two
    title: Alpha two story
    status: ready
    acceptance:
      - id: acc-alpha-two
        statement: Alpha two acceptance
`);
  fs.writeFileSync(path.join(dir, "product-blueprints", "beta.yaml"), `schema: product-blueprint/v1
version: 1
title: Beta
user_stories:
  - id: us-beta-one
    title: Beta one story
    status: ready
    acceptance:
      - id: acc-beta-one
        statement: Beta one acceptance
`);
  fs.mkdirSync(path.join(dir, "openspec", "changes", "change-x"), { recursive: true });
  fs.writeFileSync(path.join(dir, "openspec", "changes", "change-x", "tasks.md"), "- [ ] finish change x\n");
  fs.cpSync(path.join(REPO_ROOT, "modes"), path.join(dir, "modes"), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "objects", "registry"), path.join(dir, "objects", "registry"), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "objects", "templates"), path.join(dir, "objects", "templates"), { recursive: true });
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

function workspaceEnv() {
  const root = tmpDir("tide-ws-env-");
  const dispatchDir = path.join(root, "dispatch");
  const sprintDir = path.join(root, "sprint");
  fs.mkdirSync(dispatchDir, { recursive: true });
  fs.mkdirSync(sprintDir, { recursive: true });
  return {
    root,
    dispatchDir,
    sprintDir,
    env: { ...process.env, TIDE_DISPATCH_DIR: dispatchDir, FACET_SPRINT_DIR: sprintDir, TIDE_SPRINT_SYNC_BEFORE_PLAN: "0" },
  };
}

function objectBlocksForTemplate(templateId, packetId) {
  if (templateId === "doc-bdd-scenarios") {
    return {
      summary: `行为规格覆盖 ${packetId} 的核心用户行为与验收边界。`,
      scenarios: JSON.parse('[{"id":"SCN-1","title":"核心路径可完成","given":["系统处于可用初始状态"],"when":["执行故事描述的关键动作"],"then":["得到可观察且可验证的结果"],"status":"planned"}]'),
    };
  }
  if (templateId === "doc-ddd-domain-model") {
    return {
      summary: `为 ${packetId} 明确限界上下文、通用语言与核心聚合不变量。`,
      boundedContext: {
        name: "Tide 开发工作流",
        responsibility: "承载开发模式、阶段门禁与工作流执行",
        inScope: ["模式阶段编排", "门禁校验"],
        outOfScope: ["外部部署环境编排"],
      },
      ubiquitousLanguage: [
        { term: "工作流", definition: "绑定固定模式快照的并行执行实例" },
      ],
      aggregates: [
        { name: "工作流运行", root: "Workstream", invariants: ["同一候选故事只被一个工作流持有"] },
      ],
    };
  }
  if (templateId === "doc-spec-driven-spec") {
    return {
      summary: `规格明确 ${packetId} 的目标、接口契约、验收条件与验证方式。`,
      goals: ["明确接口契约与验收边界"],
      nonGoals: ["不扩展未声明能力"],
      requirements: [{
        id: "REQ-1",
        statement: "实现必须严格满足已声明的规格契约与验收条件",
        acceptance: ["相关测试与验收命令全部通过"],
      }],
      verification: [{ command: "node --test", expected: "全部相关测试通过" }],
    };
  }
  if (templateId === "doc-tdd-test-plan") {
    return {
      summary: `用红绿重构测试锁定 ${packetId} 的核心行为与边界条件。`,
      cases: [{
        id: "TEST-1",
        behavior: "目标行为在实现前失败、实现后通过",
        expected: "相关断言全部通过",
        command: "node --test",
      }],
      redGreenLog: [
        { phase: "red", command: "node --test", result: "新增测试按预期失败" },
        { phase: "green", command: "node --test", result: "新增测试通过" },
      ],
    };
  }
  if (templateId === "doc-discovery-brief") {
    return {
      summary: `围绕 ${packetId} 汇总探索证据、候选方案并形成可执行推荐。`,
      problem: "需要验证当前方向在真实工作流中的可行性与推进路径。",
      findings: [{ claim: "现有机制可复用", evidence: "仓库已有相关实现与测试", confidence: "medium" }],
      options: [{ name: "渐进接入", pros: ["风险可控"], cons: ["需要持续验证"] }],
      recommendation: "先以最小纵切验证，再按证据决定扩展范围。",
    };
  }
  return {
    summary: `完成 ${packetId} 的实现并通过对象文档门禁校验。`,
    changes: [{ area: "docs/tide", description: "补齐对象实例文档并验证门禁" }],
    verification: [{ command: "node --test", result: "targeted tests passed", status: "passed" }],
  };
}

function completeObjectDocument(worktree, doc, packetId) {
  const instanceFile = path.join(worktree, doc.path, "instance.json");
  const data = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
  data.status = "review";
  data.blocks = objectBlocksForTemplate(doc.template?.id, packetId);
  data.changelog = [
    ...(Array.isArray(data.changelog) ? data.changelog : []),
    { version: data.version, change: "补全 blocks 并提交评审" },
  ];
  fs.writeFileSync(instanceFile, JSON.stringify(data, null, 2) + "\n");
}

function fillPacketDocuments(packet, stageId = null) {
  for (const doc of packet.documents ?? []) {
    if (!doc.path) continue;
    if (stageId && doc.stage !== stageId) continue;
    if (doc.format === "object") {
      const instanceFile = path.join(packet.worktree, doc.path, "instance.json");
      if (fs.existsSync(instanceFile)) completeObjectDocument(packet.worktree, doc, packet.id);
      continue;
    }
    const target = path.join(packet.worktree, doc.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `# ${doc.title ?? doc.id}\n\n证据：${packet.id}\n`);
  }
}

function runSprintCli(argv, deps = {}) {
  const out = [];
  const errs = [];
  return sprintMain(argv, {
    ...deps,
    log: (line) => out.push(line),
    logError: (line) => errs.push(line),
  }).then((code) => ({
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  }));
}

test("builtin modes declare orchestration; batch labels Sprint while other strategies have no Sprint timebox", () => {
  const fast = loadDevModeSnapshot("fast-sprint", { env: process.env });
  assert.equal(fast.orchestration.strategy, "batch");
  assert.equal(fast.orchestration.label, "Sprint");
  assert.equal(fast.orchestration.workUnit, "story");
  assert.equal(fast.orchestration.timebox, "sprint");
  assert.equal(fast.orchestration.maxItems, 18);

  const tdd = loadDevModeSnapshot("tdd", { env: process.env });
  assert.equal(tdd.orchestration.strategy, "per-item");
  assert.equal(tdd.orchestration.maxItems, 1);
  assert.equal(tdd.orchestration.timebox, "none");

  const bdd = loadDevModeSnapshot("bdd", { env: process.env });
  assert.equal(bdd.orchestration.strategy, "per-item");
  assert.equal(bdd.orchestration.maxItems, 1);

  const ddd = loadDevModeSnapshot("ddd", { env: process.env });
  assert.equal(ddd.orchestration.strategy, "scope-stream");
  assert.equal(ddd.orchestration.timebox, "none");

  const discovery = loadDevModeSnapshot("discovery", { env: process.env });
  assert.equal(discovery.orchestration.strategy, "exploration-round");
  assert.equal(discovery.orchestration.timebox, "none");
});

test("orchestration validation rejects unknown strategies, invalid timebox, and per-item > 1 item", () => {
  const modeDir = path.join(REPO_ROOT, "modes", "tdd");
  const manifest = JSON.parse(fs.readFileSync(path.join(modeDir, "mode.json"), "utf8"));
  assert.equal(validateDevModeManifest(manifest, { expectedId: "tdd", modeDir, repoRoot: REPO_ROOT }).ok, true);

  const badStrategy = validateDevModeManifest({ ...manifest, orchestration: { ...manifest.orchestration, strategy: "parallel" } }, { expectedId: "tdd", modeDir, repoRoot: REPO_ROOT });
  assert.equal(badStrategy.ok, false);
  assert.ok(badStrategy.errors.some((e) => /orchestration.strategy/.test(e)));

  const badTimebox = validateDevModeManifest({ ...manifest, orchestration: { ...manifest.orchestration, timebox: "week" } }, { expectedId: "tdd", modeDir, repoRoot: REPO_ROOT });
  assert.equal(badTimebox.ok, false);
  assert.ok(badTimebox.errors.some((e) => /orchestration.timebox/.test(e)));

  const badMax = validateDevModeManifest({ ...manifest, orchestration: { ...manifest.orchestration, maxItems: 2 } }, { expectedId: "tdd", modeDir, repoRoot: REPO_ROOT });
  assert.equal(badMax.ok, false);
  assert.ok(badMax.errors.some((e) => /maxItems/.test(e)));

  const fastManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "modes", "fast-sprint", "mode.json"), "utf8"));
  const noOrch = { ...fastManifest };
  delete noOrch.orchestration;
  assert.equal(validateDevModeManifest(noOrch, { expectedId: "fast-sprint", modeDir: path.join(REPO_ROOT, "modes", "fast-sprint"), repoRoot: REPO_ROOT }).ok, true);
});

test("workstream CRUD pins mode snapshot, scope and strategy, and pause/resume/remove work", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  const ws = createWorkstream({
    id: "tdd-alpha",
    mode: "tdd",
    repo,
    blueprint: "alpha",
    maxSlots: 2,
    owner: "a@example.com",
    team: "team-alpha",
  }, { env, dispatchDir });
  assert.equal(ws.schema, "tide-workstream/1");
  assert.equal(ws.mode, "tdd");
  assert.equal(ws.strategy, "per-item");
  assert.equal(ws.label, "TDD 循环");
  assert.equal(ws.timebox, "none");
  assert.equal(ws.maxItems, 1);
  assert.equal(ws.maxSlots, 2);
  assert.equal(ws.scope.blueprint, "alpha");
  assert.equal(ws.modeSnapshot.orchestration.strategy, "per-item");
  assert.equal(ws.modeSnapshot.schema, "tide-development-mode-snapshot/1");

  assert.throws(() => createWorkstream({ id: "tdd-alpha", mode: "tdd", repo }, { env, dispatchDir }), (e) => e.code === "WORKSTREAM_EXISTS");
  assert.throws(() => createWorkstream({ id: "tdd-quota", mode: "tdd", repo, owner: "a@example.com" }, { env: { ...env, FACET_WORKSTREAM_QUOTA: "1" }, dispatchDir }), (e) => e.code === "WORKSTREAM_QUOTA_EXCEEDED");
  assert.throws(() => createWorkstream({ id: "tdd-quota2", mode: "tdd", repo, owner: "a@example.com" }, { env: { ...env, FACET_WORKSTREAM_USER_QUOTA: "1" }, dispatchDir }), (e) => e.code === "WORKSTREAM_USER_QUOTA_EXCEEDED");
  assert.equal(listWorkstreams({ dispatchDir }).length, 1);

  // Mutable settings are edited with audit; pinned mode/repo/strategy cannot change in place.
  const edited = editWorkstream("tdd-alpha", {
    name: "Alpha TDD (edited)",
    priority: 25,
    tags: ["Team-A", "urgent", "team-a"],
    maxSlots: 3,
    scope: { blueprint: "beta" },
    recoveryPolicy: { enabled: true, maxAttempts: 3, backoffMs: 0, statuses: ["failed", "verify_failed"], maxConsecutiveFailures: 4 },
  }, { dispatchDir, by: "tester", note: "tune policy" });
  assert.equal(edited.name, "Alpha TDD (edited)");
  assert.equal(edited.priority, 25);
  assert.deepEqual(edited.tags, ["team-a", "urgent"]);
  assert.equal(edited.maxSlots, 3);
  assert.equal(edited.scope.blueprint, "beta");
  assert.equal(edited.recoveryPolicy.maxAttempts, 3);
  assert.equal(edited.recoveryPolicy.maxConsecutiveFailures, 4);
  assert.equal(edited.editLog.length, 1);
  assert.equal(edited.editLog[0].by, "tester");
  assert.ok(edited.editLog[0].changes.includes("priority"));
  assert.throws(() => editWorkstream("tdd-alpha", { mode: "bdd" }, { dispatchDir }), (e) => e.code === "WORKSTREAM_FIELD_IMMUTABLE");
  assert.throws(() => editWorkstream("tdd-alpha", { maxSlots: 99 }, { dispatchDir }), (e) => e.code === "WORKSTREAM_SLOTS_INVALID");

  const cloned = cloneWorkstream("tdd-alpha", "tdd-beta", { name: "Beta clone", priority: 5, paused: true }, { dispatchDir });
  assert.equal(cloned.id, "tdd-beta");
  assert.equal(cloned.clonedFrom, "tdd-alpha");
  assert.deepEqual(cloned.modeSnapshot, edited.modeSnapshot);
  assert.equal(cloned.strategy, "per-item");
  assert.equal(cloned.status, "paused");
  assert.equal(cloned.priority, 5);
  assert.equal(cloned.scope.blueprint, "beta");
  assert.equal(listWorkstreams({ dispatchDir }).length, 2);

  assert.equal(pauseWorkstream("tdd-alpha", { dispatchDir, reason: "maintenance", by: "tester" }).status, "paused");
  assert.equal(readWorkstream("tdd-alpha", { dispatchDir }).pausedReason, "maintenance");
  assert.equal(resumeWorkstream("tdd-alpha", { dispatchDir }).status, "active");
  assert.equal(readWorkstream("tdd-alpha", { dispatchDir }).pausedReason, null);
  assert.equal(archiveWorkstream("tdd-alpha", { dispatchDir }).status, "archived");
  assert.throws(() => resumeWorkstream("tdd-alpha", { dispatchDir }), (e) => e.code === "WORKSTREAM_ARCHIVED");
  assert.equal(removeWorkstream("tdd-alpha", { dispatchDir }), true);
  assert.equal(readWorkstream("tdd-alpha", { dispatchDir }), null);
  assert.equal(removeWorkstream("tdd-alpha", { dispatchDir }), false);
  assert.equal(removeWorkstream("tdd-beta", { dispatchDir }), true);
});

test("workstream remove protects active runs unless forced and clears its claims", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  createWorkstream({ id: "tdd-guard", mode: "tdd", repo, blueprint: "alpha", maxSlots: 2 }, { env, dispatchDir });
  const ticked = tickWorkstreamById("tdd-guard", { env });
  assert.equal(ticked.created.length, 2);
  assert.equal(listClaims({ dispatchDir }).length, 2);
  assert.throws(() => removeWorkstream("tdd-guard", { dispatchDir, env }), (e) => e.code === "WORKSTREAM_ACTIVE_RUNS" && e.details.runIds.length === 2);
  assert.ok(readWorkstream("tdd-guard", { dispatchDir }), "guarded remove keeps the workstream");
  assert.equal(listClaims({ dispatchDir }).length, 2, "guarded remove keeps claims");
  assert.equal(removeWorkstream("tdd-guard", { dispatchDir, env, force: true }), true);
  assert.equal(readWorkstream("tdd-guard", { dispatchDir }), null);
  assert.equal(listClaims({ dispatchDir }).length, 0, "forced remove clears claims owned by the workstream");
});

test("workstream auto recovery honors policy attempts/backoff/statuses and trips the circuit breaker", () => {
  const repo = makeRepo();
  const { dispatchDir, sprintDir, env } = workspaceEnv();
  createWorkstream({
    id: "tdd-auto",
    mode: "tdd",
    repo,
    blueprint: "alpha",
    maxSlots: 1,
    recoveryPolicy: { enabled: true, maxAttempts: 1, backoffMs: 0, statuses: ["failed", "verify_failed"], maxConsecutiveFailures: 0 },
  }, { env, dispatchDir });
  const created = tickWorkstreamById("tdd-auto", { env }).created[0];
  const runId = created.runId ?? created.sprintId ?? created.id;
  const record = readSprintRecord(runId, { dir: sprintDir });
  Object.assign(record.packets[0], { status: "failed", failureRetryable: true, lastError: "boom", finishedAt: Date.now() - 10 });
  record.status = "failed";
  saveSprintRecord(record, { dir: sprintDir });

  // Dry run reports without mutating.
  const dry = autoRecoverWorkstreamRuns("tdd-auto", { env, dispatchDir, dryRun: true });
  assert.equal(dry.attempts, 1);
  assert.equal(readSprintRecord(runId, { dir: sprintDir }).packets[0].status, "failed");

  const auto = autoRecoverWorkstreamRuns("tdd-auto", { env, dispatchDir });
  assert.equal(auto.attempts, 1);
  assert.equal(auto.recovered[0].recovered[0].fromStatus, "failed");
  let after = readSprintRecord(runId, { dir: sprintDir });
  assert.equal(after.packets[0].status, "queued");
  assert.equal(after.packets[0].recoveryLog.at(-1).by, "workstream-auto");
  assert.equal(readWorkstream("tdd-auto", { dispatchDir }).autoRecoveryCount, 1);
  const summary = summarizeWorkstream(readWorkstream("tdd-auto", { dispatchDir }), { env });
  assert.equal(summary.metrics.autoRecoveredPackets, 1);
  assert.equal(summary.health.state, "running");

  // Simulate another failure: maxAttempts=1 has been exhausted.
  Object.assign(after.packets[0], { status: "failed", failureRetryable: true, finishedAt: Date.now() });
  after.status = "failed";
  saveSprintRecord(after, { dir: sprintDir });
  const exhausted = autoRecoverWorkstreamRuns("tdd-auto", { env, dispatchDir });
  assert.equal(exhausted.attempts, 0);
  assert.ok(exhausted.skipped.some((item) => item.reason === "max_attempts"));

  // Backoff gate and non-retryable failures are skipped on a second workstream.
  createWorkstream({
    id: "tdd-backoff",
    mode: "tdd",
    repo,
    blueprint: "beta",
    maxSlots: 1,
    recoveryPolicy: { enabled: true, maxAttempts: 3, backoffMs: 60000, statuses: ["failed"], maxConsecutiveFailures: 0 },
  }, { env, dispatchDir });
  const backoffRun = tickWorkstreamById("tdd-backoff", { env }).created[0];
  const backoffId = backoffRun.runId ?? backoffRun.sprintId ?? backoffRun.id;
  const br = readSprintRecord(backoffId, { dir: sprintDir });
  Object.assign(br.packets[0], { status: "failed", failureRetryable: true, finishedAt: Date.now() });
  br.status = "failed";
  saveSprintRecord(br, { dir: sprintDir });
  const backoff = autoRecoverWorkstreamRuns("tdd-backoff", { env, dispatchDir });
  assert.equal(backoff.attempts, 0);
  assert.ok(backoff.skipped.some((item) => item.reason === "backoff"));

  // Non-retryable failure skips even when statuses include it.
  const nr = readSprintRecord(backoffId, { dir: sprintDir });
  Object.assign(nr.packets[0], { status: "failed", failureRetryable: false, finishedAt: Date.now() - 120000 });
  saveSprintRecord(nr, { dir: sprintDir });
  const nonRetryable = autoRecoverWorkstreamRuns("tdd-backoff", { env, dispatchDir });
  assert.equal(nonRetryable.attempts, 0);
  assert.ok(nonRetryable.skipped.some((item) => item.reason === "not_retryable"));

  // A historical candidate failure whose lastError is now recognized as a
  // runtime failure (the ACP child process exited) is retryable again.
  const upgraded = readSprintRecord(backoffId, { dir: sprintDir });
  Object.assign(upgraded.packets[0], {
    status: "failed",
    failureRetryable: false,
    failureKind: "candidate",
    lastError: "facet: ACP agent exited (code 3, signal null)",
    finishedAt: Date.now() - 120000,
  });
  upgraded.status = "failed";
  saveSprintRecord(upgraded, { dir: sprintDir });
  const recoveredUpgraded = autoRecoverWorkstreamRuns("tdd-backoff", { env, dispatchDir });
  assert.equal(recoveredUpgraded.attempts, 1, JSON.stringify(recoveredUpgraded));
  assert.equal(readSprintRecord(backoffId, { dir: sprintDir }).packets[0].status, "queued");

  // Circuit breaker: two consecutive failed runs pause the workstream automatically.
  createWorkstream({
    id: "tdd-breaker",
    mode: "tdd",
    repo,
    blueprint: "alpha",
    maxSlots: 1,
    recoveryPolicy: { enabled: true, maxAttempts: 5, backoffMs: 0, statuses: ["failed"], maxConsecutiveFailures: 2 },
  }, { env, dispatchDir });
  for (const [idx, ts] of [[1, 1000], [2, 2000]]) {
    saveSprintRecord({
      schema: "facet-sprint/1",
      sprintId: `sprint-breaker-${idx}`,
      workstreamId: "tdd-breaker",
      status: "failed",
      createdAt: ts,
      updatedAt: ts,
      packets: [{ id: "pkt-001", title: "x", status: "failed", failureRetryable: true, finishedAt: ts, retryHistory: [], recoveryLog: [] }],
    }, { dir: sprintDir });
  }
  assert.equal(consecutiveFailedRuns("tdd-breaker", { env }), 2);
  const tripped = autoRecoverWorkstreamRuns("tdd-breaker", { env, dispatchDir });
  assert.equal(tripped.paused, true);
  assert.match(tripped.pausedReason, /circuit_breaker/);
  const pausedWs = readWorkstream("tdd-breaker", { dispatchDir });
  assert.equal(pausedWs.status, "paused");
  assert.match(pausedWs.pausedReason, /circuit_breaker/);
  assert.equal(pausedWs.pauseLog.at(-1).action, "circuit_breaker");
  assert.equal(tickWorkstreamById("tdd-breaker", { env }).reason, "paused");
});

test("workstream run cancel and detail timeline record cancel/recovery/error events", async () => {
  const repo = makeRepo();
  const { dispatchDir, sprintDir, env } = workspaceEnv();
  createWorkstream({ id: "tdd-cancel", mode: "tdd", repo, blueprint: "alpha", maxSlots: 2 }, { env, dispatchDir });
  const ticked = tickWorkstreamById("tdd-cancel", { env });
  const firstId = ticked.created[0].runId ?? ticked.created[0].sprintId ?? ticked.created[0].id;
  const secondId = ticked.created[1].runId ?? ticked.created[1].sprintId ?? ticked.created[1].id;

  // Running packets cannot be canceled.
  const running = readSprintRecord(firstId, { dir: sprintDir });
  running.packets[0].status = "running";
  running.status = "running";
  saveSprintRecord(running, { dir: sprintDir });
  assert.throws(() => cancelWorkstreamRun(firstId, { workstreamId: "tdd-cancel", env, sprintDir, dispatchDir }), (e) => e.code === "WORKSTREAM_RUN_ACTIVE");

  // Failed/blocked packets become terminal canceled with audit log.
  const failed = readSprintRecord(secondId, { dir: sprintDir });
  const prevWt = fs.mkdtempSync(path.join(os.tmpdir(), "ws-doc-prev-"));
  const curWt = fs.mkdtempSync(path.join(os.tmpdir(), "ws-doc-cur-"));
  for (const [wt, blocks, title] of [[prevWt, { summary: "旧摘要" }, "旧标题"], [curWt, { summary: "新摘要" }, "新标题"]]) {
    const dir = path.join(wt, "objects", "doc-a");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "instance.json"), JSON.stringify({ status: "review", title, version: 1, blocks, template: { id: "doc-change-summary", version: "1.0.0", digest: "sha256:x" } }));
    fs.writeFileSync(path.join(dir, "README.md"), "# " + title);
  }
  const docResult = { id: "summary", title: "变更摘要", format: "object", required: true, status: "present", path: "objects/doc-a", detail: "对象实例有效", template: { id: "doc-change-summary", version: "1.0.0", digest: "sha256:x" } };
  saveSprintRecord({
    schema: "facet-sprint/1",
    sprintId: "prev-doc-run",
    workstreamId: "tdd-cancel",
    status: "done",
    createdAt: (failed.createdAt || Date.now()) - 10000,
    updatedAt: (failed.createdAt || Date.now()) - 9000,
    packets: [{ id: "pkt-001", itemId: "story-1", title: "same item", status: "done", worktree: prevWt, documentResults: [docResult] }],
  }, { dir: sprintDir });
  Object.assign(failed.packets[0], {
    itemId: "story-1",
    title: "same item",
    status: "failed",
    lastError: "boom",
    finishedAt: Date.now() - 500,
    worktree: curWt,
    documentResults: [docResult],
    usage: { turns: 2, durationMs: 1500, inputTokens: 100, outputTokens: 40, totalTokens: 140, costUsd: 0.003, usageReported: true },
    gateResults: [{ id: "verify-command", type: "auto", status: "failed", blocking: true, detail: "exit 1" }],
  });
  failed.status = "failed";
  saveSprintRecord(failed, { dir: sprintDir });
  const canceled = cancelWorkstreamRun(secondId, { workstreamId: "tdd-cancel", by: "tester", note: "stop this", env, sprintDir, dispatchDir });
  assert.equal(canceled.reason, "canceled");
  assert.equal(canceled.canceled.length, 1);
  assert.equal(canceled.canceled[0].fromStatus, "failed");
  const afterCancel = readSprintRecord(secondId, { dir: sprintDir });
  assert.equal(afterCancel.status, "canceled");
  assert.equal(afterCancel.packets[0].status, "canceled");
  assert.equal(afterCancel.packets[0].canceledBy, "tester");
  assert.equal(afterCancel.cancelLog.at(-1).by, "tester");
  assert.equal(cancelWorkstreamRun(secondId, { workstreamId: "tdd-cancel", env, sprintDir, dispatchDir }).reason, "already_canceled");

  // Detail endpoint-shaped timeline contains creation, error, cancel and packet progress metadata.
  const detail = workstreamRunDetail(secondId, { env, sprintDir, dispatchDir });
  assert.equal(detail.ok, true);
  assert.equal(detail.workstreamId, "tdd-cancel");
  assert.ok(detail.timeline.some((ev) => ev.type === "run_created"));
  assert.ok(detail.timeline.some((ev) => ev.type === "packet_error" && /boom/.test(ev.error)));
  assert.ok(detail.timeline.some((ev) => ev.type === "packet_canceled"));
  assert.ok(detail.timeline.some((ev) => ev.type === "run_canceled"));
  assert.equal(detail.packets.length, 1);
  assert.equal(detail.packets[0].status, "canceled");
  assert.equal(detail.packets[0].usage.totalTokens, 140);
  assert.deepEqual(detail.packets[0].blockedGates, ["verify-command"]);
  assert.equal(detail.summary.usage.totalTokens, 140);
  assert.equal(detail.summary.usage.costUsd, 0.003);
  assert.deepEqual(detail.summary.blockedGates, ["verify-command"]);
  assert.equal(detail.packets[0].documentSummary.total, 1);
  assert.equal(detail.packets[0].documentSummary.present, 1);
  assert.equal(detail.packets[0].documents[0].instance.blocks.summary, "新摘要");
  assert.match(detail.packets[0].documents[0].instance.markdown, /# 新标题/);
  assert.equal(detail.packets[0].documents[0].diff.againstRunId, "prev-doc-run");
  assert.deepEqual(detail.packets[0].documents[0].diff.changed.map((c) => c.field), ["summary"]);
  assert.equal(typeof detail.logPath, "string");
  const wsSummary = summarizeWorkstream(readWorkstream("tdd-cancel", { dispatchDir }), { env });
  assert.equal(wsSummary.metrics.usage.totalTokens, 140);
  assert.equal(wsSummary.metrics.usage.costUsd, 0.003);
  assert.equal(wsSummary.metrics.blockedGates["verify-command"], 1);

  // A stale runner entry (process exited) makes its orphaned running packet cancelable.
  fs.writeFileSync(
    path.join(dispatchDir, "workstream-runners.json"),
    JSON.stringify({ runners: [{ runId: firstId, workstreamId: "tdd-cancel", pid: 99999999 }] }),
  );
  const orphanCancel = cancelWorkstreamRun(firstId, { workstreamId: "tdd-cancel", by: "tester", note: "runner exited", env, sprintDir, dispatchDir });
  assert.equal(orphanCancel.reason, "canceled");
  assert.equal(orphanCancel.canceled[0].fromStatus, "running");
  assert.equal(readSprintRecord(firstId, { dir: sprintDir }).status, "canceled");

  // CLI create/edit/clone/archive/list flags work end to end.
  const lines = [];
  const log = (line) => lines.push(line);
  const parseLast = () => JSON.parse(lines.filter((l) => l.trim().startsWith("{")).at(-1));
  assert.equal(await workstreamMain(["create", "--id", "cli-tdd", "--mode", "tdd", "--repo", repo, "--blueprint", "alpha", "--priority", "7", "--tags", "alpha,urgent", "--recover-attempts", "3", "--recover-backoff-ms", "0", "--breaker-failures", "4"], { env, log }), 0);
  let out = parseLast();
  assert.equal(out.workstream.priority, 7);
  assert.deepEqual(out.workstream.tags, ["alpha", "urgent"]);
  assert.equal(out.workstream.recoveryPolicy.maxAttempts, 3);
  assert.equal(await workstreamMain(["edit", "--id", "cli-tdd", "--priority", "9", "--no-auto-recover", "--note", "pause auto"], { env, log }), 0);
  out = parseLast();
  assert.equal(out.workstream.priority, 9);
  assert.equal(out.workstream.recoveryPolicy.enabled, false);
  assert.equal(await workstreamMain(["clone", "--id", "cli-tdd", "--new-id", "cli-tdd-2", "--paused"], { env, log }), 0);
  out = parseLast();
  assert.equal(out.workstream.id, "cli-tdd-2");
  assert.equal(out.workstream.status, "paused");
  assert.equal(await workstreamMain(["archive", "--id", "cli-tdd"], { env, log }), 0);
  assert.equal(parseLast().workstream.status, "archived");
  assert.equal(await workstreamMain(["list", "--repo", repo, "--status", "paused"], { env, log }), 0);
  out = parseLast();
  assert.ok(out.workstreams.some((ws) => ws.id === "cli-tdd-2"));
  assert.ok(!out.workstreams.some((ws) => ws.id === "cli-tdd"));
  assert.equal(await workstreamMain(["detail", "--id", "tdd-cancel", "--run", secondId, "--sprint-dir", sprintDir], { env, log }), 0);
  assert.equal(parseLast().runId, secondId);
});


test("claimCandidates is atomic across workstreams and release/reconcile unblock work items", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  const candidates = [{ id: "us-alpha-one", title: "one" }, { id: "us-alpha-two", title: "two" }];
  const first = claimCandidates({ dispatchDir, workstreamId: "ws-a", runId: "run-a", repoRoot: repo, candidates, limit: 2 });
  assert.deepEqual(first.selected.map((c) => c.id), ["us-alpha-one", "us-alpha-two"]);
  assert.equal(first.skipped.length, 0);
  const second = claimCandidates({ dispatchDir, workstreamId: "ws-b", runId: "run-b", repoRoot: repo, candidates, limit: 2 });
  assert.equal(second.selected.length, 0);
  assert.deepEqual(second.skipped, ["us-alpha-one", "us-alpha-two"]);
  assert.equal(listClaims({ dispatchDir }).length, 2);

  // Releasing one run frees exactly its own claims.
  assert.equal(releaseClaimsForRun("run-a", { dispatchDir }), 2);
  assert.equal(listClaims({ dispatchDir }).length, 0);
  const third = claimCandidates({ dispatchDir, workstreamId: "ws-b", runId: "run-b", repoRoot: repo, candidates, limit: 1 });
  assert.deepEqual(third.selected.map((c) => c.id), ["us-alpha-one"]);

  // Reconcile keeps an active run's claim and drops claims of a finished/missing run.
  fs.writeFileSync(path.join(env.FACET_SPRINT_DIR, "run-b.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "run-b",
    workstreamId: "ws-b",
    mode: "tdd",
    packets: [{ id: "p1", status: "running" }],
  }));
  assert.equal(reconcileClaims({ dispatchDir, env }), 0);
  assert.equal(listClaims({ dispatchDir }).length, 1);
  fs.writeFileSync(path.join(env.FACET_SPRINT_DIR, "run-b.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "run-b",
    workstreamId: "ws-b",
    mode: "tdd",
    packets: [{ id: "p1", status: "integrated" }],
  }));
  assert.equal(reconcileClaims({ dispatchDir, env }), 1);
  assert.equal(listClaims({ dispatchDir }).length, 0);
});

test("global slot pool enforces shared limit, reclaims dead leases, and land lock serializes", async () => {
  const { dispatchDir } = workspaceEnv();
  const a = await acquireGlobalSlot({ dispatchDir, limit: 2, pollMs: 20, timeoutMs: 200 });
  const b = await acquireGlobalSlot({ dispatchDir, limit: 2, pollMs: 20, timeoutMs: 200 });
  assert.ok(a && b);
  assert.notEqual(a.slot, b.slot);
  assert.equal(globalSlotStatus({ dispatchDir, limit: 2 }).active, 2);
  const blocked = await acquireGlobalSlot({ dispatchDir, limit: 2, pollMs: 20, timeoutMs: 80 });
  assert.equal(blocked, null);
  a.release();
  const c = await acquireGlobalSlot({ dispatchDir, limit: 2, pollMs: 20, timeoutMs: 200 });
  assert.ok(c);
  c.release();
  b.release();
  assert.equal(globalSlotStatus({ dispatchDir, limit: 2 }).active, 0);

  // Dead pid lease is reclaimed.
  const slotsDir = path.join(dispatchDir, "slots");
  fs.mkdirSync(slotsDir, { recursive: true });
  fs.writeFileSync(path.join(slotsDir, "slot-01.lease"), JSON.stringify({ pid: 999999, slot: 1 }));
  const d = await acquireGlobalSlot({ dispatchDir, limit: 1, pollMs: 20, timeoutMs: 200 });
  assert.ok(d);
  d.release();

  // Landing lock serializes overlapping critical sections.
  const events = [];
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const p1 = withLandLock({
    repoRoot: "/tmp/repo-lock",
    dispatchDir,
    pollMs: 20,
    timeoutMs: 2000,
    fn: async () => {
      events.push("enter-1");
      await gate;
      events.push("exit-1");
      return "one";
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  const p2 = withLandLock({
    repoRoot: "/tmp/repo-lock",
    dispatchDir,
    pollMs: 20,
    timeoutMs: 2000,
    fn: async () => {
      events.push("enter-2");
      return "two";
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(events, ["enter-1"]);
  assert.ok(landLockStatus({ dispatchDir }).length >= 1);
  releaseFirst();
  const results = await Promise.all([p1, p2]);
  assert.deepEqual(results, ["one", "two"]);
  assert.deepEqual(events, ["enter-1", "exit-1", "enter-2"]);
  assert.equal(landLockStatus({ dispatchDir }).filter((l) => !l.stale).length, 0);
});

test("TDD workstream tick creates single-item runs scoped to blueprint and claims work items across workstreams", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  createWorkstream({ id: "tdd-alpha", mode: "tdd", repo, blueprint: "alpha", maxSlots: 2 }, { env, dispatchDir });
  const first = tickWorkstreamById("tdd-alpha", { env });
  assert.equal(first.ok, true);
  assert.equal(first.created.length, 2, "per-item workstream fills up to maxSlots runs");
  assert.ok(first.created.every((c) => c.runKind === "item" && c.label === "TDD 循环" && c.total === 1 && c.capacity === 1));
  const records = fs.readdirSync(env.FACET_SPRINT_DIR).filter((n) => n.endsWith(".json")).map((n) => JSON.parse(fs.readFileSync(path.join(env.FACET_SPRINT_DIR, n), "utf8")));
  assert.equal(records.length, 2);
  assert.ok(records.every((r) => r.workstreamId === "tdd-alpha" && r.runKind === "item" && r.modeLabel === "TDD 循环" && r.packets.length === 1 && r.globalSlotPool === true));
  // No changes from openspec leaked into a blueprint-scoped workstream.
  assert.ok(records.every((r) => r.packets.every((p) => !String(p.id).includes("change"))));
  assert.equal(listClaims({ dispatchDir }).length, 2);

  const again = tickWorkstreamById("tdd-alpha", { env });
  assert.equal(again.planned, false);
  assert.equal(again.reason, "active_run_exists");

  // Another workstream on the same repo cannot claim the alpha stories already owned by tdd-alpha.
  createWorkstream({ id: "fast-alpha", mode: "fast-sprint", repo, blueprint: "alpha", maxItems: 18 }, { env, dispatchDir });
  const fastFirst = tickWorkstreamById("fast-alpha", { env });
  assert.equal(fastFirst.planned, false);
  assert.equal(fastFirst.reason, "no_gaps");
  assert.equal(listWorkstreams({ dispatchDir }).length, 2);

  // A workstream scoped to beta still gets its own work while tdd-alpha runs.
  createWorkstream({ id: "fast-beta", mode: "fast-sprint", repo, blueprint: "beta", maxItems: 18 }, { env, dispatchDir });
  const beta = tickWorkstreamById("fast-beta", { env });
  assert.equal(beta.planned, true);
  assert.equal(beta.created.length, 1);
  assert.equal(beta.created[0].runKind, "sprint");
  assert.equal(beta.created[0].label, "Sprint");
  assert.equal(beta.created[0].total, 1);

  const summary = summarizeWorkstream(readWorkstream("tdd-alpha", { dispatchDir }), { env });
  assert.equal(summary.activeRuns.length, 2);
  assert.equal(activeRunsForWorkstream("tdd-alpha", { env }).length, 2);

  // API view merges global slot + land lock state and lists workstreams.
  const payload = buildWorkstreamsPayload({ env, writeEnabled: true });
  assert.equal(payload.ok, true);
  assert.equal(payload.count, 3);
  assert.equal(payload.globalSlots.limit, 18);
  assert.equal(payload.capabilities.create, true);
  const snapshot = readSprintSnapshot({ env });
  assert.equal(snapshot.workstreams.length, 3);
  assert.ok(snapshot.globalSlots);
});

test("workstream run recovery requeues failed/blocked packets, is dry-run safe, fail-closed while running and audit logged", async () => {
  const repo = makeRepo();
  const { dispatchDir, sprintDir, env } = workspaceEnv();
  createWorkstream({ id: "tdd-recover", mode: "tdd", repo, blueprint: "alpha", maxSlots: 2 }, { env, dispatchDir });
  const ticked = tickWorkstreamById("tdd-recover", { env });
  assert.equal(ticked.created.length, 2);
  const runId = ticked.created[0].runId ?? ticked.created[0].sprintId ?? ticked.created[0].id;
  const record = readSprintRecord(runId, { dir: sprintDir });
  assert.ok(record, "ticked run should be readable");
  assert.equal(record.packets.length, 1);
  record.packets[0].status = "failed";
  record.packets[0].lastError = "harness exited 1";
  record.packets[0].failureKind = "harness_error";
  record.packets[0].failureRetryable = true;
  record.status = "failed";
  saveSprintRecord(record, { dir: sprintDir });

  const latest = findRecoverableWorkstreamRun("tdd-recover", { env });
  assert.equal(latest.runId, runId);
  assert.equal(latest.recoverableCount, 1);
  const summary = summarizeWorkstream(readWorkstream("tdd-recover", { dispatchDir }), { env });
  assert.equal(summary.recentRuns[0].recoverableCount, 1);
  assert.equal(summary.recentRuns[0].recoverablePackets[0].status, "failed");

  // A running packet blocks recovery (fail-closed).
  const activeRecord = readSprintRecord(runId, { dir: sprintDir });
  activeRecord.packets[0].status = "running";
  saveSprintRecord(activeRecord, { dir: sprintDir });
  assert.throws(() => recoverWorkstreamRun(runId, { env, sprintDir, dispatchDir }), (err) => err.code === "WORKSTREAM_RUN_ACTIVE");
  const restored = readSprintRecord(runId, { dir: sprintDir });
  restored.packets[0].status = "failed";
  saveSprintRecord(restored, { dir: sprintDir });

  // Dry run reports what would change without mutating the record.
  const dry = recoverWorkstreamRun(runId, { env, sprintDir, dispatchDir, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.recovered.length, 1);
  assert.equal(dry.recovered[0].fromStatus, "failed");
  assert.equal(readSprintRecord(runId, { dir: sprintDir }).packets[0].status, "failed");

  // Selecting a non-recoverable packet is rejected with details.
  assert.throws(
    () => recoverWorkstreamRun(runId, { env, sprintDir, dispatchDir, packetIds: ["pkt-does-not-exist"] }),
    (err) => err.code === "WORKSTREAM_PACKET_NOT_RECOVERABLE" && err.details.packets[0].reason === "not_found",
  );

  const result = recoverWorkstreamRun(runId, { env, sprintDir, dispatchDir, by: "tester", note: "retry after fix" });
  assert.equal(result.ok, true);
  assert.equal(result.willRun, true);
  assert.equal(result.recovered.length, 1);
  assert.equal(result.recovered[0].fromStatus, "failed");
  assert.equal(result.recovered[0].toStatus, "queued");
  const after = readSprintRecord(runId, { dir: sprintDir });
  assert.equal(after.packets[0].status, "queued");
  assert.equal(after.packets[0].lastError, null);
  assert.equal(after.packets[0].failureKind, null);
  assert.equal(after.packets[0].failureRetryable, null);
  assert.equal(after.packets[0].recoveryCount, 1);
  assert.equal(after.packets[0].recoveryLog.length, 1);
  assert.equal(after.packets[0].recoveryLog[0].by, "tester");
  assert.equal(after.packets[0].recoveryLog[0].note, "retry after fix");
  assert.equal(after.packets[0].recoveryLog[0].previousError, "harness exited 1");
  assert.equal(after.status, "planned");
  assert.equal(after.recoveryLog.length, 1);
  assert.equal(after.recoveryLog[0].action, "workstream_recover");
  assert.equal(after.stats.byStatus.queued, 1);
  assert.equal(activeRunsForWorkstream("tdd-recover", { env }).some((r) => r.sprintId === runId), true, "requeued run becomes active again");

  // CLI `retry` picks the latest recoverable run automatically and appends audit history.
  const blocked = readSprintRecord(runId, { dir: sprintDir });
  blocked.packets[0].status = "blocked";
  blocked.packets[0].lastError = "missing env";
  blocked.status = "needs_attention";
  saveSprintRecord(blocked, { dir: sprintDir });
  const lines = [];
  const code = await workstreamMain(["retry", "--id", "tdd-recover", "--sprint-dir", sprintDir, "--by", "cli", "--note", "second pass"], { env, log: (line) => lines.push(line) });
  assert.equal(code, 0);
  const out = JSON.parse(lines[lines.length - 1]);
  assert.equal(out.runId, runId);
  assert.equal(out.recovered[0].fromStatus, "blocked");
  const finalRecord = readSprintRecord(runId, { dir: sprintDir });
  assert.equal(finalRecord.packets[0].recoveryCount, 2);
  assert.equal(finalRecord.packets[0].recoveryLog[1].fromStatus, "blocked");

  // No recoverable packets left: explicit run returns a no-op reason; auto lookup throws.
  const noop = recoverWorkstreamRun(runId, { env, sprintDir, dispatchDir });
  assert.equal(noop.recovered.length, 0);
  assert.equal(noop.reason, "no_recoverable_packets");
  assert.equal(findRecoverableWorkstreamRun("tdd-recover", { env }), null);
});

test("workstream recovery mirrors runner requeue rules for serial stage-incomplete and integration failures", () => {
  const repo = makeRepo();
  const { dispatchDir, sprintDir, env } = workspaceEnv();
  createWorkstream({ id: "tdd-requeue-kind", mode: "tdd", repo, blueprint: "alpha", maxSlots: 1 }, { env, dispatchDir });
  const created = tickWorkstreamById("tdd-requeue-kind", { env }).created[0];
  const runId = created.runId ?? created.sprintId ?? created.id;

  // Serial stage-incomplete verify_failed keeps its worktree/session so the stage loop resumes in place.
  const staged = readSprintRecord(runId, { dir: sprintDir });
  Object.assign(staged.packets[0], {
    status: "verify_failed",
    stageIndex: 1,
    branch: `sprint/${runId}/pkt-001`,
    worktree: path.join(sprintDir, runId, "workbenches", "pkt-001"),
    commitSha: "staged-sha",
    sessionId: "staged-session",
    lastError: "stage gate failed",
  });
  staged.status = "verify_failed";
  saveSprintRecord(staged, { dir: sprintDir });
  const stagedResult = recoverWorkstreamRun(runId, { env, sprintDir, dispatchDir });
  assert.equal(stagedResult.recovered[0].retryKind, "staged-incomplete");
  assert.equal(stagedResult.recovered[0].newBranch, undefined);
  const afterStaged = readSprintRecord(runId, { dir: sprintDir });
  assert.equal(afterStaged.packets[0].status, "queued");
  assert.equal(afterStaged.packets[0].branch, `sprint/${runId}/pkt-001`);
  assert.equal(afterStaged.packets[0].worktree, path.join(sprintDir, runId, "workbenches", "pkt-001"));
  assert.equal(afterStaged.packets[0].commitSha, "staged-sha");
  assert.equal(afterStaged.packets[0].sessionId, "staged-session");
  assert.equal(afterStaged.packets[0].manualRetries, 1);
  assert.equal(afterStaged.packets[0].retryHistory[0].status, "verify_failed");
  assert.equal(afterStaged.packets[0].recoveryLog[0].retryKind, "staged-incomplete");

  // Integration-attention verify_failed (all serial stages done) gets a fresh branch/worktree `-rN`.
  const fresh = readSprintRecord(runId, { dir: sprintDir });
  Object.assign(fresh.packets[0], {
    status: "verify_failed",
    stageIndex: 5,
    baseBranch: `sprint/${runId}/pkt-001`,
    branch: `sprint/${runId}/pkt-001-r1`,
    worktree: path.join(sprintDir, runId, "workbenches", "pkt-001-r1"),
    commitSha: "integrated-sha",
    changedFiles: ["src/a.js"],
    sessionId: "session-2",
    resultMarker: "DONE",
    summary: "old summary",
    integratedAt: 123,
    landedAt: 456,
    conflictRetries: 2,
    lastError: "verify command failed",
  });
  saveSprintRecord(fresh, { dir: sprintDir });
  const freshResult = recoverWorkstreamRun(runId, { env, sprintDir, dispatchDir });
  assert.equal(freshResult.recovered[0].retryKind, "fresh-branch");
  assert.equal(freshResult.recovered[0].newBranch, `sprint/${runId}/pkt-001-r2`);
  assert.equal(freshResult.recovered[0].newWorktree, path.join(sprintDir, runId, "workbenches", "pkt-001-r2"));
  const afterFresh = readSprintRecord(runId, { dir: sprintDir });
  const p = afterFresh.packets[0];
  assert.equal(p.status, "queued");
  assert.equal(p.branch, `sprint/${runId}/pkt-001-r2`);
  assert.equal(p.baseBranch, `sprint/${runId}/pkt-001`);
  assert.equal(p.worktree, path.join(sprintDir, runId, "workbenches", "pkt-001-r2"));
  assert.equal(p.manualRetries, 2);
  assert.equal(p.commitSha, null);
  assert.equal(p.changedFiles, null);
  assert.equal(p.sessionId, null);
  assert.equal(p.resultMarker, null);
  assert.equal(p.summary, null);
  assert.equal(p.integratedAt, null);
  assert.equal(p.landedAt, null);
  assert.equal(p.landedSha, null);
  assert.equal(p.conflictRetries, 0);
  assert.equal(p.retryHistory.at(-1).branch, `sprint/${runId}/pkt-001-r1`);
  assert.equal(p.retryHistory.at(-1).commitSha, "integrated-sha");
  assert.equal(p.retryHistory.at(-1).error, "verify command failed");
  assert.equal(p.recoveryLog.at(-1).retryKind, "fresh-branch");
  assert.equal(p.recoveryLog.at(-1).newBranch, `sprint/${runId}/pkt-001-r2`);
  assert.equal(p.recoveryLog.at(-1).abandonedWorktree, path.join(sprintDir, runId, "workbenches", "pkt-001-r1"));

  // merge_conflict at integration also gets a fresh branch even without serial stages.
  const conflict = readSprintRecord(runId, { dir: sprintDir });
  conflict.packets[0].status = "merge_conflict";
  conflict.packets[0].stageIndex = 5;
  conflict.packets[0].lastError = "merge conflict";
  saveSprintRecord(conflict, { dir: sprintDir });
  const conflictResult = recoverWorkstreamRun(runId, { env, sprintDir, dispatchDir });
  assert.equal(conflictResult.recovered[0].retryKind, "fresh-branch");
  assert.equal(conflictResult.recovered[0].newBranch, `sprint/${runId}/pkt-001-r3`);
});

test("workstream HTTP API lists, creates, pauses, resumes and removes only same-origin", async () => {
  const repo = makeRepo();
  const { dispatchDir, sprintDir } = workspaceEnv();
  const prevDispatch = process.env.TIDE_DISPATCH_DIR;
  const prevSprint = process.env.FACET_SPRINT_DIR;
  process.env.TIDE_DISPATCH_DIR = dispatchDir;
  process.env.FACET_SPRINT_DIR = sprintDir;
  const app = express();
  app.use(express.json());
  let currentUser = { email: "tester@example.com", groups: ["team-alpha"] };
  registerSprintRoutes(app, { resolveUser: () => currentUser, writeEnabled: true });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const empty = await (await fetch(`${base}/api/tide/workstreams`)).json();
    assert.equal(empty.ok, true);
    assert.equal(empty.count, 0);
    assert.equal(empty.globalSlots.limit, 18);
    assert.equal(empty.capabilities.write, true);
    assert.equal(empty.capabilities.edit, true);
    assert.equal(empty.capabilities.cancel, true);
    assert.equal(empty.capabilities.detail, true);

    const cross = await fetch(`${base}/api/tide/workstreams/create`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ id: "tdd-api", mode: "tdd", repo }),
    });
    assert.equal(cross.status, 403);

    const createdRes = await fetch(`${base}/api/tide/workstreams/create`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", mode: "tdd", repo, blueprint: "alpha", maxSlots: 2, priority: 3, tags: ["api"], verifyCommand: "npm test", recoveryPolicy: { enabled: true, maxAttempts: 2, backoffMs: 0 } }),
    });
    const created = await createdRes.json();
    assert.equal(createdRes.status, 200, JSON.stringify(created));
    assert.equal(created.workstream.id, "tdd-api");
    assert.equal(created.workstream.strategy, "per-item");
    assert.equal(created.workstream.label, "TDD 循环");
    assert.equal(created.workstream.priority, 3);
    assert.deepEqual(created.workstream.tags, ["api"]);
    assert.equal(created.workstream.verifyCommand, "npm test");
    assert.equal(created.workstream.recoveryPolicy.backoffMs, 0);
    assert.equal(created.workstream.owner, "tester@example.com");
    assert.equal(created.workstream.team, "team-alpha");
    assert.ok(created.workstream.health && created.workstream.metrics);

    currentUser = { email: "other@example.com", groups: ["team-beta"] };
    const forbiddenRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "pause" }),
    });
    assert.equal(forbiddenRes.status, 403);
    assert.equal((await forbiddenRes.json()).code, "WORKSTREAM_FORBIDDEN");
    currentUser = { email: "tester@example.com", groups: ["team-alpha"] };

    const list = await (await fetch(`${base}/api/tide/workstreams`)).json();
    assert.equal(list.count, 1);
    assert.equal(list.workstreams[0].mode, "tdd");

    const ticked = tickWorkstreamById("tdd-api", { env: process.env });
    assert.equal(ticked.created.length, 2);
    const withRuns = await (await fetch(`${base}/api/tide/workstreams`)).json();
    assert.equal(withRuns.workstreams[0].activeRuns.length, 2);
    for (const activeRun of withRuns.workstreams[0].activeRuns) {
      assert.equal(activeRun.totalStages, 5);
      assert.equal(activeRun.stageProgress.length, 1);
      assert.equal(activeRun.stageProgress[0].currentStage, "red");
      assert.equal(activeRun.stageProgress[0].stageIndex, 0);
    }
    const failedRunId = withRuns.workstreams[0].activeRuns[0].runId;
    const failedRecord = readSprintRecord(failedRunId, { dir: sprintDir });
    failedRecord.packets[0].status = "verify_failed";
    failedRecord.packets[0].lastError = "acceptance gate failed";
    failedRecord.status = "verify_failed";
    saveSprintRecord(failedRecord, { dir: sprintDir });
    const recoveredRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "recover", note: "retry from board" }),
    });
    const recovered = await recoveredRes.json();
    assert.equal(recoveredRes.status, 200, JSON.stringify(recovered));
    assert.equal(recovered.runId, failedRunId);
    assert.equal(recovered.recovered.length, 1);
    assert.equal(recovered.recovered[0].fromStatus, "verify_failed");
    assert.equal(recovered.willRun, true);
    const recoveredRecord = readSprintRecord(failedRunId, { dir: sprintDir });
    assert.equal(recoveredRecord.packets[0].status, "queued");
    assert.equal(recoveredRecord.packets[0].recoveryLog[0].by, "tester@example.com");
    assert.equal(recoveredRecord.packets[0].recoveryLog[0].note, "retry from board");

    const detailRes = await fetch(`${base}/api/tide/workstreams/run?id=${encodeURIComponent(failedRunId)}`);
    const detail = await detailRes.json();
    assert.equal(detailRes.status, 200, JSON.stringify(detail));
    assert.equal(detail.workstreamId, "tdd-api");
    assert.ok(detail.timeline.some((ev) => ev.type === "packet_recovered" && ev.by === "tester@example.com"));
    assert.equal(detail.packets.length, 1);

    const editRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "edit", priority: 9, tags: ["api", "board"], verifyCommand: "npm run test:ci", recoveryPolicy: { enabled: true, maxAttempts: 3, backoffMs: 0, maxConsecutiveFailures: 7 }, note: "from board" }),
    });
    const edited = await editRes.json();
    assert.equal(editRes.status, 200, JSON.stringify(edited));
    assert.equal(edited.workstream.priority, 9);
    assert.deepEqual(edited.workstream.tags, ["api", "board"]);
    assert.equal(edited.workstream.verifyCommand, "npm run test:ci");
    assert.equal(edited.workstream.recoveryPolicy.maxAttempts, 3);
    assert.equal(edited.workstream.recoveryPolicy.maxConsecutiveFailures, 7);
    assert.equal(edited.workstream.editLog.at(-1).by, "tester@example.com");

    const immutableRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "edit", mode: "bdd" }),
    });
    assert.equal(immutableRes.status, 400);
    assert.equal((await immutableRes.json()).code, "WORKSTREAM_FIELD_IMMUTABLE");

    const badVerifyRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "edit", verifyCommand: "npm test\nrm -rf /" }),
    });
    assert.equal(badVerifyRes.status, 400);
    assert.equal((await badVerifyRes.json()).code, "WORKSTREAM_VERIFY_COMMAND_INVALID");

    const cloneRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "clone", newId: "tdd-api-copy", name: "API copy", paused: true }),
    });
    const cloned = await cloneRes.json();
    assert.equal(cloneRes.status, 200, JSON.stringify(cloned));
    assert.equal(cloned.workstream.id, "tdd-api-copy");
    assert.equal(cloned.workstream.clonedFrom, "tdd-api");
    assert.equal(cloned.workstream.verifyCommand, "npm run test:ci");
    assert.equal(cloned.workstream.status, "paused");
    const cloneRemove = await (await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api-copy", action: "remove" }),
    })).json();
    assert.equal(cloneRemove.removed, true);

    const noRecoverableRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "recover" }),
    });
    assert.equal(noRecoverableRes.status, 404);
    assert.equal((await noRecoverableRes.json()).code, "WORKSTREAM_RUN_NO_RECOVERABLE");

    const pausedRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "pause" }),
    });
    const paused = await pausedRes.json();
    assert.equal(pausedRes.status, 200, JSON.stringify(paused));
    assert.equal(paused.workstream.status, "paused");

    const resumed = await (await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "resume" }),
    })).json();
    assert.equal(resumed.workstream.status, "active");

    const cancelRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "cancel", run: failedRunId, note: "stop from board" }),
    });
    const canceled = await cancelRes.json();
    assert.equal(cancelRes.status, 200, JSON.stringify(canceled));
    assert.equal(canceled.reason, "canceled");
    assert.equal(canceled.canceled[0].fromStatus, "queued");
    assert.equal(readSprintRecord(failedRunId, { dir: sprintDir }).status, "canceled");

    const guardedRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "remove" }),
    });
    const guarded = await guardedRes.json();
    assert.equal(guardedRes.status, 409, JSON.stringify(guarded));
    assert.equal(guarded.code, "WORKSTREAM_ACTIVE_RUNS");

    const removed = await (await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "remove", force: true }),
    })).json();
    assert.equal(removed.removed, true);
    assert.equal((await (await fetch(`${base}/api/tide/workstreams`)).json()).count, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevDispatch === undefined) delete process.env.TIDE_DISPATCH_DIR; else process.env.TIDE_DISPATCH_DIR = prevDispatch;
    if (prevSprint === undefined) delete process.env.FACET_SPRINT_DIR; else process.env.FACET_SPRINT_DIR = prevSprint;
  }
});

test("TDD workstream run executes red-green-refactor-verify-land as a serial stage loop without Sprint", async () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  for (const mode of ["tdd", "bdd", "ddd", "discovery", "spec-driven"]) {
    const snap = loadDevModeSnapshot(mode, { repoRoot: repo, env });
    assert.equal(snap.method.stageExecution, "serial", `${mode} should execute stage loop serially`);
  }
  const dddSnap = loadDevModeSnapshot("ddd", { repoRoot: repo, env });
  assert.equal(dddSnap.method.gates.find((g) => g.id === "model-docs").check, "documents-stage");
  const discoverySnap = loadDevModeSnapshot("discovery", { repoRoot: repo, env });
  assert.equal(discoverySnap.method.gates.find((g) => g.id === "discovery-docs").check, "documents-stage");
  assert.ok(discoverySnap.method.gates.find((g) => g.id === "decision-docs" && g.stage === "decide"));

  createWorkstream({ id: "tdd-loop", mode: "tdd", repo, blueprint: "alpha", maxSlots: 1 }, { env, dispatchDir });
  const first = tickWorkstreamById("tdd-loop", { env });
  assert.equal(first.created.length, 1);
  const runId = first.created[0].runId;
  const queuedView = summarizeWorkstream(readWorkstream("tdd-loop", { dispatchDir }), { env });
  assert.equal(queuedView.activeRuns.length, 1);
  assert.equal(queuedView.activeRuns[0].totalStages, 5);
  assert.equal(queuedView.activeRuns[0].stageProgress.length, 1);
  assert.equal(queuedView.activeRuns[0].stageProgress[0].currentStage, "red");
  assert.equal(queuedView.activeRuns[0].stageProgress[0].stageIndex, 0);

  const stagesSeen = [];
  const r = await runSprintCli([
    "run", "--id", runId, "--workstream-id", "tdd-loop", "--dir", env.FACET_SPRINT_DIR,
    "--capacity", "1", "--timeout-ms", "5000", "--no-auto-integrate", "--no-auto-land",
  ], {
    env,
    sleep: async () => {},
    runChatTurn: async ({ sprint, packet, prompt }) => {
      const stages = sprint.modeSnapshot?.method?.stages ?? [];
      const stage = stages[packet.stageIndex];
      assert.ok(stage, `stage at index ${packet.stageIndex} exists`);
      stagesSeen.push(stage.id);
      assert.match(prompt, new RegExp(`只执行阶段 ${stage.id}`));
      const allMaterials = sprint.modeSnapshot?.materials ?? [];
      for (const material of allMaterials) {
        const applies = !material.stages || material.stages.includes(stage.id);
        const modeId = sprint.modeSnapshot?.id ?? "mode";
        if (applies) assert.ok(prompt.includes(material.title), `${modeId}/${stage.id} injects ${material.id}`);
        else assert.ok(!prompt.includes(material.title), `${modeId}/${stage.id} excludes ${material.id}`);
      }
      if (stage.id !== "red") {
        assert.match(prompt, /已完成阶段交接/);
      }
      if (stage.id === "red") {
        fillPacketDocuments(packet, "red");
      }
      if (stage.id === "land") {
        fillPacketDocuments(packet, "land");
      }
      fs.writeFileSync(path.join(packet.worktree, `stage-${stage.id}.md`), `stage ${stage.id}\n`);
      return { ok: true, result: { ok: true, text: `SPRINT_RESULT: DONE\n${stage.id} done`, sessionId: "sid-tdd-loop" } };
    },
  });
  assert.equal(r.code, 0, JSON.stringify(r));
  assert.equal(r.out.ran, 1, JSON.stringify(r.out));
  assert.equal(r.out.stats.byStatus.awaiting_integration, 1, JSON.stringify(r.out));
  assert.deepEqual(stagesSeen, ["red", "green", "refactor", "verify", "land"]);

  const record = JSON.parse(fs.readFileSync(path.join(env.FACET_SPRINT_DIR, `${runId}.json`), "utf8"));
  assert.equal(record.workstreamId, "tdd-loop");
  assert.equal(record.runKind, "item");
  assert.equal(record.modeLabel, "TDD 循环");
  const packet = record.packets[0];
  assert.equal(packet.status, "awaiting_integration");
  assert.equal(packet.stageIndex, 5);
  assert.equal(packet.stageResults.length, 5);
  assert.deepEqual(packet.stageResults.map((s) => s.stage), ["red", "green", "refactor", "verify", "land"]);
  assert.ok(packet.stageResults.every((s) => s.status === "passed" && s.marker === "DONE" && s.commitSha));
  assert.equal(new Set(packet.stageResults.map((s) => s.commitSha)).size, 5, "each TDD stage has its own commit");
  assert.equal(packet.gateResults.find((g) => g.id === "red-docs").status, "passed");
  assert.equal(packet.gateResults.find((g) => g.id === "acceptance").status, "passed");
  assert.equal(packet.gateResults.find((g) => g.id === "delivery-docs").status, "passed");
  for (const stage of ["red", "green", "refactor", "verify", "land"]) {
    assert.equal(fs.existsSync(path.join(packet.worktree, `stage-${stage}.md`)), true);
  }
  assert.equal(record.globalSlotPool, true);
  assert.equal(globalSlotStatus({ dispatchDir }).active, 0, "global slot lease released after run");

  const activeView = summarizeWorkstream(readWorkstream("tdd-loop", { dispatchDir }), { env });
  assert.equal(activeView.activeRuns.length, 1);
  assert.equal(activeView.activeRuns[0].stageProgress[0].currentStage, "done");
  assert.equal(activeView.recentRuns.length, 0);
  assert.equal(activeView.finishedRunCount, 0);

  record.status = "integrated";
  record.packets[0].status = "integrated";
  fs.writeFileSync(path.join(env.FACET_SPRINT_DIR, `${runId}.json`), JSON.stringify(record, null, 2));
  const finishedView = summarizeWorkstream(readWorkstream("tdd-loop", { dispatchDir }), { env });
  assert.equal(finishedView.activeRunCount, 0);
  assert.equal(finishedView.finishedRunCount, 1);
  assert.equal(finishedView.recentRuns.length, 1);
  assert.equal(finishedView.recentRuns[0].runId, runId);
  assert.equal(finishedView.recentRuns[0].status, "integrated");
  assert.equal(finishedView.recentRuns[0].stageProgress[0].currentStage, "done");
  assert.equal(finishedView.runStatusCounts.integrated, 1);

  const showLines = [];
  const showCode = await workstreamMain(["show", "--id", "tdd-loop"], { env, log: (line) => showLines.push(line) });
  assert.equal(showCode, 0);
  const shown = JSON.parse(showLines[0]);
  assert.equal(shown.workstream.recentRuns.length, 1);
  assert.equal(shown.runs[0].totalStages, 5);
  assert.equal(shown.runs[0].stageProgress[0].currentStage, "done");
  const statusLines = [];
  const statusCode = await workstreamMain(["status"], { env, log: (line) => statusLines.push(line) });
  assert.equal(statusCode, 0);
  const statusOut = JSON.parse(statusLines[0]);
  assert.equal(statusOut.runs[0].workstreamId, "tdd-loop");
  assert.equal(statusOut.runs[0].stageProgress[0].currentStage, "done");
  assert.equal(statusOut.workstreams[0].recentRuns.length, 1);
});

test("BDD, DDD, Discovery and Spec-Driven workstream runs advance their own serial stage loops and stage-scoped docs gates", async () => {
  for (const mode of ["bdd", "ddd", "discovery", "spec-driven"]) {
    const repo = makeRepo();
    const { dispatchDir, env } = workspaceEnv();
    const wsId = `${mode}-loop`;
    createWorkstream({ id: wsId, mode, repo, blueprint: "alpha", maxSlots: 1 }, { env, dispatchDir });
    const snap = loadDevModeSnapshot(mode, { repoRoot: repo, env });
    const expectedStages = snap.method.stages.map((s) => s.id);
    const first = tickWorkstreamById(wsId, { env });
    assert.equal(first.created.length, 1, mode);
    const runId = first.created[0].runId;
    assert.equal(first.created[0].runKind, mode === "bdd" ? "item" : mode === "ddd" ? "stream" : mode === "discovery" ? "round" : "sprint", mode);
    const seen = [];
    const judged = [];
    const r = await runSprintCli([
      "run", "--id", runId, "--workstream-id", wsId, "--dir", env.FACET_SPRINT_DIR,
      "--capacity", "1", "--timeout-ms", "5000", "--no-auto-integrate", "--no-auto-land",
    ], {
      env,
      sleep: async () => {},
      executeJudgeHarness: async ({ harness, prompt }) => {
        judged.push({ harness, prompt });
        return { status: 0, stdout: JSON.stringify({ ok: true, text: "```json\n{\"decision\":\"approve\",\"summary\":\"评审通过\",\"score\":95,\"findings\":[]}\n```" }), stderr: "" };
      },
      runChatTurn: async ({ sprint, packet, prompt }) => {
        const stage = sprint.modeSnapshot.method.stages[packet.stageIndex];
        seen.push(stage.id);
        assert.match(prompt, new RegExp(`只执行阶段 ${stage.id}`));
        fillPacketDocuments(packet, stage.id);
        fs.writeFileSync(path.join(packet.worktree, `stage-${stage.id}.md`), `stage ${stage.id}\n`);
        return { ok: true, result: { ok: true, text: `SPRINT_RESULT: DONE\n${stage.id} done`, sessionId: `sid-${mode}` } };
      },
    });
    assert.equal(r.code, 0, `${mode}: ${JSON.stringify(r)}`);
    const record = JSON.parse(fs.readFileSync(path.join(env.FACET_SPRINT_DIR, `${runId}.json`), "utf8"));
    const packets = record.packets ?? [];
    assert.ok(packets.length >= 1, mode);
    assert.equal(r.out.stats.byStatus.awaiting_integration, packets.length, `${mode}: ${JSON.stringify(r.out)}`);
    assert.deepEqual(seen, packets.flatMap(() => expectedStages), mode);
    for (const packet of packets) {
      assert.equal(packet.stageIndex, expectedStages.length, mode);
      assert.equal(packet.stageResults.length, expectedStages.length, mode);
      assert.ok(packet.stageResults.every((s) => s.status === "passed" && s.commitSha), mode);
      assert.equal(packet.documentResults.filter((d) => d.required).every((d) => d.status === "present"), true, mode);
      if (mode === "bdd") {
        assert.equal(packet.gateResults.find((g) => g.id === "specify-docs").status, "passed");
        assert.equal(packet.gateResults.find((g) => g.id === "scenario-review").status, "passed");
        assert.equal(packet.gateResults.find((g) => g.id === "verify-command").status, "skipped");
      }
      if (mode === "ddd") {
        assert.equal(packet.gateResults.find((g) => g.id === "model-docs").status, "passed");
        assert.equal(packet.gateResults.find((g) => g.id === "domain-review").status, "passed");
        assert.equal(packet.gateResults.find((g) => g.id === "delivery-docs").status, "passed");
      }
      if (mode === "discovery") {
        assert.equal(packet.gateResults.find((g) => g.id === "evidence-review").status, "passed");
        assert.equal(packet.gateResults.find((g) => g.id === "discovery-docs").status, "passed");
        assert.equal(packet.gateResults.find((g) => g.id === "decision-docs").status, "passed");
      }
      if (mode === "spec-driven") {
        assert.equal(packet.gateResults.find((g) => g.id === "spec-docs").status, "passed");
        assert.equal(packet.gateResults.find((g) => g.id === "spec-review").status, "passed");
        assert.equal(packet.gateResults.find((g) => g.id === "delivery-docs").status, "passed");
      }
      assert.ok(packet.gateJudgeRuns?.some((run) => run.auto === true && run.approved === true), mode);
    }
    assert.ok(judged.length >= 1, mode);
    assert.ok(judged.every((item) => item.harness === "doubao" && /评审|检查/.test(item.prompt)), mode);
    assert.equal(globalSlotStatus({ dispatchDir }).active, 0, mode);
  }
});

test("builtin modes declare executable judge gates, verification commands and required stage documentation", () => {
  const expected = {
    bdd: { judge: ["scenario-review"], verify: ["verify-command"], requiredDocs: ["feature-spec", "change-summary"] },
    ddd: { judge: ["domain-review"], verify: ["verify-command"], requiredDocs: ["domain-model", "change-summary"] },
    discovery: { judge: ["evidence-review"], verify: [], requiredDocs: ["discovery-brief", "decision-summary"] },
    "spec-driven": { judge: ["spec-review"], verify: ["verify-command"], requiredDocs: ["spec", "change-summary"] },
    tdd: { judge: [], verify: ["verify-command"], requiredDocs: ["test-plan", "change-summary"] },
    "fast-sprint": { judge: [], verify: ["verify-command"], requiredDocs: ["change-summary"] },
    hybrid: { judge: ["method-review"], verify: ["verify-command"], requiredDocs: ["discovery-brief", "domain-model", "behavior-spec", "test-plan", "change-summary"] },
    "solution-design": { judge: ["solution-review"], verify: ["verify-command"], requiredDocs: ["capability-solution"] },
  };
  for (const [mode, cfg] of Object.entries(expected)) {
    const snap = loadDevModeSnapshot(mode, { repoRoot: REPO_ROOT, env: process.env });
    for (const gateId of cfg.judge) {
      const gate = snap.method.gates.find((g) => g.id === gateId);
      assert.ok(gate, `${mode} has judge gate ${gateId}`);
      assert.equal(gate.type, "judge");
      assert.equal(gate.required, true, `${mode}/${gateId} required`);
      assert.equal(gate.judge?.harness, "doubao", `${mode}/${gateId} harness`);
      assert.equal(gate.judge?.auto, true, `${mode}/${gateId} auto`);
      assert.ok(String(gate.judge?.rubric ?? "").length >= 20, `${mode}/${gateId} rubric`);
    }
    for (const gateId of cfg.verify) {
      assert.ok(snap.method.gates.some((g) => g.id === gateId && g.check === "verify-command" && g.required === true), `${mode} verify-command gate`);
    }
    for (const docId of cfg.requiredDocs) {
      assert.equal(snap.documents.find((d) => d.id === docId)?.required, true, `${mode} doc ${docId} required`);
    }
    assert.ok(snap.materials.length >= 1, `${mode} ships auxiliary materials`);
    const stageIds = snap.method.stages.map((stage) => stage.id).sort();
    const covered = new Set();
    for (const material of snap.materials) {
      assert.ok(material.content.length >= 80, `${mode}/${material.id} has substantive content`);
      if (material.stages) {
        assert.ok(material.stages.length >= 1, `${mode}/${material.id} has stages`);
        for (const stageId of material.stages) {
          assert.ok(stageIds.includes(stageId), `${mode}/${material.id} stage ${stageId} valid`);
          covered.add(stageId);
        }
      } else {
        for (const stageId of stageIds) covered.add(stageId);
      }
    }
    assert.deepEqual([...covered].sort(), stageIds, `${mode} materials cover every stage`);
  }
  const tdd = loadDevModeSnapshot("tdd", { repoRoot: REPO_ROOT, env: process.env });
  assert.ok(tdd.method.gates.some((g) => g.id === "red-docs" && g.stage === "red" && g.check === "documents-stage"));
});

test("workstream verifyCommand is normalized, editable, clonable and rejects multiline commands", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  const ws = createWorkstream({
    id: "verify-cmd",
    mode: "tdd",
    repo,
    blueprint: "alpha",
    maxSlots: 1,
    verifyCommand: "  npm test  ",
  }, { env, dispatchDir });
  assert.equal(ws.verifyCommand, "npm test");
  assert.equal(summarizeWorkstream(ws, { env }).verifyCommand, "npm test");

  const updated = editWorkstream("verify-cmd", { verifyCommand: "npm run test:ci", note: "switch verify command" }, { env, dispatchDir });
  assert.equal(updated.verifyCommand, "npm run test:ci");
  assert.ok(updated.editLog.at(-1).changes.includes("verifyCommand"));
  assert.equal(readWorkstream("verify-cmd", { dispatchDir }).verifyCommand, "npm run test:ci");

  const cleared = editWorkstream("verify-cmd", { verifyCommand: "" }, { env, dispatchDir });
  assert.equal(cleared.verifyCommand, null);

  assert.throws(
    () => editWorkstream("verify-cmd", { verifyCommand: "npm test\nrm -rf /" }, { env, dispatchDir }),
    (err) => err?.code === "WORKSTREAM_VERIFY_COMMAND_INVALID",
  );
  assert.throws(
    () => createWorkstream({ id: "verify-cmd-bad", mode: "tdd", repo, verifyCommand: "x".repeat(501) }, { env, dispatchDir }),
    (err) => err?.code === "WORKSTREAM_VERIFY_COMMAND_INVALID",
  );

  editWorkstream("verify-cmd", { verifyCommand: "npm test" }, { env, dispatchDir });
  const cloned = cloneWorkstream("verify-cmd", "verify-cmd-copy", { paused: true }, { env, dispatchDir });
  assert.equal(cloned.verifyCommand, "npm test");
  assert.equal(summarizeWorkstream(cloned, { env }).verifyCommand, "npm test");
});

test("batch workstream tick refills freed slots once the active run's own queue is drained", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  createWorkstream({
    id: "fast-refill",
    mode: "fast-sprint",
    repo,
    blueprint: "alpha",
    maxSlots: 2,
    maxItems: 1,
    strategy: "batch",
  }, { env, dispatchDir });

  const first = tickWorkstreamById("fast-refill", { env });
  assert.equal(first.planned, true, JSON.stringify(first));
  assert.equal(first.created.length, 1);
  const runId = first.created[0].runId;
  const recPath = path.join(env.FACET_SPRINT_DIR, `${runId}.json`);
  const rec = JSON.parse(fs.readFileSync(recPath, "utf8"));
  assert.equal(rec.packets.length, 1);
  // Before the queue drains (packet still queued) the tick must keep the batch
  // exclusive — no overlapping run is planned.
  const blocked = tickWorkstreamById("fast-refill", { env });
  assert.equal(blocked.planned, false);
  assert.equal(blocked.reason, "active_run_exists");

  // Queue drained while a packet is still running: the next batch is allowed
  // so other slots keep working instead of idling until the run drains.
  rec.packets[0].status = "running";
  rec.packets[0].workflowState = "running";
  fs.writeFileSync(recPath, JSON.stringify(rec, null, 2) + "\n");
  const second = tickWorkstreamById("fast-refill", { env });
  assert.equal(second.planned, true, JSON.stringify(second));
  assert.equal(second.created.length, 1, JSON.stringify(second));
  assert.notEqual(second.created[0].runId, runId);
  // One of the two slots is still held by the previous run's running packet,
  // so the refill batch may only claim the remaining headroom.
  assert.equal(second.created[0].capacity, 1, JSON.stringify(second));
  const rec2 = JSON.parse(fs.readFileSync(path.join(env.FACET_SPRINT_DIR, `${second.created[0].runId}.json`), "utf8"));
  assert.equal(rec2.packets.length, 1);
  assert.notEqual(rec2.packets[0].candidateId, rec.packets[0].candidateId, "next batch claims a fresh candidate");

  // Now the new run has a queued packet, so the tick is exclusive again.
  const after = tickWorkstreamById("fast-refill", { env });
  assert.equal(after.planned, false, JSON.stringify(after));
  assert.equal(after.reason, "active_run_exists");
});

test("batch workstream tick stops refilling once running packets fill the maxSlots budget", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  createWorkstream({
    id: "fast-budget",
    mode: "fast-sprint",
    repo,
    blueprint: "alpha",
    maxSlots: 1,
    maxItems: 1,
    strategy: "batch",
  }, { env, dispatchDir });

  const first = tickWorkstreamById("fast-budget", { env });
  assert.equal(first.planned, true, JSON.stringify(first));
  assert.equal(first.created[0].capacity, 1);
  const recPath = path.join(env.FACET_SPRINT_DIR, `${first.created[0].runId}.json`);
  const rec = JSON.parse(fs.readFileSync(recPath, "utf8"));
  rec.packets[0].status = "running";
  rec.packets[0].workflowState = "running";
  fs.writeFileSync(recPath, JSON.stringify(rec, null, 2) + "\n");

  // The queue is drained, but the only slot maxSlots allows is still busy:
  // the tick must not stack a second parallel batch run.
  const blocked = tickWorkstreamById("fast-budget", { env });
  assert.equal(blocked.planned, false, JSON.stringify(blocked));
  assert.equal(blocked.reason, "active_run_exists");
  assert.equal(fs.readdirSync(env.FACET_SPRINT_DIR).filter((f) => f.endsWith(".json")).length, 1);

  // Once the running packet finishes, the freed budget allows the refill.
  rec.packets[0].status = "integrated";
  rec.packets[0].workflowState = "done";
  fs.writeFileSync(recPath, JSON.stringify(rec, null, 2) + "\n");
  const refilled = tickWorkstreamById("fast-budget", { env });
  assert.equal(refilled.planned, true, JSON.stringify(refilled));
  assert.equal(refilled.created[0].capacity, 1);
});
