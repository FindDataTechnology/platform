// PostgreSQL integration tests for the unified attention queue:
//   1. source collectors + dedupe + stable ordering + permission split
//   2. manual request close loop (assign / approve / reject), idempotent repeat,
//      conflict, unauthorized rejection, agent_messages record, narrative
//      timeline + Zhiyu topic sync, metrics
//   3. source writebacks: standard revision approve (active version switch),
//      Goal pause → resume, fleet alert resolve, Tide landing record
//   4. SLA timeout escalation record (custom profile) idempotency + metrics
// Run: TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-attention-pg.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createCollabAttentionStore } from "../lib/collab-attention-store.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";
import { declareGoal, pauseGoal } from "../lib/goal-loop-controller.js";
import { GOAL_LOOP_SCHEMA } from "../lib/goal-loop.js";
import { createCollabStandardsStore } from "../lib/collab-standards-store.js";
import { refreshStandardsCatalog, sha256Hex, versionFromHash } from "../lib/collab-standards.js";
import { createEnvelope } from "../lib/agent-message.js";
import {
  createAgentMessageStore,
  openAgentMessageDb,
  resetAgentMessageDbCache,
} from "../lib/agent-message-store.js";
import {
  attentionUrgencyScore,
  resolveAttentionPermission,
  resolveAttentionProfile,
  sortAttentionItems,
} from "../lib/collab-attention.js";
import { collectAttentionSources } from "../lib/collab-attention-sources.js";
import {
  createManualAttentionItem,
  decideAttentionItem,
  scanAttentionEscalations,
} from "../lib/collab-attention-actions.js";
import {
  createAdmResourcePlanStore,
  submitResourcePlan,
  syncAdmPlanAttention,
} from "../lib/adm-resource-plan.js";

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_NARRATIVE_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_collab_attn_test_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

if (pgAvailable) {
  let admin = null;
  try {
    admin = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    admin = null;
    testUrl = withDatabase(baseUrl, dbName);
  } catch (err) {
    pgAvailable = false;
    if (admin) { try { await admin.end(); } catch { /* ignore */ } }
    console.log(`[collab-attention-pg] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

test.after(async () => {
  if (baseUrl) {
    try {
      const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await cleanup.end();
    } catch { /* best-effort */ }
  }
});

async function resetDatabase() {
  const client = new pg.Client({ connectionString: testUrl });
  await client.connect();
  try {
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await client.end();
  }
  resetAgentMessageDbCache();
}

function makeAgentMessageStore() {
  const { db } = openAgentMessageDb({ env: { FACET_AGENT_MSG_DATABASE_URL: testUrl } });
  return createAgentMessageStore(db);
}

function makeSink() {
  let seq = 0;
  const rooms = new Map();
  const appended = [];
  return {
    appended,
    ensureTopic(narrative) {
      let room = rooms.get(narrative.narrativeId);
      if (!room) {
        room = { id: `room-${narrative.narrativeId.replace(/[^a-z0-9]/gi, "-")}`, title: narrative.title };
        rooms.set(narrative.narrativeId, room);
      }
      return { room, created: false };
    },
    appendEvent(narrative, event) {
      seq += 1;
      appended.push({ narrativeId: narrative.narrativeId, roomId: narrative.topicRoomId, eventId: event.eventId, kind: event.kind });
      return { topicSeq: seq };
    },
    close() {},
  };
}

async function freshStores() {
  await resetDatabase();
  const attention = createCollabAttentionStore({ url: testUrl });
  const narrative = createWorkNarrativeStore({ url: testUrl });
  const goals = createGoalLoopStore({ url: testUrl });
  const standards = createCollabStandardsStore({ url: testUrl });
  const agent = makeAgentMessageStore();
  return { attention, narrative, goals, standards, agent };
}

async function closeStores(stores) {
  await stores.attention?.close?.();
  await stores.narrative?.close?.();
  await stores.goals?.close?.();
  await stores.standards?.close?.();
}

const NOW = 1_820_000_000_000;

function goalContract(goalId) {
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId,
    space: "tide",
    title: `目标 ${goalId}`,
    objective: "验证 attention 队列的 Goal 决策来源与批准恢复",
    definitionOfDone: ["暂停产出决策包", "人工批准后恢复 active"],
    nonGoals: [],
    budget: { maxRounds: 5, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [{ id: "c1", title: "候选一", description: "attention 来源回写", evidence: ["lib/collab-attention-actions.js"], value: 5, riskReduction: 4, cost: 2 }],
  };
}

function stdDescriptor(id, owner, content) {
  const contentHash = sha256Hex(content);
  return {
    schema: "collab-standards/1",
    id,
    kind: "spec",
    title: `标准 ${id}`,
    owner,
    appliesTo: ["work-narrative"],
    status: "effective",
    sourceRef: "test-fixture.md",
    contentHash,
    version: versionFromHash(contentHash),
    declaredVersion: null,
    content,
    metadata: {},
  };
}

function fleetAlert(now, overrides = {}) {
  return createEnvelope({
    from: "agent:facet-steward-team/tide-watch",
    to: "agent:facet-steward-team/steward",
    form: "alert",
    title: "tide-watch 需要拍板",
    body: "CI 连续红，需要决定继续还是止损",
    refs: ["duty:tide-watch", "agent:tide-watch"],
    priority: "high",
    dedupeKey: "steward-duty:tide-watch:fp_attention_test",
    dueAt: now - 1000,
    ...overrides,
  }, { now });
}

test("scan derives all five attention kinds with stable ids, dedupe, ordering and permission split", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const stores = await freshStores();
  const { attention, narrative, goals, standards, agent } = stores;
  try {
    // Real Goal decision: declare then operator pause.
    await declareGoal({ store: goals, contract: goalContract("goal-attn-1"), now: NOW - 10_000 });
    await pauseGoal({ store: goals, goalId: "goal-attn-1", note: "等待 owner 决定是否继续投入", now: NOW - 8000 });

    // Real standard + proposed revision.
    await refreshStandardsCatalog({ store: standards, narrativeStore: narrative, descriptors: [stdDescriptor("spec:attention-test", "spec-owner", "# 标准\n初始版本\n")], now: NOW - 9000 });
    const rev = await standards.createRevision({ standardId: "spec:attention-test", content: "# 标准\n补充拍板条款\n", submittedBy: "spec-owner", reason: "补充条款", now: NOW - 6000, narrativeStore: narrative });

    // Real agent_messages fleet escalation.
    const alert = fleetAlert(NOW - 5000);
    const insertedAlert = agent.insert(alert);
    assert.equal(insertedAlert.created, true);

    // Tide landing source is read from the Tide ledger by the collector; here
    // the row shape is injected directly (no Tide DB in this temp database).
    const changes = [
      { change_id: "facet-attention-demo", phase: "landing", intent: "---\nschema: change\n---\n# 统一拍板队列\n汇总所有待拍板项", updated_at: NOW - 4000 },
      { change_id: "not-landing", phase: "executing", intent: "# 不应入队", updated_at: NOW - 4000 },
    ];

    const profile = resolveAttentionProfile({});
    const collected = await collectAttentionSources({ goalStore: goals, changes: () => changes, standardsStore: standards, agentMessageStore: agent, now: NOW });
    assert.deepEqual(collected.sources, { goal: 1, tide: 1, fleet: 1, standard: 1, adm: 0 });
    assert.deepEqual(collected.errors, []);

    // Manual request (5th kind) goes through the store-level API.
    const manual = await createManualAttentionItem({
      store: attention,
      narrativeStore: narrative,
      actor: { id: "owner@local", email: "owner@local" },
      profile,
      now: NOW - 2000,
      item: { itemId: "manual:pg-test-1", title: "人工确认上线窗口", summary: "请在今晚前确认", owner: "owner@local", priority: "normal" },
    });
    assert.equal(manual.created, true);
    assert.equal(manual.item.kind, "manual_request");

    const sync1 = await attention.syncDerivedItems({ items: collected.items, profile, now: NOW });
    assert.deepEqual(sync1, { scanned: 4, created: 4, updated: 0, unchanged: 0, skippedTerminal: 0, cancelled: 0 });

    // Second sync is an no-op (dedupe by stable itemId).
    const sync2 = await attention.syncDerivedItems({ items: collected.items, profile, now: NOW + 1000 });
    assert.equal(sync2.created, 0);
    assert.equal(sync2.updated, 0);
    assert.equal(sync2.unchanged, 4);

    const rows = await attention.listItems({ status: "pending", limit: 100 });
    assert.equal(rows.length, 5);
    assert.deepEqual(new Set(rows.map((r) => r.kind)), new Set(["goal_decision", "tide_landing_approval", "fleet_escalation", "standard_revision", "manual_request"]));
    assert.equal(new Set(rows.map((r) => r.itemId)).size, 5);
    const byKind = Object.fromEntries(rows.map((r) => [r.kind, r]));
    assert.equal(byKind.fleet_escalation.itemId, `fleet:${alert.id}`);
    assert.equal(byKind.fleet_escalation.sourceRef, `agent_messages:${alert.id}`);
    assert.equal(byKind.fleet_escalation.narrativeId, "fleet:tide-watch");
    assert.equal(byKind.tide_landing_approval.itemId, "tide:facet-attention-demo:landing");
    assert.equal(byKind.tide_landing_approval.narrativeId, "change:facet-attention-demo");
    assert.equal(byKind.standard_revision.itemId, `standard:spec:attention-test:revision:${rev.revisionId}`);
    assert.equal(byKind.standard_revision.owner, "spec-owner");
    assert.match(byKind.goal_decision.itemId, /^goal:goal-attn-1:decision:/);
    assert.equal(byKind.goal_decision.narrativeId, "goal:goal-attn-1");

    const sorted = sortAttentionItems(rows, NOW);
    for (let i = 1; i < sorted.length; i += 1) {
      assert.ok(attentionUrgencyScore(sorted[i - 1], NOW) >= attentionUrgencyScore(sorted[i], NOW), "urgency order descending");
    }
    assert.equal(sorted[0].kind, "fleet_escalation", "the overdue fleet alert jumps ahead of high-priority non-overdue items");

    const ownerPerm = resolveAttentionPermission({ item: byKind.standard_revision, actor: { id: "owner@local", email: "owner@local" }, collaborationOwners: ["owner@local"] });
    assert.equal(ownerPerm.actionable, true);
    assert.equal(ownerPerm.reason, "collaboration_owner");
    const bobPerm = resolveAttentionPermission({ item: byKind.tide_landing_approval, actor: { id: "bob@example.com", email: "bob@example.com" }, collaborationOwners: ["owner@local"] });
    assert.equal(bobPerm.actionable, false);
    assert.equal(bobPerm.verdict, "default-deny");

    // Source disappearance cancels pending derived rows but never manual requests.
    const shrink = await attention.syncDerivedItems({ items: [collected.items.find((it) => it.kind === "tide_landing_approval")], profile, now: NOW + 2000 });
    assert.equal(shrink.cancelled, 3);
    assert.equal((await attention.getItem("manual:pg-test-1")).status, "pending");
    assert.equal((await attention.getItem("tide:facet-attention-demo:landing")).status, "pending");
    const cancelledGoal = await attention.getItem(byKind.goal_decision.itemId);
    assert.equal(cancelledGoal.status, "cancelled");
    assert.equal(cancelledGoal.decisionAction, "source_resolved");
  } finally {
    await closeStores(stores);
  }
});

test("manual request close loop: assign/approve/reject, idempotent repeats, conflicts, permission, agent_messages + narrative + topic sync", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const stores = await freshStores();
  const { attention, narrative, agent } = stores;
  const sink = makeSink();
  try {
    const profile = resolveAttentionProfile({});
    const owner = { id: "owner@local", email: "owner@local" };
    const bob = { id: "bob@example.com", email: "bob@example.com" };

    const created = await createManualAttentionItem({
      store: attention,
      narrativeStore: narrative,
      topicSink: sink,
      actor: owner,
      profile,
      now: NOW,
      item: { itemId: "manual:loop-1", title: "是否批准发布 v2", summary: "发布窗口与回滚方案已就绪", owner: "owner@local" },
    });
    assert.equal(created.created, true);
    assert.equal(created.topicSync.ok, true);
    assert.ok(sink.appended.some((a) => a.eventId === "attention:manual:loop-1:requested"));

    // Unauthorized actor is rejected before any write.
    await assert.rejects(
      () => decideAttentionItem({
        store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
        itemId: "manual:loop-1", action: "approve", actor: bob, reason: "越权批准",
        collaborationOwners: ["owner@local"], now: NOW + 1000,
      }),
      (err) => err.code === "COLLAB_ATTENTION_FORBIDDEN",
    );
    assert.equal((await attention.getItem("manual:loop-1")).status, "pending");
    assert.equal((await attention.listActions({ itemId: "manual:loop-1" })).length, 0);
    assert.equal(agent.listAll({ limit: 100 }).length, 0, "no decision message for a denied action");

    // Assign (pending stays pending; effective owner changes).
    const assigned = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
      itemId: "manual:loop-1", action: "assign", assignee: "alice@example.com", actor: owner, reason: "交给 alice 跟进",
      collaborationOwners: ["owner@local"], now: NOW + 2000,
    });
    assert.equal(assigned.idempotent, false);
    assert.equal(assigned.item.status, "pending");
    assert.equal(assigned.item.assignee, "alice@example.com");
    assert.equal(assigned.item.owner, "owner@local");
    assert.equal(assigned.item.effectiveOwner, "alice@example.com");
    assert.ok(assigned.agentMessageId);
    assert.ok(assigned.narrative.eventId.endsWith(":assign:alice@example.com"));
    const assignedAgain = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
      itemId: "manual:loop-1", action: "assign", assignee: "alice@example.com", actor: owner, reason: "重复指派",
      collaborationOwners: ["owner@local"], now: NOW + 2500,
    });
    assert.equal(assignedAgain.idempotent, true);
    assert.equal((await attention.listActions({ itemId: "manual:loop-1" })).length, 1);
    let narrativeEvents = await narrative.listEvents("work:attention:manual:loop-1");
    assert.equal(narrativeEvents.filter((e) => e.eventId === "attention:manual:loop-1:assign:alice@example.com").length, 1);
    let messages = agent.listAll({ limit: 100 });
    assert.equal(messages.length, 1, "assign produced exactly one decision notice; repeat did not add another");
    assert.equal(messages[0].state, "resolved");
    assert.ok(messages[0].refs.includes("attention:manual:loop-1"));
    assert.match(messages[0].body, /assign/);
    assert.match(messages[0].body, /交给 alice 跟进/);

    // Approve by collaboration owner.
    const approved = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
      itemId: "manual:loop-1", action: "approve", actor: owner, reason: "方案 OK，批准发布",
      collaborationOwners: ["owner@local"], now: NOW + 3000,
    });
    assert.equal(approved.idempotent, false);
    assert.equal(approved.item.status, "approved");
    assert.equal(approved.item.decisionAction, "approve");
    assert.equal(approved.item.decisionActor, "owner@local");
    assert.equal(approved.item.decisionReason, "方案 OK，批准发布");
    assert.equal(approved.item.decisionAt, NOW + 3000);
    assert.equal(approved.item.agentMessageId, approved.agentMessageId);
    assert.equal(approved.narrative.eventId, "attention:manual:loop-1:approve");
    assert.equal(approved.narrative.inserted, true);
    assert.equal(approved.topicSync.ok, true);
    assert.ok(sink.appended.some((a) => a.eventId === "attention:manual:loop-1:approve"));

    // Repeat approve is idempotent: same decision, no second action/message/event.
    const approvedAgain = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
      itemId: "manual:loop-1", action: "approve", actor: owner, reason: "重复批准",
      collaborationOwners: ["owner@local"], now: NOW + 3500,
    });
    assert.equal(approvedAgain.idempotent, true);
    assert.equal(approvedAgain.action.actor, "owner@local");
    assert.equal((await attention.listActions({ itemId: "manual:loop-1" })).length, 2);
    narrativeEvents = await narrative.listEvents("work:attention:manual:loop-1");
    assert.equal(narrativeEvents.filter((e) => e.eventId === "attention:manual:loop-1:approve").length, 1);
    assert.equal(narrativeEvents.filter((e) => e.kind === "attention_approved").length, 1);
    messages = agent.listAll({ limit: 100 });
    assert.equal(messages.length, 2, "approve notice + assign notice; repeat produced none");
    const approveMsg = messages.find((m) => m.title.includes("批准"));
    assert.ok(approveMsg);
    assert.equal(approveMsg.state, "resolved");
    assert.match(approveMsg.body, /方案 OK，批准发布/);
    assert.match(approveMsg.body, /owner@local/);

    // Conflicting reject on an approved item is a 409-style conflict.
    await assert.rejects(
      () => decideAttentionItem({
        store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
        itemId: "manual:loop-1", action: "reject", actor: owner, reason: "反悔",
        collaborationOwners: ["owner@local"], now: NOW + 4000,
      }),
      (err) => err.code === "COLLAB_ATTENTION_ALREADY_DECIDED",
    );

    // Reject another item; narrative + topic + agent_messages get the reject event.
    await createManualAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, actor: owner, profile, now: NOW + 5000,
      item: { itemId: "manual:loop-2", title: "临时下线请求", owner: "owner@local" },
    });
    const rejected = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
      itemId: "manual:loop-2", action: "reject", actor: owner, reason: "无回滚预案，暂不下线",
      collaborationOwners: ["owner@local"], now: NOW + 6000,
    });
    assert.equal(rejected.item.status, "rejected");
    assert.equal(rejected.narrative.eventId, "attention:manual:loop-2:reject");
    const events2 = await narrative.listEvents("work:attention:manual:loop-2");
    assert.ok(events2.some((e) => e.kind === "attention_rejected" && e.severity === "warn"));
    assert.ok(sink.appended.some((a) => a.eventId === "attention:manual:loop-2:reject"));
    const rejectMsg = agent.listAll({ limit: 100 }).find((m) => m.title.includes("拒绝"));
    assert.ok(rejectMsg);
    assert.match(rejectMsg.body, /无回滚预案，暂不下线/);

    // Topic sync persisted on the narrative + events marked synced.
    const nar = await narrative.getNarrative("work:attention:manual:loop-1");
    assert.equal(nar.topicRoomId, sink.ensureTopic({ narrativeId: nar.narrativeId, title: nar.title }).room.id);
    assert.ok(["linked", "synced"].includes(nar.topicSyncState), `topicSyncState=${nar.topicSyncState}`);
    const unsynced = await narrative.listUnsyncedEvents("work:attention:manual:loop-1");
    assert.equal(unsynced.length, 0);

    // Metrics reflect decisions + pending.
    const metrics = await attention.getMetrics({ now: NOW + 7000, profile });
    assert.equal(metrics.attention_queue_pending_count, 0);
    assert.equal(metrics.actions_total, 3, "assign+approve on loop-1 + reject on loop-2 = 3 actions");
  } finally {
    await closeStores(stores);
  }
});

test("source writebacks: standard revision approval, Goal resume, fleet alert resolve, Tide landing record", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const stores = await freshStores();
  const { attention, narrative, goals, standards, agent } = stores;
  const sink = makeSink();
  try {
    const profile = resolveAttentionProfile({});
    const owner = { id: "owner@local", email: "owner@local" };
    const bob = { id: "bob@example.com", email: "bob@example.com" };

    // ── standard revision source
    await refreshStandardsCatalog({ store: standards, narrativeStore: narrative, descriptors: [stdDescriptor("spec:attention-source", "spec-owner", "# 源标准\nv1\n")], now: NOW - 10_000 });
    const rev = await standards.createRevision({ standardId: "spec:attention-source", content: "# 源标准\nv2 增加拍板约束\n", submittedBy: "spec-owner", reason: "增加拍板约束", now: NOW - 9000, narrativeStore: narrative });

    // ── Goal decision source
    await declareGoal({ store: goals, contract: goalContract("goal-attn-source"), now: NOW - 8000 });
    await pauseGoal({ store: goals, goalId: "goal-attn-source", note: "预算耗尽，等待拍板继续", now: NOW - 7000 });

    // ── fleet escalation source
    const alert = fleetAlert(NOW - 6000);
    agent.insert(alert);

    // ── tide landing source
    const changes = [{ change_id: "tide-attn-source", phase: "landing", intent: "# 落地来源回写\n等待批准落地", updated_at: NOW - 5000 }];

    const collected = await collectAttentionSources({ goalStore: goals, changes, standardsStore: standards, agentMessageStore: agent, now: NOW });
    assert.deepEqual(collected.sources, { goal: 1, tide: 1, fleet: 1, standard: 1, adm: 0 });
    const sync = await attention.syncDerivedItems({ items: collected.items, profile, now: NOW });
    assert.equal(sync.created, 4);

    const byKind = Object.fromEntries((await attention.listItems({ status: "pending", limit: 50 })).map((it) => [it.kind, it]));

    // Unauthorized actor cannot approve the standard revision (source stays active v1).
    await assert.rejects(
      () => decideAttentionItem({
        store: attention, narrativeStore: narrative, topicSink: sink, standardsStore: standards,
        itemId: byKind.standard_revision.itemId, action: "approve", actor: bob, reason: "无权限",
        collaborationOwners: ["owner@local"], now: NOW + 1000,
      }),
      (err) => err.code === "COLLAB_ATTENTION_FORBIDDEN",
    );
    assert.equal((await standards.getStandard("spec:attention-source")).activeVersion, stdDescriptor("spec:attention-source", "spec-owner", "# 源标准\nv1\n").version);

    // Local collaboration owner approves the standard revision → source active version switches.
    const stdDecided = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, standardsStore: standards, agentMessageStore: agent,
      itemId: byKind.standard_revision.itemId, action: "approve", actor: owner, reason: "符合长期协作约束",
      collaborationOwners: ["owner@local"], now: NOW + 2000,
    });
    assert.equal(stdDecided.item.status, "approved");
    assert.equal(stdDecided.sourceResult.type, "standard_revision");
    assert.equal(stdDecided.sourceResult.decision, "approved");
    const updatedStandard = await standards.getStandard("spec:attention-source");
    assert.equal(updatedStandard.activeVersion, rev.proposedVersion);
    const updatedRev = (await standards.listRevisions({ standardId: "spec:attention-source", limit: 10 })).find((r) => r.revisionId === rev.revisionId);
    assert.equal(updatedRev.status, "approved");
    assert.equal(updatedRev.decidedBy, "owner@local");
    const stdNarEvents = await narrative.listEvents("standard:spec:attention-source");
    assert.ok(stdNarEvents.some((e) => e.kind === "standard_revision_approved"));
    assert.ok(stdNarEvents.some((e) => e.kind === "attention_approved"));
    assert.ok(stdDecided.topicSync?.ok);

    // Goal approve → real resumeGoal flips paused → active and clears decision.
    const goalDecided = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, goalStore: goals, agentMessageStore: agent,
      itemId: byKind.goal_decision.itemId, action: "approve", actor: owner, reason: "继续推进",
      collaborationOwners: ["owner@local"], now: NOW + 3000,
    });
    assert.equal(goalDecided.item.status, "approved");
    assert.equal(goalDecided.sourceResult.type, "goal_decision");
    assert.equal(goalDecided.sourceResult.resumed, true);
    const goal = await goals.getGoal("goal-attn-source");
    assert.equal(goal.status, "active");
    assert.equal(goal.decision, null);
    const goalNarEvents = await narrative.listEvents("goal:goal-attn-source");
    assert.ok(goalNarEvents.some((e) => e.kind === "attention_approved"));

    // Fleet reject → source alert itself is resolved, linked and reused (no extra notice).
    const messagesBefore = agent.listAll({ limit: 200 }).length;
    const fleetDecided = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
      itemId: byKind.fleet_escalation.itemId, action: "reject", actor: owner, reason: "不采纳，改走人工修复",
      collaborationOwners: ["owner@local"], now: NOW + 4000,
    });
    assert.equal(fleetDecided.item.status, "rejected");
    assert.equal(fleetDecided.sourceResult.type, "fleet_escalation");
    assert.equal(fleetDecided.sourceResult.sourceResolved, true);
    assert.equal(fleetDecided.agentMessageId, alert.id);
    assert.equal(fleetDecided.item.agentMessageId, alert.id);
    const resolvedAlert = agent.getById(alert.id);
    assert.equal(resolvedAlert.state, "resolved");
    assert.match(resolvedAlert.resolution ?? "", /不采纳，改走人工修复/);
    assert.equal(agent.listAll({ limit: 200 }).length, messagesBefore, "fleet reject reuses and resolves its source alert instead of adding a notice");
    const fleetNarEvents = await narrative.listEvents("fleet:tide-watch");
    assert.ok(fleetNarEvents.some((e) => e.kind === "attention_rejected" && e.refs.includes(`agent_message:${alert.id}`)));

    // Tide landing approval records the decision in narrative + agent_messages; source ledger untouched.
    const tideDecided = await decideAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, agentMessageStore: agent,
      itemId: byKind.tide_landing_approval.itemId, action: "approve", actor: owner, reason: "验证通过，同意落地",
      collaborationOwners: ["owner@local"], now: NOW + 5000,
    });
    assert.equal(tideDecided.item.status, "approved");
    assert.equal(tideDecided.sourceResult.type, "tide_landing_approval");
    assert.equal(changes[0].phase, "landing", "collector does not mutate the Tide ledger in this test");
    const tideNarEvents = await narrative.listEvents("change:tide-attn-source");
    assert.ok(tideNarEvents.some((e) => e.kind === "attention_approved" && e.actor === "owner@local"));
    assert.ok(tideDecided.agentMessageId);
    const tideMsg = agent.getById(tideDecided.agentMessageId);
    assert.equal(tideMsg.state, "resolved");
    assert.ok(tideMsg.refs.includes(`attention:${byKind.tide_landing_approval.itemId}`));

    // All four closed; metrics show 4 decisions and no pending items.
    const metrics = await attention.getMetrics({ now: NOW + 6000, profile });
    assert.equal(metrics.attention_queue_pending_count, 0);
    assert.equal(metrics.decisions_total, 4);
    assert.equal(metrics.overdue_decision_rate, null);
    assert.equal(metrics.pending_decision_age_p95_hours, null);
  } finally {
    await closeStores(stores);
  }
});

test("SLA timeout escalation: effective profile record, idempotent repeat, narrative event + metrics", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const stores = await freshStores();
  const { attention, narrative } = stores;
  const sink = makeSink();
  try {
    const customProfile = resolveAttentionProfile({
      profile: { profileId: "fin-ops", version: "v3", slaMsByKind: { manual_request: 60_000, fleet_escalation: 30_000 } },
    });
    assert.equal(customProfile.profileId, "fin-ops");
    assert.equal(customProfile.profileFallback, false);

    const created = await createManualAttentionItem({
      store: attention,
      narrativeStore: narrative,
      topicSink: sink,
      actor: { id: "owner@local", email: "owner@local" },
      profile: customProfile,
      now: NOW - 10 * 60_000,
      item: { itemId: "manual:overdue-1", title: "超时未拍板的人工请求", owner: "owner@local", priority: "high" },
    });
    assert.equal(created.item.profileId, "fin-ops");
    assert.equal(created.item.profileVersion, "v3");
    assert.equal(created.item.profileFallback, false);
    assert.equal(created.item.slaMs, 60_000);
    assert.equal(created.item.deadlineAt, NOW - 10 * 60_000 + 60_000);

    const first = await scanAttentionEscalations({ store: attention, narrativeStore: narrative, topicSink: sink, profile: customProfile, now: NOW });
    assert.equal(first.overdue, 1);
    assert.equal(first.escalated, 1);
    assert.equal(first.alreadyEscalated, 0);
    assert.deepEqual(first.errors, []);
    const escalations = await attention.listEscalations({ itemId: "manual:overdue-1" });
    assert.equal(escalations.length, 1);
    assert.equal(escalations[0].escalationId, "esc:manual:overdue-1:1");
    assert.equal(escalations[0].profileId, "fin-ops");
    assert.equal(escalations[0].profileVersion, "v3");
    assert.equal(escalations[0].slaMs, 60_000);
    assert.equal(escalations[0].deadlineAt, NOW - 10 * 60_000 + 60_000);
    assert.ok(escalations[0].overdueMs >= 60_000);
    assert.equal(escalations[0].escalatedTo, "owner@local");
    const item = await attention.getItem("manual:overdue-1");
    assert.equal(item.escalationLevel, 1);
    assert.equal(item.escalatedAt, NOW);
    assert.equal(item.escalatedTo, "owner@local");
    const events = await narrative.listEvents("work:attention:manual:overdue-1");
    const escalatedEvents = events.filter((e) => e.eventId === "attention:manual:overdue-1:escalated:1");
    assert.equal(escalatedEvents.length, 1);
    assert.equal(escalatedEvents[0].kind, "attention_escalated");
    assert.equal(escalatedEvents[0].severity, "warn");
    assert.match(escalatedEvents[0].body, /fin-ops@v3/);
    assert.match(escalatedEvents[0].body, /SLA 1 分钟/);
    assert.ok(sink.appended.some((a) => a.eventId === "attention:manual:overdue-1:escalated:1"));

    // Repeat scan: no second escalation row, no second narrative event.
    const second = await scanAttentionEscalations({ store: attention, narrativeStore: narrative, topicSink: sink, profile: customProfile, now: NOW + 5000 });
    assert.equal(second.overdue, 1);
    assert.equal(second.escalated, 0);
    assert.equal(second.alreadyEscalated, 1);
    assert.equal((await attention.listEscalations({ itemId: "manual:overdue-1" })).length, 1);
    assert.equal((await narrative.listEvents("work:attention:manual:overdue-1")).filter((e) => e.kind === "attention_escalated").length, 1);

    // Metrics expose overdue pending + escalation count and null p95 decision latency (no decisions yet).
    const metrics = await attention.getMetrics({ now: NOW + 5000, profile: customProfile });
    assert.equal(metrics.attention_queue_pending_count, 1);
    assert.equal(metrics.overdue_pending_count, 1);
    assert.equal(metrics.overdue_decision_rate, 1);
    assert.equal(metrics.escalated_total, 1);
    assert.equal(metrics.decisions_total, 0);
    assert.equal(metrics.decision_latency_p95_hours, null);
    assert.equal(metrics.profileId, "fin-ops");
    assert.equal(metrics.profileVersion, "v3");

    // A non-overdue second item is unaffected by a subsequent scan.
    const fresh = await createManualAttentionItem({
      store: attention, narrativeStore: narrative, topicSink: sink, actor: { id: "owner@local" }, profile: customProfile, now: NOW + 6000,
      item: { itemId: "manual:fresh-1", title: "仍在 SLA 内", owner: "owner@local" },
    });
    assert.equal(fresh.item.deadlineAt, NOW + 6000 + 60_000);
    const third = await scanAttentionEscalations({ store: attention, narrativeStore: narrative, topicSink: sink, profile: customProfile, now: NOW + 7000 });
    assert.equal(third.overdue, 1);
    assert.equal(third.escalated, 0);
    assert.equal(third.alreadyEscalated, 1);
  } finally {
    await closeStores(stores);
  }
});

test("adm.resource_plan: submit → PG attention item → approve writes one resolved agent_messages decision (idempotent repeat)", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const stores = await freshStores();
  const { attention, narrative, agent } = stores;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "adm-attn-pg-"));
  try {
    const submitted = submitResourcePlan({
      root,
      env: {},
      now: NOW,
      plan: {
        schema: "resource-plan/1",
        planId: "adm-plan-pg",
        title: "PG 资源计划",
        dataset: { rows: 1500, minRequiredRows: 1000 },
        estimate: { gpuMinutes: 600 },
        cap: { gpuMinutes: 720 },
        gate: { minScore: 0.8 },
        owner: "owner@local",
      },
    });
    assert.equal(submitted.plan.status, "pending_approval");

    const profile = resolveAttentionProfile({});
    const synced = await syncAdmPlanAttention({ store: attention, root, env: {}, profile, now: NOW });
    assert.equal(synced.items.length, 1);
    const item = await attention.getItem("adm:plan:adm-plan-pg");
    assert.equal(item.kind, "adm.resource_plan");
    assert.equal(item.status, "pending");
    assert.equal(item.sourceRef, "adm:resource-plan:adm-plan-pg");
    assert.equal(item.owner, "owner@local");
    assert.ok(item.deadlineAt > NOW);
    assert.equal(item.metadata.planId, "adm-plan-pg");

    const admPlanStore = createAdmResourcePlanStore({ root, env: {} });
    const first = await decideAttentionItem({
      store: attention,
      narrativeStore: narrative,
      topicSink: makeSink(),
      agentMessageStore: agent,
      admPlanStore,
      itemId: "adm:plan:adm-plan-pg",
      action: "approve",
      actor: { id: "owner@local", email: "owner@local" },
      reason: "同意预算",
      now: NOW + 1000,
    });
    assert.equal(first.idempotent, false);
    assert.equal(first.sourceResult.type, "adm.resource_plan");
    assert.equal(first.sourceResult.planStatus, "approved");
    assert.equal(first.item.status, "approved");
    assert.ok(first.agentMessageId);

    const msg = agent.getById(first.agentMessageId);
    assert.equal(msg.state, "resolved");

    // Repeated approve: idempotent, same decision message, one ledger decision.
    const second = await decideAttentionItem({
      store: attention,
      narrativeStore: narrative,
      agentMessageStore: agent,
      admPlanStore,
      itemId: "adm:plan:adm-plan-pg",
      action: "approve",
      actor: { id: "owner@local", email: "owner@local" },
      now: NOW + 2000,
    });
    assert.equal(second.idempotent, true);
    assert.equal(second.agentMessageId, first.agentMessageId);

    const planRow = await attention.getItem("adm:plan:adm-plan-pg");
    assert.equal(planRow.status, "approved");
    const planFile = JSON.parse(fs.readFileSync(path.join(root, "adm", "plans", "adm-plan-pg.json"), "utf8"));
    assert.equal(planFile.status, "approved");
    assert.equal(planFile.decisions.length, 1);

    const related = agent
      .listAll({ states: null, limit: 100 })
      .filter((m) => String(m.dedupeKey ?? "").includes("adm:plan:adm-plan-pg"));
    assert.equal(related.length, 1, "exactly one decision message written");
    assert.equal(related[0].state, "resolved");

    const events = await narrative.listEvents("work:attention:adm:plan:adm-plan-pg");
    assert.ok(events.some((e) => e.kind === "attention_approved"));
  } finally {
    await closeStores(stores);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
