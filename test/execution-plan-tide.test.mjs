import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-tide-"));
process.env.PLATFORM_DATA_DIR = tmp;
const ledger = await import("../lib/wave-ledger.js");
ledger.configureWaveLedgerDb(path.join(tmp, "tide.db"), { explicit: true });
const {
  materializeExecutionPlan, planCardObservations, planTaskId, planMergeTaskId,
  buildPlanChangeRowInput, planChangeTasks,
} = await import("../server/execution-plan-tide.js");
const { validateExecutionPlan, derivePlanState } = await import("../lib/execution-plan.js");
const { buildTidePrompt } = await import("../server/tide-task-card.js");

after(() => {
  try { ledger.closeWaveDb?.(); } catch { /* best-effort */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
});

function rawPlan() {
  return {
    schema: "execution-plan/1",
    planId: "tide-demo-plan",
    goalId: "tide-demo-goal",
    title: "Tide materialize demo",
    objective: "Turn plan into Tide cards",
    acceptance: ["node --test"],
    executionMode: "multi_session",
    roles: [
      {
        id: "implementer",
        kind: "implementer",
        pack: "facet-eng",
        agent: "engineer",
        harness: "doubao",
        capabilities: ["edit-code", "run-tests"],
        permissions: [{ resource: "repo:src/a.js", actions: ["read", "update"] }],
        budget: { maxRounds: 3, maxTokens: 50000 },
      },
      {
        id: "steward",
        kind: "steward",
        capabilities: ["merge"],
        permissions: [{ resource: "repo:all", actions: ["read", "create", "update"] }],
      },
    ],
    cards: [
      {
        id: "impl-a", title: "Implement A", kind: "implement", role: "implementer",
        approach: "Edit src/a.js to add the feature",
        files: ["src/a.js"],
        acceptance: [{ id: "a1", kind: "command-succeeds", target: "node --test" }],
        needs: [], priority: 3,
      },
      {
        id: "impl-b", title: "Implement B", kind: "implement", role: "implementer",
        approach: "Edit src/b.js to integrate A",
        files: ["src/b.js"],
        acceptance: [{ id: "a2", kind: "command-succeeds", target: "node --test" }],
        needs: ["impl-a"], priority: 1,
      },
    ],
    merge: {
      mode: "auto", role: "steward", after: ["impl-a", "impl-b"],
      acceptance: [{ id: "m1", kind: "command-succeeds", target: "node --test" }],
      title: "Merge demo",
    },
    budget: { maxConcurrent: 2, maxRounds: 4 },
  };
}

test("materializeExecutionPlan creates wave, cards, merge card and role bindings", () => {
  const checked = validateExecutionPlan(rawPlan());
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  const result = materializeExecutionPlan(checked.plan, {
    repo: tmp,
    baseSha: "deadbeef",
    branch: "feat/tide-demo",
    fleetId: "fleet-demo",
    runCwd: tmp,
    now: 1798300000000,
  });
  assert.equal(result.ok, true);
  const { applied } = result;
  assert.match(applied.waveId, /^wave-/);
  assert.equal(applied.mergeTaskId, planMergeTaskId("tide-demo-plan"));
  assert.deepEqual(applied.taskIds, [
    planTaskId("tide-demo-plan", "impl-a"),
    planTaskId("tide-demo-plan", "impl-b"),
    applied.mergeTaskId,
  ]);

  const wave = ledger.getWaveLedger(applied.waveId);
  assert.equal(wave.capacity, 2);
  assert.equal(wave.fleetId, "fleet-demo");
  const clusters = ledger.listWaveClusters(applied.waveId);
  assert.equal(clusters.length, 1, "dependency-linked cards auto-cluster together");
  assert.equal(clusters[0].cluster_id, "cluster-1");

  const rows = ledger.listTaskLedger(applied.waveId);
  assert.equal(rows.length, 3);
  const byId = Object.fromEntries(rows.map((r) => [r.taskId, r]));
  const a = byId[planTaskId("tide-demo-plan", "impl-a")];
  const b = byId[planTaskId("tide-demo-plan", "impl-b")];
  const merge = byId[applied.mergeTaskId];

  assert.equal(a.kind, "implement");
  assert.equal(a.changeId, "tide-demo-plan", "Tide ledger changeId aligns with planId, not goalId");
  assert.equal(a.priority, 3);
  assert.deepEqual(a.needs, []);
  const ta = a.card.source.tide;
  assert.equal(ta.kind, "implement");
  assert.equal(ta.role, "tide-implementer");
  assert.equal(ta.planRole, "implementer");
  assert.equal(ta.pack, "facet-eng");
  assert.equal(ta.agent, "engineer");
  assert.equal(ta.harness, "doubao");
  assert.deepEqual(ta.capabilities, ["edit-code", "run-tests"]);
  assert.deepEqual(ta.permissions, [{ resource: "repo:src/a.js", actions: ["read", "update"] }]);
  assert.equal(ta.planId, "tide-demo-plan");
  assert.equal(ta.planCardId, "impl-a");
  assert.equal(ta.planRoleBudget.maxRounds, 3);
  assert.match(a.card.input.prompt, /Edit src\/a\.js to add the feature/);
  assert.match(a.card.input.prompt, /权限边界：repo:src\/a\.js:read,update/);
  const renderedA = buildTidePrompt(a.card);
  assert.match(renderedA, /只允许改这些文件:\n- src\/a\.js/);
  assert.ok(!renderedA.includes("任务说明:\n任务:"), "prompt wrapped exactly once");

  assert.equal(b.kind, "implement");
  assert.deepEqual(b.needs, [planTaskId("tide-demo-plan", "impl-a")]);
  assert.equal(b.card.source.tide.cluster, a.card.source.tide.cluster);

  assert.equal(merge.kind, "review");
  assert.equal(merge.card.source.tide.role, "tide-steward");
  assert.equal(merge.card.source.tide.planRole, "steward");
  assert.equal(merge.card.source.tide.planCardId, "merge");
  assert.equal(merge.card.source.tide.merge, true);
  assert.deepEqual(merge.needs, [
    planTaskId("tide-demo-plan", "impl-a"),
    planTaskId("tide-demo-plan", "impl-b"),
  ]);
  assert.match(merge.card.input.prompt, /合并\/收口：Merge demo/);
});

test("materializeExecutionPlan refuses duplicate task ids without creating a new wave", () => {
  const checked = validateExecutionPlan(rawPlan());
  const wavesBefore = ledger.listWaves().length;
  assert.throws(
    () => materializeExecutionPlan(checked.plan, { repo: tmp, baseSha: "deadbeef", branch: "feat/x" }),
    (e) => e.code === "TASK_DUPLICATE",
  );
  assert.equal(ledger.listWaves().length, wavesBefore);
});

test("planCardObservations maps Tide rows and drives next action", () => {
  const checked = validateExecutionPlan(rawPlan());
  const record = ledger.listWaves()
    .map((wid) => ({ wid, rows: ledger.listTaskLedger(wid) }))
    .find((x) => x.rows.some((r) => r.taskId === planTaskId("tide-demo-plan", "impl-a")));
  assert.ok(record, "materialized wave present");
  const obs = planCardObservations(checked.plan, record.rows);
  assert.equal(obs["impl-a"].status, "queued");
  assert.equal(obs["impl-b"].status, "queued");
  assert.equal(obs.merge.rawStatus, "queued");
  const state = derivePlanState(checked.plan, obs);
  assert.equal(state.nextAction, "run");
  assert.deepEqual(state.ready, ["impl-a"]);
  assert.equal(state.merge.ready, false);
});

test("buildPlanChangeRowInput builds a PG changes row keyed by planId", () => {
  const checked = validateExecutionPlan(rawPlan());
  const row = buildPlanChangeRowInput(checked.plan);
  assert.equal(row.changeId, "tide-demo-plan");
  assert.equal(row.phase, "planned");
  assert.equal(row.blueprintId, "tide-demo-goal");
  assert.deepEqual(row.filesUnion, ["src/a.js", "src/b.js"]);
  const tasks = planChangeTasks(checked.plan);
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.map((t) => t.id), ["impl-a", "impl-b"]);
  assert.equal(tasks[0].role, "tide-implementer");
  assert.deepEqual(tasks[1].needs, ["impl-a"]);
  assert.equal(tasks[0].kind, "implement");
  assert.ok(tasks[0].prompt.includes("[AI 执行计划 tide-demo-plan]"), "execution-plan card prompt survives in PG row");
  assert.deepEqual(row.acceptance.tasks, tasks);
  assert.equal(row.acceptance.meta.source, "execution-plan/1");
  assert.equal(row.acceptance.meta.planId, "tide-demo-plan");
  assert.equal(row.acceptance.meta.mergeMode, "auto");
  assert.deepEqual(
    row.acceptance.meta.mergeAcceptance.map(({ id, kind, target }) => ({ id, kind, target })),
    [{ id: "m1", kind: "command-succeeds", target: "node --test" }],
  );
});

test("preservePlanOwnedCard keeps plan prompt/acceptance and syncs Tide runtime fields", async () => {
  const { preservePlanOwnedCard } = await import("../scripts/tide-run-backlog.mjs");
  const existing = {
    id: "bl-plan--impl-a",
    title: "planned card",
    input: { prompt: "PLAN PROMPT" },
    acceptance: [{ id: "a1", kind: "command-succeeds", target: "node --test" }],
    source: { tide: {
      planId: "plan", planCardId: "impl-a", waveId: "old-wave", repo: "/old/repo",
      baseSha: "oldsha", branch: "old-branch", fileWhitelist: ["src/a.js"], role: "tide-implementer",
    } },
  };
  const built = {
    id: "bl-plan--impl-a",
    input: { prompt: "OPENSPEC PROMPT" },
    acceptance: [{ id: "other", kind: "command-succeeds", target: "echo other" }],
    source: { tide: {
      waveId: "new-wave", repo: "/new/repo", baseSha: "newsha", branch: "drive/plan",
      runCwd: "/new/wt", clusterId: "cluster-1",
    } },
  };
  const kept = preservePlanOwnedCard(existing, built);
  assert.ok(kept);
  assert.equal(kept.input.prompt, "PLAN PROMPT");
  assert.deepEqual(kept.acceptance, existing.acceptance);
  assert.equal(kept.source.tide.planId, "plan");
  assert.equal(kept.source.tide.waveId, "new-wave");
  assert.equal(kept.source.tide.repo, "/new/repo");
  assert.equal(kept.source.tide.baseSha, "newsha");
  assert.equal(kept.source.tide.branch, "drive/plan");
  assert.equal(kept.source.tide.runCwd, "/new/wt");
  assert.deepEqual(kept.source.tide.fileWhitelist, ["src/a.js"]);
  // merge placeholder is deliberately NOT preserved: Tide's standard steward card owns it
  const mergeExisting = { ...existing, source: { tide: { ...existing.source.tide, planCardId: "merge", merge: true } } };
  assert.equal(preservePlanOwnedCard(mergeExisting, built), null);
});

test("preservePlanOwnedCard 用当前 lane 仓库重建 prompt，不沿用物化时旧仓库路径", async () => {
  const { preservePlanOwnedCard, extractPlanOwnedPrompt } = await import("../scripts/tide-run-backlog.mjs");
  const planBody = "[AI 执行计划 plan] 目标：演示";
  const oldPrompt = [
    "任务: bl-plan--impl-a",
    "波次: old-wave / 簇: cluster-1",
    "仓库: /old/repo",
    "基线: oldsha",
    "分支: old-branch",
    "",
    "任务说明:",
    planBody,
    "",
    "只允许改这些文件:",
    "- src/a.js",
    "",
    "验收判据:",
    "1. node --test",
    "",
    "交付纪律 [advisory]: x",
  ].join("\n");
  assert.equal(extractPlanOwnedPrompt(oldPrompt), planBody);
  const acceptance = [{ id: "a1", kind: "command-succeeds", target: "node --test" }];
  const { buildTideTaskCard } = await import("../server/tide-task-card.js");
  const existing = buildTideTaskCard({
    taskId: "bl-plan--impl-a",
    prompt: oldPrompt,
    waveId: "old-wave",
    clusterId: "cluster-1",
    changeId: "plan",
    repo: "/old/repo",
    baseSha: "oldsha",
    branch: "old-branch",
    fileWhitelist: ["src/a.js"],
    acceptance,
    deadlineSeconds: 1800,
    deliverable: "required",
  });
  existing.source.tide.planId = "plan";
  existing.source.tide.planCardId = "impl-a";
  existing.source.tide.role = "tide-implementer";
  const built = buildTideTaskCard({
    taskId: "bl-plan--impl-a",
    prompt: "OPENSPEC PROMPT",
    waveId: "new-wave",
    clusterId: "cluster-1",
    changeId: "plan",
    repo: "/new/wt",
    baseSha: "newsha",
    branch: "drive/plan",
    fileWhitelist: ["src/a.js"],
    acceptance,
    deadlineSeconds: 1800,
    deliverable: "required",
    runCwd: "/new/wt",
  });
  const kept = preservePlanOwnedCard(existing, built);
  assert.ok(kept);
  // input.prompt stays RAW; buildTidePrompt applies the lane runtime header once at dispatch.
  assert.equal(kept.input.prompt, planBody);
  assert.equal(kept.source.tide.planPrompt, planBody);
  const rendered = buildTidePrompt(kept);
  assert.ok(rendered.includes("仓库: /new/wt"), rendered);
  assert.ok(!rendered.includes("/old/repo"), rendered);
  assert.ok(rendered.includes("波次: new-wave"), rendered);
  assert.ok(rendered.includes(planBody));
});