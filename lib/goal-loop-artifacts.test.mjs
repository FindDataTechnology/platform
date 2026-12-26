// Pure tests for Artifact-driven Goal Loop: requirement contract, gate
// evaluation, gap candidates and stop/next-action semantics.
import test from "node:test";
import assert from "node:assert/strict";
import {
  GOAL_LOOP_SCHEMA,
  applyRoundEvent,
  createGoalRecord,
  createRound,
  decideNextAction,
  normalizeGoalContract,
} from "./goal-loop.js";
import {
  GOAL_ARTIFACT_GATE_SCHEMA,
  evaluateArtifactGate,
  registerGoalArtifactsFromRound,
} from "./goal-loop-artifacts.js";
import { makeMemoryArtifactStore } from "../test/artifact-memory-store.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const NOW = 1_800_000_000_000;

function contract(over = {}) {
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId: "artifact-goal",
    space: "tide",
    title: "Artifact-driven loop",
    objective: "让产出物成为目标门禁",
    definitionOfDone: ["产出物达到要求状态与新鲜度"],
    budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [{ id: "c1", title: "补齐产出物", evidence: ["e"], value: 2, cost: 1 }],
    ...over,
  };
}

function artifact(over = {}) {
  return {
    id: "goal-art",
    title: "架构产出物",
    kind: "architecture",
    status: "in_review",
    revision: 1,
    version: "r1",
    path: null,
    url: null,
    checksum: "sum-1",
    contentChecksum: null,
    updatedAt: NOW - 5000,
    ...over,
  };
}

function review(over = {}) {
  return {
    reviewId: "rv-1",
    artifactId: "goal-art",
    revision: 1,
    version: "r1",
    decision: "request_change",
    actor: "reviewer@local",
    note: "补充边界条件",
    createdAt: NOW,
    ...over,
  };
}

test("goal contract normalizes artifact requirements and rejects invalid declarations", () => {
  const normalized = normalizeGoalContract(
    contract({
      artifacts: [
        {
          id: "goal-art",
          title: "架构产出物",
          kind: "architecture",
          path: "docs/architecture.html",
          requiredStatus: "published",
          tags: ["arch"],
        },
      ],
    }),
  );
  assert.equal(normalized.artifacts.length, 1);
  assert.equal(normalized.artifacts[0].requiredStatus, "published");
  assert.equal(normalized.artifacts[0].requireFresh, true);
  assert.equal(normalized.artifacts[0].minRevision, 1);

  assert.deepEqual(normalizeGoalContract(contract()).artifacts, []);

  const bad = [
    [[{ id: "x" }], /id 不合法/],
    [[{ id: "goal-art", requiredStatus: "archived" }], /requiredStatus/],
    [[{ id: "goal-art", kind: "nope" }], /kind/],
    [[{ id: "goal-art", requireFresh: "yes" }], /requireFresh/],
    [[{ id: "goal-art", minRevision: 0 }], /minRevision/],
    [[{ id: "goal-art", unknown: 1 }], /未知字段/],
    [[{ id: "goal-art" }, { id: "goal-art" }], /id 重复/],
  ];
  for (const [items, re] of bad) {
    assert.throws(() => normalizeGoalContract(contract({ artifacts: items })), re);
  }
});

test("artifact gate: missing -> actionable gap candidate; in_review -> waiting, not complete", () => {
  const req = normalizeGoalContract(contract({ artifacts: [{ id: "goal-art", title: "架构产出物" }] })).artifacts;

  const missing = evaluateArtifactGate({ requirements: req, artifacts: {}, reviews: {}, checkedAt: "2026-12-27T00:00:00.000Z" });
  assert.equal(missing.schema, GOAL_ARTIFACT_GATE_SCHEMA);
  assert.equal(missing.ok, false);
  assert.equal(missing.actionable, 1);
  assert.equal(missing.waiting, 0);
  assert.equal(missing.gaps.length, 1);
  assert.match(missing.gaps[0].id, /^artifact:goal-art:missing/);
  assert.ok(missing.gaps[0].evidence.some((line) => line.includes("尚未登记")));

  const inReview = evaluateArtifactGate({
    requirements: req,
    artifacts: { "goal-art": artifact({ status: "in_review" }) },
    reviews: {},
  });
  assert.equal(inReview.ok, false);
  assert.equal(inReview.waiting, 1);
  assert.equal(inReview.actionable, 0);
  assert.equal(inReview.gaps.length, 0);
  assert.equal(inReview.waitingReason, "awaiting_artifacts_review");
  assert.equal(inReview.requirements[0].state, "awaiting_review");
});

test("artifact gate: published + fresh satisfies; approved waits for publish; stale/modified and review feedback are actionable", () => {
  const [publishedReq] = normalizeGoalContract(contract({ artifacts: [{ id: "goal-art" }] })).artifacts;
  const published = evaluateArtifactGate({
    requirements: [publishedReq],
    artifacts: { "goal-art": artifact({ status: "published" }) },
    reviews: { "goal-art": [review({ decision: "approve", note: "ok", reviewId: "rv-a" })] },
  });
  assert.equal(published.ok, true);
  assert.equal(published.satisfied, 1);

  const approved = evaluateArtifactGate({
    requirements: [publishedReq],
    artifacts: { "goal-art": artifact({ status: "approved" }) },
    reviews: { "goal-art": [review({ decision: "approve", note: "ok" })] },
  });
  assert.equal(approved.ok, false);
  assert.equal(approved.requirements[0].state, "awaiting_publish");
  assert.equal(approved.waiting, 1);

  const changes = evaluateArtifactGate({
    requirements: [publishedReq],
    artifacts: { "goal-art": artifact({ status: "changes_requested" }) },
    reviews: { "goal-art": [review({ reviewId: "rv-change" })] },
  });
  assert.equal(changes.ok, false);
  assert.equal(changes.actionable, 1);
  assert.equal(changes.requirements[0].state, "changes_requested");
  assert.equal(changes.gaps.length, 1);
  assert.match(changes.gaps[0].id, /rv-change$/);
  assert.ok(changes.gaps[0].evidence.some((line) => line.includes("补充边界条件")));

  const stale = evaluateArtifactGate({
    requirements: [publishedReq],
    artifacts: { "goal-art": artifact({ status: "published", path: "/tmp/x.html" }) },
    reviews: { "goal-art": [review({ decision: "approve", note: "ok" })] },
    probeArtifact: () => ({ exists: true, mtimeMs: NOW + 5000 }),
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.requirements[0].state, "stale");
  assert.equal(stale.actionable, 1);

  const missingFile = evaluateArtifactGate({
    requirements: [publishedReq],
    artifacts: { "goal-art": artifact({ status: "published", path: "/tmp/x.html" }) },
    reviews: { "goal-art": [review({ decision: "approve", note: "ok" })] },
    probeArtifact: () => ({ exists: false }),
  });
  assert.equal(missingFile.ok, false);
  assert.equal(missingFile.requirements[0].state, "missing_file");
});

test("decideNextAction and ci_green honor artifact gate: gaps -> artifact_gaps, waiting -> wait_artifacts, satisfied -> complete", () => {
  const goal = createGoalRecord(
    contract({
      artifacts: [{ id: "goal-art", requiredStatus: "published" }],
    }),
    { now: NOW },
  );
  const round = {
    ...createRound({ goal, candidate: goal.contract.candidates[0], roundNumber: 1, now: NOW }),
    status: "verified",
    finishedAt: NOW,
  };
  const gap = evaluateArtifactGate({ requirements: goal.contract.artifacts, artifacts: {}, reviews: {} });
  const gapsAction = decideNextAction({ goal, rounds: [round], now: NOW, artifactGate: gap });
  assert.equal(gapsAction.action, "artifact_gaps");
  assert.equal(gapsAction.reason, "artifacts_incomplete");
  assert.equal(gapsAction.gaps.length, 1);

  const waiting = evaluateArtifactGate({
    requirements: goal.contract.artifacts,
    artifacts: { "goal-art": artifact({ status: "in_review" }) },
    reviews: {},
  });
  const waitAction = decideNextAction({ goal, rounds: [round], now: NOW, artifactGate: waiting });
  assert.equal(waitAction.action, "wait_artifacts");
  assert.equal(waitAction.reason, "awaiting_artifacts_review");

  const ok = evaluateArtifactGate({
    requirements: goal.contract.artifacts,
    artifacts: { "goal-art": artifact({ status: "published" }) },
    reviews: { "goal-art": [review({ decision: "approve" })] },
  });
  const done = decideNextAction({ goal, rounds: [round], now: NOW, artifactGate: ok });
  assert.equal(done.action, "complete");
  assert.equal(done.reason, "artifacts_verified");

  // ci_green must not complete the goal when the artifact gate is not satisfied.
  const openRound = { ...round, status: "ci_pending", finishedAt: null };
  const green = { type: "ci_green", note: "ci green" };
  const blocked = applyRoundEvent({ goal, round: openRound, rounds: [openRound], event: green, now: NOW, artifactGate: waiting });
  assert.equal(blocked.round.status, "verified");
  assert.equal(blocked.goal.status, "active");
  assert.equal(blocked.decision, null);
  const completed = applyRoundEvent({ goal, round: openRound, rounds: [openRound], event: green, now: NOW, artifactGate: ok });
  assert.equal(completed.goal.status, "completed");
  assert.equal(completed.goal.pauseReason, "artifacts_verified");
});

test("registerGoalArtifactsFromRound auto-registers new/updated text artifacts as in_review and preserves published when unchanged", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goal-artifacts-"));
  try {
    const store = makeMemoryArtifactStore();
    const file = path.join(tmp, "architecture.html");
    fs.writeFileSync(file, "<html>v1</html>");
    const goal = createGoalRecord(
      contract({
        artifacts: [
          {
            id: "goal-art-demo",
            title: "演示产出物",
            kind: "architecture",
            path: "architecture.html",
            requiredStatus: "published",
            sources: ["goal:artifact-goal"],
            tags: ["arch"],
          },
        ],
      }),
      { now: NOW },
    );

    const first = await registerGoalArtifactsFromRound({ goal, artifactStore: store, repoRoot: tmp, now: NOW });
    assert.equal(first.ok, true);
    assert.equal(first.registered.length, 1);
    assert.equal(first.registered[0].revision, 1);
    assert.equal(first.registered[0].status, "in_review");
    const saved1 = await store.getArtifact({ tenantId: "default", artifactId: "goal-art-demo" });
    assert.equal(saved1.status, "in_review");
    assert.equal(saved1.revision, 1);
    assert.match(saved1.content, /v1/);

    // changed content -> revision 2, resubmitted as in_review
    fs.writeFileSync(file, "<html>v2</html>");
    const second = await registerGoalArtifactsFromRound({ goal, artifactStore: store, repoRoot: tmp, now: NOW + 10 });
    assert.equal(second.ok, true);
    assert.equal(second.registered[0].revision, 2);
    assert.equal(second.registered[0].status, "in_review");
    assert.equal(second.registered[0].promoted, false);

    // approve + publish; unchanged auto-registration must not demote or bump revision
    await store.addReview({ tenantId: "default", artifactId: "goal-art-demo", raw: { decision: "approve", note: "ok" }, actor: "reviewer", now: NOW + 20 });
    await store.publishArtifact({ tenantId: "default", artifactId: "goal-art-demo", actor: "publisher", note: "ship", now: NOW + 30 });
    const third = await registerGoalArtifactsFromRound({ goal, artifactStore: store, repoRoot: tmp, now: NOW + 40 });
    assert.equal(third.ok, true);
    assert.equal(third.registered[0].revision, 2);
    assert.equal(third.registered[0].status, "published");
    assert.equal(third.registered[0].changed, false);

    // missing declared file -> honest failure, no artifact invented
    const missingGoal = createGoalRecord(
      contract({ goalId: "missing-goal", artifacts: [{ id: "goal-missing", path: "missing.html" }] }),
      { now: NOW },
    );
    const missing = await registerGoalArtifactsFromRound({ goal: missingGoal, artifactStore: store, repoRoot: tmp, now: NOW });
    assert.equal(missing.ok, false);
    assert.equal(missing.missingFiles[0].artifactId, "goal-missing");
    assert.equal(await store.getArtifact({ tenantId: "default", artifactId: "goal-missing" }), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});