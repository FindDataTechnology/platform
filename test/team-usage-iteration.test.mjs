// Team-builder us-tb-self-iteration-usage (usage-driven self-iteration):
// A1 evidence-backed proposal into the decision queue with zero config change
//    before approval;
// A2 approve + apply → next cycle re-verifies: 改善 / 未见改善 / 证据不足
//    (insufficient evidence never claims improved);
// A3 insufficient usage data or missing ledger → 「证据不足，不提案」, no sheet.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

import {
  aggregateUsageLedger,
  planUsageIteration,
  verifyUsageIteration,
  configDiffForMembers,
  INSUFFICIENT_EVIDENCE_REPORT,
  INSUFFICIENT_EVIDENCE_VERIFY,
} from "../lib/team-usage-iteration.js";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import {
  readUsageLedger,
  runUsageIterationCycle,
  applyUsageIterationProposal,
  rejectUsageIterationProposal,
  attachUsageIterationSweep,
  isoWeekKey,
} from "../server/team-usage-iteration.js";

const DAY = 86_400_000;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-usage-iteration-"));
let seq = 0;

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function freshDb() {
  seq += 1;
  return createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${seq}.db`),
  });
}

function seedFleet(db, { fleetId = `fleet-${seq}`, memberId = "m1", memory = { guidance: "旧章程" } } = {}) {
  db.createFleet({ id: fleetId, name: "Usage Team", ownerEmail: "owner@test" });
  db.createMember({
    id: memberId,
    fleetId,
    title: "运营岗",
    targetKind: "persona",
    targetId: "persona-ops",
    kpiSlots: [],
    memory,
    rbac: { version: 1, permissions: [{ action: "read", resource: "tool:memory_query" }] },
  });
  return { fleetId, memberId };
}

function addTurn(db, { fleetId, memberId, index, status, at, costUsd = null }) {
  return db.appendTurnEvent({
    fleetId,
    memberId,
    source: "test",
    status,
    startedAt: at,
    endedAt: at + 1000,
    turnId: `turn-${fleetId}-${index}`,
    usage: { input: 100, output: 50 },
    pricing:
      costUsd === null
        ? null
        : { inputUsd: costUsd, outputUsd: 0, cacheWriteUsd: 0, cacheReadUsd: 0, pricingAt: at },
    metering: { provider: "test-provider", carrier: "local", model: "test-model" },
  });
}

function addTrace(db, { fleetId, memberId, index, at, toolCalls = 1, verdict = "ok" }) {
  return db.appendInteractionTrace({
    fleetId,
    turnId: `trace-turn-${fleetId}-${index}`,
    record: {
      session: `sess-${fleetId}`,
      member: memberId,
      tool_calls: Array.from({ length: toolCalls }, (_, i) => ({
        id: `${fleetId}-call-${index}-${i}`,
        name: "memory_query",
        args: {},
        at: new Date(at).toISOString(),
      })),
      results: [],
      verdict,
      timestamps: {
        startedAtMs: at,
        endedAtMs: at + 1000,
        createdAtMs: at + 1000,
      },
      source: "cron",
    },
  });
}

function addResolvedDecision(db, { fleetId, memberId, id, state, at }) {
  db.appendDecision({
    id,
    fleetId,
    memberId,
    question: `拍板 ${id}`,
    options: [
      { value: "approve", label: "采纳" },
      { value: "reject", label: "驳回" },
    ],
    submittedAt: at,
  });
  db.transitionDecision(id, "open", {
    state,
    resolution: {
      kind: state === "rejected" ? "reject" : "approve",
      choice: state === "rejected" ? null : "approve",
      by: "owner@test",
      at: at + 10,
    },
    resolvedAt: at + 10,
    resolvedBy: "owner",
  });
}

test("A1 planner: aggregates rounds / tool calls / adoption-rejection / cost and emits evidence-backed proposal without mutating config", () => {
  const base = Date.now();
  const turns = [0, 1, 2, 3].map((i) => ({
    id: `t${i}`,
    turnId: `turn-${i}`,
    memberId: "m1",
    status: i === 0 ? "ok" : "failed",
    cost: 0.25,
  }));
  const traces = [
    { id: "tr0", memberId: "m1", verdict: "ok", toolCalls: [{}, {}] },
    { id: "tr1", memberId: "m1", verdict: "ok", toolCalls: [{}] },
  ];
  const decisions = [
    { id: "d0", state: "approved", resolution: { kind: "approve" } },
    { id: "d1", state: "rejected", resolution: { kind: "reject" } },
  ];
  const rbacDecisions = [
    { id: "r0", memberId: "m1", action: "read", resource: "api:x", verdict: "allow", decision: true },
    { id: "r1", memberId: "m1", action: "write", resource: "api:y", verdict: "default-deny", decision: false },
  ];
  const usage = aggregateUsageLedger({
    turns,
    traces,
    decisions,
    rbacDecisions,
    windowStart: base - 7 * DAY,
    windowEnd: base,
  });
  assert.equal(usage.rounds, 4);
  assert.equal(usage.ok, 1);
  assert.equal(usage.failed, 3);
  assert.equal(usage.failRate, 0.75);
  assert.equal(usage.toolCalls, 3);
  assert.equal(usage.toolCallTurns, 2);
  assert.equal(usage.adopted, 1);
  assert.equal(usage.rejected, 1);
  assert.equal(usage.permissionDenials, 1);
  assert.equal(usage.costUsd, 1);
  assert.deepEqual(usage.refs.turns, ["turn-0", "turn-1", "turn-2", "turn-3"]);
  assert.deepEqual(usage.refs.traces, ["tr0", "tr1"]);
  assert.deepEqual(usage.refs.decisions, ["d0", "d1"]);
  assert.deepEqual(usage.refs.rbacDecisions, ["r1"]);

  const member = { id: "m1", title: "运营岗", memory: { guidance: "旧章程" }, rbac: { permissions: [] } };
  const plan = planUsageIteration({
    fleet: { id: "f1" },
    members: [member],
    usage,
    now: base,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.status, "proposed");
  const p = plan.proposal;
  assert.equal(p.kind, "memory");
  assert.equal(p.memberId, "m1");
  assert.equal(p.changes.field, "memory");
  assert.match(p.changes.after.guidance, /旧章程/);
  assert.match(p.changes.after.guidance, /近 4 轮中失败 3 轮/);
  // Evidence carries rounds / metrics / evidence refs.
  assert.equal(p.evidence.rounds, 4);
  assert.equal(p.evidence.metrics.toolCalls, 3);
  assert.equal(p.evidence.metrics.adopted, 1);
  assert.equal(p.evidence.metrics.rejected, 1);
  assert.equal(p.evidence.metrics.costUsd, 1);
  assert.deepEqual(p.evidence.evidenceRefs.turns, ["turn-0", "turn-1", "turn-2", "turn-3"]);
  assert.ok(p.evidence.evidenceRefs.traces.length > 0);
  assert.ok(p.evidence.evidenceRefs.decisions.length > 0);
  // Pure planner never edits the incoming member object.
  assert.deepEqual(member.memory, { guidance: "旧章程" });
  assert.deepEqual(configDiffForMembers([member], [member]), []);
});

test("A3 planner: insufficient turns or missing ledger reports 「证据不足，不提案」 without a proposal", () => {
  const thin = aggregateUsageLedger({
    turns: [{ id: "t0", memberId: "m1", status: "ok" }],
    traces: [],
    decisions: [],
    rbacDecisions: [],
  });
  const p1 = planUsageIteration({
    fleet: { id: "f1" },
    members: [{ id: "m1", title: "运营岗" }],
    usage: thin,
  });
  assert.equal(p1.ok, false);
  assert.equal(p1.status, "insufficient_evidence");
  assert.equal(p1.message, INSUFFICIENT_EVIDENCE_REPORT);
  assert.equal(p1.proposal, null);
  assert.equal(p1.evidence.rounds, 1);

  const missing = aggregateUsageLedger({ ledgerMissing: true, missingLedger: "member_turn_events" });
  const p2 = planUsageIteration({
    fleet: { id: "f1" },
    members: [{ id: "m1", title: "运营岗" }],
    usage: missing,
  });
  assert.equal(p2.ok, false);
  assert.equal(p2.status, "insufficient_evidence");
  assert.equal(p2.message, INSUFFICIENT_EVIDENCE_REPORT);
  assert.equal(p2.reason, "ledger_missing");
  assert.equal(p2.proposal, null);
});

test("A2 verifier: three-state verdict and insufficient evidence never claims improved", () => {
  const proposal = { metric: "failRate", memberId: "m1", baselineValue: 0.75 };
  const baseline = { metric: "failRate", value: 0.75, rounds: 4 };

  const good = aggregateUsageLedger({
    turns: [
      { id: "g1", memberId: "m1", status: "ok" },
      { id: "g2", memberId: "m1", status: "ok" },
      { id: "g3", memberId: "m1", status: "ok" },
      { id: "g4", memberId: "m1", status: "failed" },
    ],
  });
  const improved = verifyUsageIteration({ proposal, baseline, postUsage: good, now: 1000 });
  assert.equal(improved.verdict, "improved");
  assert.equal(improved.label, "改善");
  assert.equal(improved.claimImproved, true);
  assert.equal(improved.postValue, 0.25);

  const same = aggregateUsageLedger({
    turns: [
      { id: "s1", memberId: "m1", status: "failed" },
      { id: "s2", memberId: "m1", status: "failed" },
      { id: "s3", memberId: "m1", status: "ok" },
      { id: "s4", memberId: "m1", status: "failed" },
    ],
  });
  const noImprovement = verifyUsageIteration({ proposal, baseline, postUsage: same, now: 1000 });
  assert.equal(noImprovement.verdict, "no_improvement");
  assert.equal(noImprovement.label, "未见改善");
  assert.equal(noImprovement.claimImproved, false);

  const thin = aggregateUsageLedger({
    turns: [{ id: "p1", memberId: "m1", status: "ok" }],
  });
  const insufficient = verifyUsageIteration({ proposal, baseline, postUsage: thin, now: 1000 });
  assert.equal(insufficient.verdict, "insufficient_evidence");
  assert.equal(insufficient.label, "证据不足");
  assert.equal(insufficient.claimImproved, false);
  assert.equal(insufficient.message, INSUFFICIENT_EVIDENCE_VERIFY);

  const missing = verifyUsageIteration({
    proposal,
    baseline,
    postUsage: aggregateUsageLedger({ ledgerMissing: true }),
    now: 1000,
  });
  assert.equal(missing.verdict, "insufficient_evidence");
  assert.equal(missing.claimImproved, false);
});

test("A1 db cycle: lands evidence-backed sheet in decision queue with empty config diff; approval is the only config change", () => {
  const db = freshDb();
  const { fleetId, memberId } = seedFleet(db);
  const base = Date.now();

  // 4 turns in the window: 1 ok, 3 failed, each priced.
  addTurn(db, { fleetId, memberId, index: 0, status: "ok", at: base - 2 * DAY, costUsd: 0.1 });
  addTurn(db, { fleetId, memberId, index: 1, status: "failed", at: base - 2 * DAY + 1000, costUsd: 0.1 });
  addTurn(db, { fleetId, memberId, index: 2, status: "failed", at: base - 1 * DAY, costUsd: 0.1 });
  addTurn(db, { fleetId, memberId, index: 3, status: "failed", at: base - 1 * DAY + 1000, costUsd: 0.1 });
  // Tool calls + owner decisions (adopted/rejected) in the same window.
  addTrace(db, { fleetId, memberId, index: 0, at: base - 2 * DAY, toolCalls: 2 });
  addTrace(db, { fleetId, memberId, index: 1, at: base - 1 * DAY, toolCalls: 1, verdict: "failed" });
  addResolvedDecision(db, { fleetId, memberId, id: "dec-ok", state: "approved", at: base - 2 * DAY });
  addResolvedDecision(db, { fleetId, memberId, id: "dec-no", state: "rejected", at: base - 1 * DAY });

  const memberBefore = db.getMember(memberId);
  const out = runUsageIterationCycle({
    db,
    fleet: db.getFleet(fleetId),
    now: base,
    windowMs: 7 * DAY,
    cycleKey: "2026-W53",
  });
  assert.equal(out.status, "proposed");
  assert.equal(out.proposed, true);
  assert.deepEqual(out.configDiff, []);
  assert.equal(out.evidence.rounds, 4);
  assert.equal(out.evidence.metrics.ok, 1);
  assert.equal(out.evidence.metrics.failed, 3);
  assert.equal(out.evidence.metrics.failRate, 0.75);
  assert.equal(out.evidence.metrics.toolCalls, 3);
  assert.equal(out.evidence.metrics.adopted, 1);
  assert.equal(out.evidence.metrics.rejected, 1);
  assert.ok(Math.abs(out.evidence.metrics.costUsd - 0.4) < 1e-6);
  assert.equal(out.evidence.evidenceRefs.turns.length, 4);
  assert.equal(out.evidence.evidenceRefs.traces.length, 2);
  assert.equal(out.evidence.evidenceRefs.decisions.length, 2);
  assert.equal(out.decision.state, "open");
  assert.equal(out.decision.itemType, "usage-iteration");
  assert.equal(out.decision.route, "owner");
  assert.equal(out.decision.detail.proposalId, out.iteration.id);
  assert.equal(out.iteration.state, "proposed");

  // The decision queue is where the owner sees it.
  const open = db.listDecisions({ fleetId, state: "open" });
  assert.equal(open.length, 1);
  assert.equal(open[0].id, out.decision.id);
  assert.equal(open[0].detail.evidence.rounds, 4);

  // Before approval: team config is byte-for-byte unchanged.
  const memberAfterCycle = db.getMember(memberId);
  assert.deepEqual(configDiffForMembers([memberBefore], [memberAfterCycle]), []);
  assert.deepEqual(memberAfterCycle.memory, { guidance: "旧章程" });

  // Approval applies the change (the only path that mutates config).
  const applied = applyUsageIterationProposal({
    db,
    fleet: db.getFleet(fleetId),
    decision: open[0],
    actor: "owner@test",
    now: base + 500,
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.alreadyApplied, false);
  assert.equal(applied.configDiff.length, 1);
  assert.equal(applied.configDiff[0].field, "memory");
  assert.match(db.getMember(memberId).memory.guidance, /失败 3 轮/);
  assert.equal(db.getUsageIteration(out.iteration.id).state, "applied");
  assert.equal(db.getUsageIteration(out.iteration.id).appliedAt, base + 500);
});

test("A2 db cycle: next cycle after approval reports 改善 / insufficient evidence honestly", () => {
  // Improved branch.
  const db = freshDb();
  const { fleetId, memberId } = seedFleet(db);
  const base = Date.now();
  for (let i = 0; i < 4; i += 1) {
    addTurn(db, {
      fleetId,
      memberId,
      index: i,
      status: i === 0 ? "ok" : "failed",
      at: base - 2 * DAY + i * 1000,
    });
  }
  const first = runUsageIterationCycle({ db, fleet: db.getFleet(fleetId), now: base, windowMs: 7 * DAY });
  assert.equal(first.status, "proposed");
  const applied = applyUsageIterationProposal({
    db,
    fleet: db.getFleet(fleetId),
    decision: first.decision,
    actor: "owner@test",
    now: base + 1000,
  });
  assert.equal(applied.ok, true);

  // Post-apply window: 4 turns, only 1 failed → failRate 0.25 vs baseline 0.75.
  for (let i = 0; i < 4; i += 1) {
    addTurn(db, {
      fleetId,
      memberId,
      index: 10 + i,
      status: i === 0 ? "failed" : "ok",
      at: base + 2000 + i * 10,
    });
  }
  const next = runUsageIterationCycle({
    db,
    fleet: db.getFleet(fleetId),
    now: base + 5000,
    windowMs: 7 * DAY,
    cycleKey: "2026-W01",
  });
  assert.equal(next.verifications.length, 1);
  const v = next.verifications[0];
  assert.equal(v.iterationId, first.iteration.id);
  assert.equal(v.verdict, "improved");
  assert.equal(v.label, "改善");
  assert.equal(v.claimImproved, true);
  assert.equal(v.baselineValue, 0.75);
  assert.equal(v.postValue, 0.25);
  const stored = db.getUsageIteration(first.iteration.id);
  assert.equal(stored.state, "verified");
  assert.equal(stored.verification.verdict, "improved");

  // Insufficient post-apply evidence branch: fewer than minPostApplyTurns.
  const db2 = freshDb();
  const f2 = seedFleet(db2, { fleetId: "fleet-insufficient" });
  for (let i = 0; i < 4; i += 1) {
    addTurn(db2, {
      fleetId: f2.fleetId,
      memberId: f2.memberId,
      index: i,
      status: i === 0 ? "ok" : "failed",
      at: base - 2 * DAY + i * 1000,
    });
  }
  const p2 = runUsageIterationCycle({ db: db2, fleet: db2.getFleet(f2.fleetId), now: base, windowMs: 7 * DAY });
  assert.equal(p2.status, "proposed");
  const applied2 = applyUsageIterationProposal({
    db: db2,
    fleet: db2.getFleet(f2.fleetId),
    decision: p2.decision,
    actor: "owner@test",
    now: base + 1000,
  });
  assert.equal(applied2.ok, true);
  // Only one post-apply turn — not enough to claim anything.
  addTurn(db2, {
    fleetId: f2.fleetId,
    memberId: f2.memberId,
    index: 99,
    status: "ok",
    at: base + 2000,
  });
  const next2 = runUsageIterationCycle({
    db: db2,
    fleet: db2.getFleet(f2.fleetId),
    now: base + 5000,
    windowMs: 7 * DAY,
    cycleKey: "2026-W01",
  });
  assert.equal(next2.verifications.length, 1);
  assert.equal(next2.verifications[0].verdict, "insufficient_evidence");
  assert.equal(next2.verifications[0].label, "证据不足");
  assert.equal(next2.verifications[0].claimImproved, false);
  assert.equal(next2.verifications[0].message, INSUFFICIENT_EVIDENCE_VERIFY);
});

test("A3 db cycle: thin usage or dropped ledger reports 证据不足，不提案 and creates no decision sheet", () => {
  const db = freshDb();
  const { fleetId, memberId } = seedFleet(db);
  const base = Date.now();
  // Only one turn — below the minTurns floor.
  addTurn(db, { fleetId, memberId, index: 0, status: "ok", at: base - DAY });
  const before = db.getMember(memberId);
  const out = runUsageIterationCycle({ db, fleet: db.getFleet(fleetId), now: base, windowMs: 7 * DAY });
  assert.equal(out.status, "insufficient_evidence");
  assert.equal(out.proposed, false);
  assert.equal(out.message, INSUFFICIENT_EVIDENCE_REPORT);
  assert.equal(out.proposal, null);
  assert.equal(out.decision, null);
  assert.deepEqual(out.configDiff, []);
  assert.equal(out.evidence.rounds, 1);
  assert.equal(db.listDecisions({ fleetId, state: "open" }).length, 0);
  assert.deepEqual(configDiffForMembers([before], [db.getMember(memberId)]), []);
  assert.equal(out.iteration.state, "insufficient_evidence");
  assert.equal(out.iteration.summary, INSUFFICIENT_EVIDENCE_REPORT);

  // Missing ledger (pre-migration / dropped table) → honest report, no sheet.
  const db2 = freshDb();
  const f2 = seedFleet(db2, { fleetId: "fleet-no-ledger" });
  db2.db.exec("DROP TABLE member_turn_events");
  const ledger = readUsageLedger(db2, {
    fleetId: f2.fleetId,
    from: base - 7 * DAY,
    to: base,
  });
  assert.equal(ledger.ledgerMissing, true);
  assert.equal(ledger.missingLedger, "member_turn_events");
  const out2 = runUsageIterationCycle({ db: db2, fleet: db2.getFleet(f2.fleetId), now: base, windowMs: 7 * DAY });
  assert.equal(out2.status, "insufficient_evidence");
  assert.equal(out2.proposed, false);
  assert.equal(out2.message, INSUFFICIENT_EVIDENCE_REPORT);
  assert.equal(out2.reason, "ledger_missing");
  assert.equal(db2.listDecisions({ fleetId: f2.fleetId, state: "open" }).length, 0);
});

test("permission proposal: repeated RBAC denials produce an evidence-backed permission sheet; reject is terminal", () => {
  const db = freshDb();
  const { fleetId, memberId } = seedFleet(db);
  const base = Date.now();
  for (let i = 0; i < 4; i += 1) {
    addTurn(db, { fleetId, memberId, index: i, status: "ok", at: base - 2 * DAY + i * 1000 });
  }
  db.appendRbacDecision({
    fleetId,
    memberId,
    record: { action: "read", resource: "api:orders", verdict: "default-deny", decision: false, channel: "test" },
  });
  db.appendRbacDecision({
    fleetId,
    memberId,
    record: { action: "read", resource: "api:orders", verdict: "default-deny", decision: false, channel: "test" },
  });
  // appendRbacDecision stamps created_at from Date.now(); run the cycle just
  // after both rows exist so the window end deterministically covers them.
  const cycleAt = Date.now() + 20;
  const out = runUsageIterationCycle({ db, fleet: db.getFleet(fleetId), now: cycleAt, windowMs: 7 * DAY });
  assert.equal(out.status, "proposed");
  assert.equal(out.proposal.kind, "permission");
  assert.equal(out.proposal.changes.field, "rbac");
  assert.equal(out.proposal.evidence.metrics.permissionDenials, 2);
  assert.equal(out.proposal.evidence.evidenceRefs.rbacDecisions.length, 2);
  // Still zero config change before approval.
  const before = db.getMember(memberId);
  assert.equal(before.rbac.permissions.length, 1);

  const rejected = rejectUsageIterationProposal({
    db,
    fleet: db.getFleet(fleetId),
    decision: out.decision,
    actor: "owner@test",
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.iteration.state, "rejected");
  // Rejected proposal can never be applied afterwards.
  const applyAfterReject = applyUsageIterationProposal({
    db,
    fleet: db.getFleet(fleetId),
    decision: out.decision,
    actor: "owner@test",
  });
  assert.equal(applyAfterReject.ok, false);
  assert.equal(db.getMember(memberId).rbac.permissions.length, 1);
});

test("permission proposal: approval applies the declaration through normalizePermissionLayer; invalid-action denials never propose", () => {
  const db = freshDb();
  const { fleetId, memberId } = seedFleet(db, { fleetId: "fleet-perm-apply" });
  const base = Date.now();
  for (let i = 0; i < 4; i += 1) {
    addTurn(db, { fleetId, memberId, index: i, status: "ok", at: base - 2 * DAY + i * 1000 });
  }
  // Denials outside the team-rbac action vocabulary / pattern rules are not
  // declarable → they must not produce a dead-end permission sheet.
  db.appendRbacDecision({
    fleetId,
    memberId,
    record: { action: "export", resource: "api:orders", verdict: "default-deny", decision: false, channel: "test" },
  });
  db.appendRbacDecision({
    fleetId,
    memberId,
    record: { action: "read", resource: "bad resource", verdict: "default-deny", decision: false, channel: "test" },
  });
  for (let i = 0; i < 2; i += 1) {
    db.appendRbacDecision({
      fleetId,
      memberId,
      record: { action: "call", resource: "tool:memory_query", verdict: "default-deny", decision: false, channel: "test" },
    });
  }
  const cycleAt = Date.now() + 20;
  const out = runUsageIterationCycle({ db, fleet: db.getFleet(fleetId), now: cycleAt, windowMs: 7 * DAY });
  assert.equal(out.status, "proposed");
  assert.equal(out.proposal.kind, "permission");
  assert.equal(out.proposal.changes.after.permissions.length, 2);
  assert.equal(out.proposal.evidence.metrics.permissionDenials, 2);
  assert.deepEqual(out.proposal.evidence.evidenceRefs.rbacDecisions.length, 2);

  const applied = applyUsageIterationProposal({
    db,
    fleet: db.getFleet(fleetId),
    decision: out.decision,
    actor: "owner@test",
    now: cycleAt + 10,
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.configDiff.length, 1);
  assert.equal(applied.configDiff[0].field, "rbac");
  const after = db.getMember(memberId);
  assert.equal(after.rbac.permissions.length, 2);
  assert.ok(after.rbac.permissions.some((p) => p.action === "call" && p.resource === "tool:memory_query"));
  assert.equal(db.getUsageIteration(out.iteration.id).state, "applied");
});

test("sweep: weekly cadence runs one cycle per fleet per ISO week; same week is skipped; next week runs again", () => {
  const db = freshDb();
  const { fleetId, memberId } = seedFleet(db, { fleetId: "fleet-sweep-weekly" });
  const base = Date.now();
  for (let i = 0; i < 4; i += 1) {
    addTurn(db, { fleetId, memberId, index: i, status: i === 0 ? "ok" : "failed", at: base - 2 * DAY + i * 1000 });
  }
  const first = attachUsageIterationSweep({ fleetsDb: db, intervalMs: 60_000, now: () => base });
  clearInterval(first.timer);
  assert.equal(first.first.length, 1);
  assert.equal(first.first[0].status, "proposed");
  assert.equal(first.first[0].decision.itemType, "usage-iteration");
  const iterations = db.listUsageIterations(fleetId);
  assert.equal(iterations.length, 1);
  assert.equal(iterations[0].cycleKey, isoWeekKey(new Date(base)));

  // Same ISO week → the sweep must not run again for this fleet.
  const sameWeek = first.sweep();
  assert.equal(sameWeek.length, 0);
  assert.equal(db.listUsageIterations(fleetId).length, 1);

  // Next ISO week: fresh usage lands in the new window, and the earlier sheet
  // is still open → same topic dedupes, no duplicate queue item.
  const nextWeek = base + 7 * DAY;
  for (let i = 0; i < 4; i += 1) {
    addTurn(db, { fleetId, memberId, index: 10 + i, status: i === 0 ? "ok" : "failed", at: nextWeek - DAY + i * 1000 });
  }
  const second = attachUsageIterationSweep({ fleetsDb: db, intervalMs: 60_000, now: () => nextWeek });
  clearInterval(second.timer);
  assert.equal(second.first.length, 1);
  assert.equal(second.first[0].status, "deduped");
  assert.equal(db.listDecisions({ fleetId, state: "open" }).length, 1);
});

test("sweep: inactive fleets are skipped", () => {
  const db = freshDb();
  const { fleetId } = seedFleet(db, { fleetId: "fleet-sweep-paused" });
  db.updateFleet(fleetId, { state: "paused" });
  const out = attachUsageIterationSweep({ fleetsDb: db, intervalMs: 60_000, now: () => Date.now() });
  clearInterval(out.timer);
  assert.equal(out.first.length, 0);
  assert.equal(db.listUsageIterations(fleetId).length, 0);
});