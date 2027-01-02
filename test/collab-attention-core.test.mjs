// Pure tests for the unified attention queue core (collab-attention/1):
// normalization + SLA profile defaults/override, stable itemId dedupe,
// urgency/wait ordering, permission split (owner / collaboration owner / RBAC),
// action + event ids, and metrics null-vs-zero semantics.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ATTENTION_KINDS,
  COLLAB_ATTENTION_SCHEMA,
  DEFAULT_ATTENTION_SLA_MS,
  CollabAttentionError,
  attentionActionId,
  attentionEventId,
  attentionUrgencyScore,
  computeAttentionMetrics,
  dedupeAttentionItems,
  normalizeAttentionItem,
  resolveAttentionPermission,
  resolveAttentionProfile,
  sortAttentionItems,
} from "../lib/collab-attention.js";
import {
  attentionItemsFromAdmResourcePlans,
  attentionItemsFromChanges,
  attentionItemsFromFleetMessages,
  attentionItemsFromGoals,
  attentionItemsFromRevisions,
  collectAttentionSources,
} from "../lib/collab-attention-sources.js";

const NOW = 1_820_000_000_000;

test("normalizeAttentionItem: canonical fields + default SLA deadline", () => {
  const item = normalizeAttentionItem({
    itemId: "manual:1",
    kind: "manual_request",
    title: "确认上线窗口",
    summary: "周五晚 10 点",
    owner: "owner@local",
    createdAt: NOW,
    metadata: { a: 1 },
  }, { now: NOW });
  assert.equal(item.schema, COLLAB_ATTENTION_SCHEMA);
  assert.equal(item.kindLabel, "人工请求");
  assert.equal(item.narrativeId, "work:attention:manual:1");
  assert.equal(item.deadlineAt, NOW + DEFAULT_ATTENTION_SLA_MS.manual_request);
  assert.equal(item.slaMs, DEFAULT_ATTENTION_SLA_MS.manual_request);
  assert.equal(item.profileId, "system-default");
  assert.equal(item.profileVersion, "v1");
  assert.equal(item.profileFallback, true);
  assert.equal(item.sourceLink, "/work-narratives?narrative=work%3Aattention%3Amanual%3A1");
  assert.deepEqual(item.metadata, { a: 1 });
  assert.throws(() => normalizeAttentionItem({ title: "x", kind: "manual_request" }), (err) => err.code === "COLLAB_ATTENTION_INVALID");
  assert.throws(() => normalizeAttentionItem({ itemId: "x", title: "x", kind: "nope" }), (err) => err.code === "COLLAB_ATTENTION_INVALID");
});

test("resolveAttentionProfile: default fallback, custom override + env JSON, invalid rejected", () => {
  const def = resolveAttentionProfile({ env: {} });
  assert.equal(def.profileId, "system-default");
  assert.equal(def.profileFallback, true);
  assert.equal(def.slaMsByKind.goal_decision, DEFAULT_ATTENTION_SLA_MS.goal_decision);

  const custom = resolveAttentionProfile({
    profile: { profileId: "fin-ops", version: "v2", slaMsByKind: { fleet_escalation: 60000 } },
  });
  assert.equal(custom.profileId, "fin-ops");
  assert.equal(custom.profileVersion, "v2");
  assert.equal(custom.profileFallback, false);
  assert.equal(custom.slaMsByKind.fleet_escalation, 60000);
  assert.equal(custom.slaMsByKind.tide_landing_approval, DEFAULT_ATTENTION_SLA_MS.tide_landing_approval);

  const fromEnv = resolveAttentionProfile({ env: { FACET_ATTENTION_SLA_JSON: JSON.stringify({ id: "env-p", sla: { standard_revision: 120000 } }) } });
  assert.equal(fromEnv.profileId, "env-p");
  assert.equal(fromEnv.slaMsByKind.standard_revision, 120000);

  assert.throws(() => resolveAttentionProfile({ profile: { profileId: "bad", sla: { manual_request: -5 } } }), CollabAttentionError);
  assert.throws(() => resolveAttentionProfile({ env: { FACET_ATTENTION_SLA_JSON: "{not-json" } }), CollabAttentionError);
});

test("source collectors map all 6 kinds with stable ids and source refs", async () => {
  const goals = [{
    goalId: "long-term-collaboration-v1",
    status: "paused",
    updatedAt: NOW,
    decision: { action: "paused", reason: "budget_exhausted", at: new Date(NOW - 3600_000).toISOString(), title: "长期协作", summary: "预算耗尽等待拍板", note: "继续/停止" },
  }];
  const changes = [
    { change_id: "facet-attention-queue", phase: "landing", intent: "---\nschema: x\n---\n# 统一拍板队列\n把待拍板项集中展示", updated_at: NOW - 1000 },
    { change_id: "archived-one", phase: "archived", intent: "# 不应出现" },
  ];
  const messages = [
    { id: "amsg_1", fromKind: "agent", fromId: "facet-steward-team/tide-watch", toKind: "agent", toId: "facet-steward-team/steward", form: "alert", state: "open", title: "tide-watch 需要拍板", body: "CI 连续红", refs: ["duty:tide-watch"], priority: "high", dedupeKey: "steward-duty:tide-watch:fp1", createdAt: NOW - 5000, dueAt: NOW - 1000 },
    { id: "amsg_2", form: "notice", state: "open", title: "普通知会" },
    { id: "amsg_3", form: "alert", state: "resolved", title: "已解决", refs: ["duty:tide-watch"] },
  ];
  const revisions = [
    { revisionId: "rev:1", standardId: "spec:collab-standards", status: "proposed", baseVersion: "sha256:aaa", proposedVersion: "sha256:bbb", title: "标准修订", submittedBy: "spec-owner", submittedAt: new Date(NOW - 2000).toISOString(), reason: "补条款" },
    { revisionId: "rev:0", standardId: "spec:collab-standards", status: "approved" },
  ];
  const goalItems = attentionItemsFromGoals(goals);
  const tideItems = attentionItemsFromChanges(changes);
  const fleetItems = attentionItemsFromFleetMessages(messages);
  const stdItems = attentionItemsFromRevisions(revisions, new Map([["spec:collab-standards", { id: "spec:collab-standards", owner: "spec-owner", title: "标准目录" }]]));
  assert.equal(goalItems.length, 1);
  assert.equal(tideItems.length, 1);
  assert.equal(fleetItems.length, 1);
  assert.equal(stdItems.length, 1);
  assert.equal(goalItems[0].kind, "goal_decision");
  assert.equal(goalItems[0].narrativeId, "goal:long-term-collaboration-v1");
  assert.match(goalItems[0].itemId, /^goal:long-term-collaboration-v1:decision:budget_exhausted:/);
  assert.equal(tideItems[0].itemId, "tide:facet-attention-queue:landing");
  assert.equal(tideItems[0].narrativeId, "change:facet-attention-queue");
  assert.match(tideItems[0].summary, /统一拍板队列/);
  assert.equal(fleetItems[0].itemId, "fleet:amsg_1");
  assert.equal(fleetItems[0].narrativeId, "fleet:tide-watch");
  assert.equal(fleetItems[0].deadlineAt, NOW - 1000);
  assert.equal(fleetItems[0].metadata.duty, "tide-watch");
  assert.equal(stdItems[0].itemId, "standard:spec:collab-standards:revision:rev:1");
  assert.equal(stdItems[0].owner, "spec-owner");
  assert.equal(stdItems[0].narrativeId, "standard:spec:collab-standards");

  const admPlans = [{
    planId: "adm-plan-demo",
    title: "ADM 重训",
    status: "pending_approval",
    owner: "owner@local",
    priority: "high",
    dataset: { rows: 1200, minRequiredRows: 1000 },
    estimate: { gpuMinutes: 600 },
    cap: { gpuMinutes: 720 },
    gate: { minScore: 0.8 },
    submittedAt: new Date(NOW - 3000).toISOString(),
    updatedAt: new Date(NOW - 3000).toISOString(),
    deadlineAt: new Date(NOW + 86_400_000).toISOString(),
    digest: "sha256:abc",
  }, { planId: "adm-plan-approved", status: "approved" }];
  const admItems = attentionItemsFromAdmResourcePlans(admPlans);
  assert.equal(admItems.length, 1);
  assert.equal(admItems[0].kind, "adm.resource_plan");
  assert.equal(admItems[0].itemId, "adm:plan:adm-plan-demo");
  assert.equal(admItems[0].sourceRef, "adm:resource-plan:adm-plan-demo");
  assert.equal(admItems[0].owner, "owner@local");
  assert.equal(admItems[0].deadlineAt, NOW + 86_400_000);
  assert.equal(admItems[0].metadata.planId, "adm-plan-demo");
  assert.equal(admItems[0].metadata.capGpuMinutes, 720);

  const manual = normalizeAttentionItem({ itemId: "manual:1", kind: "manual_request", title: "人工请求", createdAt: NOW }, { now: NOW });
  const actionApproval = normalizeAttentionItem({
    itemId: "action_approval:1",
    kind: "action_approval",
    title: "动作审批",
    createdAt: NOW,
    metadata: { action: "release.apply", resource: "service:facet@production" },
  }, { now: NOW });
  const all = dedupeAttentionItems([...goalItems, ...tideItems, ...fleetItems, ...stdItems, ...admItems, manual, actionApproval, { ...manual, title: "人工请求 v2" }]);
  assert.equal(all.length, 7);
  assert.equal(new Set(all.map((it) => it.kind)).size, ATTENTION_KINDS.length);
  assert.equal(all.find((it) => it.itemId === "manual:1").title, "人工请求 v2", "dedupe keeps the last item per stable itemId");

  const collected = await collectAttentionSources({
    goalStore: { async listGoals() { return goals; } },
    changes,
    agentMessageStore: { listAll() { return messages; } },
    standardsStore: {
      async listRevisions() { return revisions; },
      async listStandards() { return [{ id: "spec:collab-standards", owner: "spec-owner", title: "标准目录" }]; },
    },
    admPlanStore: { async listResourcePlans() { return admPlans; } },
    now: NOW,
  });
  assert.deepEqual(collected.sources, { goal: 1, tide: 1, fleet: 1, standard: 1, adm: 1 });
  assert.equal(collected.items.length, 5);
  assert.deepEqual(collected.errors, []);

  const partial = await collectAttentionSources({
    goalStore: { async listGoals() { throw new Error("goal db down"); } },
    changes: () => Promise.reject(new Error("tide db down")),
    now: NOW,
  });
  assert.equal(partial.items.length, 0);
  assert.deepEqual(partial.errors.map((e) => e.source).sort(), ["goal", "tide"]);
});

test("sortAttentionItems: overdue first, then priority, then deadline/createdAt/itemId", () => {
  const make = (itemId, { priority = "normal", createdAt = NOW, deadlineAt = NOW + 10_000, status = "pending" } = {}) =>
    normalizeAttentionItem({ itemId, kind: "manual_request", title: itemId, priority, createdAt, deadlineAt, status }, { now: NOW });
  const overdueLow = make("a", { priority: "low", createdAt: NOW - 50_000, deadlineAt: NOW - 1000 });
  const highWaiting = make("b", { priority: "high", createdAt: NOW - 5000, deadlineAt: NOW + 5000 });
  const normalOld = make("c", { priority: "normal", createdAt: NOW - 40_000, deadlineAt: NOW + 4000 });
  const terminal = make("d", { priority: "urgent", status: "approved", deadlineAt: NOW - 9000 });
  assert.ok(attentionUrgencyScore(overdueLow, NOW) > attentionUrgencyScore(highWaiting, NOW));
  const sorted = sortAttentionItems([normalOld, terminal, highWaiting, overdueLow], NOW);
  assert.deepEqual(sorted.map((i) => i.itemId), ["a", "b", "c", "d"]);
});

test("resolveAttentionPermission distinguishes actionable vs read-only", () => {
  const item = normalizeAttentionItem({
    itemId: "tide:change-1:landing",
    kind: "tide_landing_approval",
    title: "落地审批",
    owner: "alice@example.com",
    createdAt: NOW,
  }, { now: NOW });
  const owner = resolveAttentionPermission({ item, actor: { id: "alice@example.com" }, collaborationOwners: ["owner@local"] });
  assert.equal(owner.actionable, true);
  assert.equal(owner.reason, "owner");
  const collab = resolveAttentionPermission({ item, actor: { id: "owner@local" }, collaborationOwners: ["owner@local"] });
  assert.equal(collab.actionable, true);
  assert.equal(collab.reason, "collaboration_owner");
  const denied = resolveAttentionPermission({ item, actor: { id: "bob@example.com" }, collaborationOwners: ["owner@local"] });
  assert.equal(denied.actionable, false);
  assert.equal(denied.verdict, "default-deny");
  assert.equal(denied.canApprove, false);
  const allowed = resolveAttentionPermission({
    item,
    actor: { id: "bob@example.com" },
    collaborationOwners: ["owner@local"],
    policies: [{ id: "bob-approve", principal: { kind: "user", id: "bob@example.com" }, resource: "attention:tide:change-1:landing", actions: ["update"], effect: "allow", mode: "enforce" }],
  });
  assert.equal(allowed.actionable, true);
  assert.equal(allowed.policyId, "bob-approve");
  const terminal = resolveAttentionPermission({ item: { ...item, status: "approved" }, actor: { id: "alice@example.com" }, collaborationOwners: ["owner@local"] });
  assert.equal(terminal.actionable, false);
  assert.equal(terminal.reason, "item_not_pending");
  const anon = resolveAttentionPermission({ item, actor: null, collaborationOwners: ["owner@local"] });
  assert.equal(anon.actionable, false);
  assert.equal(anon.reason, "actor_required");
  const std = normalizeAttentionItem({
    itemId: "standard:spec:x:revision:rev:1",
    kind: "standard_revision",
    title: "标准修订",
    createdAt: NOW,
    metadata: { standardId: "spec:x", revisionId: "rev:1" },
  }, { now: NOW });
  const stdAllowed = resolveAttentionPermission({
    item: std,
    actor: { id: "bob@example.com" },
    collaborationOwners: [],
    policies: [{ id: "std", principal: { kind: "user", id: "bob@example.com" }, resource: "standard:spec:x", actions: ["update"], effect: "allow", mode: "enforce" }],
  });
  assert.equal(stdAllowed.actionable, true);
  assert.equal(stdAllowed.resource, "standard:spec:x");
});

test("attentionActionId/eventId stability and metrics null-vs-zero", () => {
  assert.equal(attentionActionId("manual:1", "approve"), "manual:1:approve");
  assert.equal(attentionActionId("manual:1", "assign", "bob"), "manual:1:assign:bob");
  assert.equal(attentionEventId("manual:1", "reject"), "attention:manual:1:reject");
  assert.throws(() => attentionActionId("manual:1", "assign", ""), CollabAttentionError);
  assert.throws(() => attentionActionId("manual:1", "bogus"), CollabAttentionError);

  const pendingItem = normalizeAttentionItem({ itemId: "manual:a", kind: "manual_request", title: "A", createdAt: NOW - 10 * 3600_000, deadlineAt: NOW - 3600_000 }, { now: NOW });
  const okItem = normalizeAttentionItem({ itemId: "manual:b", kind: "manual_request", title: "B", createdAt: NOW - 2 * 3600_000, deadlineAt: NOW + 3600_000 }, { now: NOW });
  const doneItem = normalizeAttentionItem({ itemId: "manual:c", kind: "manual_request", title: "C", createdAt: NOW - 5 * 3600_000, status: "approved" }, { now: NOW });
  const actions = [
    { actionId: "manual:c:approve", itemId: "manual:c", action: "approve", actor: "owner@local", createdAt: NOW - 3 * 3600_000 },
    { actionId: "manual:a:assign:bob", itemId: "manual:a", action: "assign", actor: "owner@local", createdAt: NOW - 3600_000 },
  ];
  const m = computeAttentionMetrics({ items: [pendingItem, okItem, doneItem], actions, escalations: [], now: NOW, profile: resolveAttentionProfile({}) });
  assert.equal(m.attention_queue_pending_count, 2);
  assert.equal(m.overdue_pending_count, 1);
  assert.equal(m.decisions_total, 1);
  assert.equal(m.decision_latency_p95_hours, 2);
  assert.equal(m.pending_decision_age_p95_hours, 10);
  assert.equal(m.overdue_decision_rate, 0.5);
  assert.equal(m.actions_total, 2);
  assert.equal(m.byKind.manual_request, 2);

  const empty = computeAttentionMetrics({ items: [], actions: [], escalations: [], now: NOW });
  assert.equal(empty.attention_queue_pending_count, 0);
  assert.equal(empty.pending_decision_age_p95_hours, null);
  assert.equal(empty.decision_latency_p95_hours, null);
  assert.equal(empty.overdue_decision_rate, null);
});
