// Acceptance tests for us-adm-resource-plan-approval (packet pkt-058):
// 训练资源计划：预估 → 人批 → 封顶 → 对账
//
//   ac-adm-plan-approval  resource-plan/1 校验（dataset ≥ minRequiredRows、
//                         estimate、cap=estimate×1.2、gate）→ 提交 draft→
//                         pending_approval；attention queue 出现 kind=
//                         adm.resource_plan 的待批项（sourceRef/owner/deadline）；
//                         未批不产生执行；重复批准幂等只出一条决策并写
//                         agent_messages resolve
//   ac-adm-run-cap        已批准 plan 执行 facet adm train --plan …，GPU 分钟到
//                         cap 100% → 强停 over_budget 并发告警；结束后 actual vs
//                         estimate 写回对账，偏差 >20% 产出 estimate 修订草稿
//
// Everything runs against the real CLI entry (admMain), the real resource-plan
// ledger on disk and the real decideAttentionItem orchestrator; only the PG
// attention/agent_messages stores are replaced by faithful in-memory fakes so
// the test runs with zero third-party dependencies.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { admMain } from "../facet/cli/adm-commands.mjs";
import {
  ADM_ALERT_SCHEMA,
  ADM_PLAN_AUDIT_SCHEMA,
  ADM_RESOURCE_PLAN_ATTENTION_KIND,
  ADM_RESOURCE_PLAN_SCHEMA,
  createAdmResourcePlanStore,
  decideResourcePlan,
  listResourcePlans,
  normalizeResourcePlan,
  readAdmAlerts,
  readAdmPlanAudit,
  readResourcePlan,
  runAdmTrain,
  submitResourcePlan,
} from "../lib/adm-resource-plan.js";
import { collectAttentionSources, attentionItemsFromAdmResourcePlans } from "../lib/collab-attention-sources.js";
import { normalizeAttentionItem } from "../lib/collab-attention.js";

const T0 = Date.parse("2026-12-29T02:00:00.000Z");

function mkRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "adm-resource-plan-"));
}

function basePlan(overrides = {}) {
  return {
    schema: "resource-plan/1",
    planId: "adm-plan-retrain",
    title: "ADM 重训计划",
    dataset: { rows: 1200, minRequiredRows: 1000 },
    estimate: { gpuMinutes: 600 },
    cap: { gpuMinutes: 720 },
    gate: { minScore: 0.8, maxDrop: 0.05 },
    owner: "owner@local",
    priority: "high",
    ...overrides,
  };
}

async function runAdm(argv, deps = {}) {
  const logs = [];
  const errors = [];
  const code = await admMain(argv, {
    env: {},
    log: (line) => logs.push(line),
    logError: (line) => errors.push(line),
    ...deps,
  });
  const parse = (lines) => (lines.length ? JSON.parse(lines.join("\n")) : null);
  return { code, out: parse(logs), err: parse(errors), logs, errors };
}

function writePlanFile(root, name, plan) {
  const file = path.join(root, name);
  fs.writeFileSync(file, JSON.stringify(plan, null, 2));
  return file;
}

// ── Faithful in-memory attention + agent_messages stores (no PG needed) ─────

function createMemoryAttentionStore() {
  const items = new Map();
  const actions = new Map();
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  return {
    items,
    actions,
    async getItem(itemId) {
      return clone(items.get(itemId) ?? null);
    },
    async getAction(actionId) {
      return clone(actions.get(actionId) ?? null);
    },
    async recordAction({ actionId, itemId, action, actor, target = null, reason = null, agentMessageId = null, metadata = {}, now = Date.now() }) {
      if (actions.has(actionId)) return { created: false, action: clone(actions.get(actionId)) };
      const record = { actionId, itemId, action, actor, target, reason, agentMessageId, metadata, createdAt: now };
      actions.set(actionId, record);
      return { created: true, action: clone(record) };
    },
    async deleteAction(actionId) {
      actions.delete(actionId);
    },
    async applyItemAction({ itemId, action, actor, reason = null, assignee = null, agentMessageId = null, now = Date.now() }) {
      const current = items.get(itemId);
      if (!current) throw Object.assign(new Error(`attention item 不存在：${itemId}`), { code: "COLLAB_ATTENTION_NOT_FOUND" });
      if (current.status !== "pending") {
        throw Object.assign(new Error(`attention item ${itemId} 已处于 ${current.status}`), { code: "COLLAB_ATTENTION_ALREADY_DECIDED" });
      }
      if (action === "assign") {
        current.assignee = assignee;
        current.updatedAt = now;
        items.set(itemId, current);
        return clone(current);
      }
      current.status = action === "approve" ? "approved" : "rejected";
      current.decisionAction = action;
      current.decisionActor = actor;
      current.decisionAt = now;
      current.decisionReason = reason;
      if (agentMessageId) current.agentMessageId = agentMessageId;
      current.updatedAt = now;
      items.set(itemId, current);
      return clone(current);
    },
    async syncDerivedItems({ items: incoming = [], profile = null, now = Date.now(), sourceKinds = null } = {}) {
      const byId = new Map();
      for (const raw of incoming) {
        if (!raw) continue;
        const normalized = normalizeAttentionItem(raw, { profile, now });
        byId.set(normalized.itemId, normalized);
      }
      let created = 0;
      let updated = 0;
      let unchanged = 0;
      let skippedTerminal = 0;
      let cancelled = 0;
      for (const next of byId.values()) {
        const current = items.get(next.itemId);
        if (!current) {
          items.set(next.itemId, clone(next));
          created += 1;
          continue;
        }
        if (current.status !== "pending") {
          skippedTerminal += 1;
          continue;
        }
        const merged = { ...current, ...next, status: "pending" };
        if (JSON.stringify(current) === JSON.stringify(merged)) {
          unchanged += 1;
        } else {
          items.set(next.itemId, clone(merged));
          updated += 1;
        }
      }
      const kinds = new Set(Array.isArray(sourceKinds) ? sourceKinds : []);
      for (const current of items.values()) {
        if (current.status !== "pending") continue;
        if (!kinds.has(current.kind) || byId.has(current.itemId)) continue;
        current.status = "cancelled";
        current.decisionAction = "source_resolved";
        current.updatedAt = now;
        cancelled += 1;
      }
      return { scanned: byId.size, created, updated, unchanged, skippedTerminal, cancelled };
    },
    async listItems({ status = null, kind = null } = {}) {
      return [...items.values()]
        .filter((it) => (status ? it.status === status : true) && (kind ? it.kind === kind : true))
        .map(clone);
    },
    async close() {},
  };
}

function createMemoryAgentMessageStore() {
  const rows = new Map();
  return {
    rows,
    insert(envelope) {
      if (envelope.dedupeKey) {
        for (const row of rows.values()) {
          if (row.dedupeKey === envelope.dedupeKey && row.state !== "resolved") {
            return { created: false, message: { ...row } };
          }
        }
      }
      const row = { ...envelope, state: envelope.state ?? "open" };
      rows.set(row.id, row);
      return { created: true, message: { ...row } };
    },
    getById(id) {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    transition(id, next, opts = {}) {
      const row = rows.get(id);
      if (!row) throw new Error(`agent message 不存在：${id}`);
      if (row.state === "resolved") {
        throw Object.assign(new Error("illegal_transition"), { code: "illegal_transition" });
      }
      row.state = next;
      row.resolvedAt = opts.now ?? null;
      row.resolvedBy = opts.by ?? null;
      row.resolution = opts.note ?? null;
      return { ...row };
    },
  };
}

function makeDeps(extra = {}) {
  return {
    env: {},
    attentionStore: createMemoryAttentionStore(),
    agentMessageStore: createMemoryAgentMessageStore(),
    narrativeStore: null,
    ...extra,
  };
}

// ── 1. Pure resource-plan/1 validation ──────────────────────────────────────

test("resource-plan/1 validation: minRequiredRows, cap=estimate×1.2, gate, owner", () => {
  const normalized = normalizeResourcePlan(basePlan());
  assert.equal(normalized.schema, ADM_RESOURCE_PLAN_SCHEMA);
  assert.equal(normalized.status, "draft");
  assert.equal(normalized.estimate.gpuMinutes, 600);
  assert.equal(normalized.cap.gpuMinutes, 720);
  assert.match(normalized.digest, /^sha256:[0-9a-f]{64}$/);

  // cap omitted → derived as estimate × 1.2
  const noCap = basePlan();
  delete noCap.cap;
  assert.equal(normalizeResourcePlan(noCap).cap.gpuMinutes, 720);

  // dataset below minRequiredRows → rejected with named code
  assert.throws(
    () => normalizeResourcePlan(basePlan({ dataset: { rows: 999, minRequiredRows: 1000 } })),
    (err) => err.code === "ADM_PLAN_DATASET_INSUFFICIENT",
  );
  // cap not equal to estimate × 1.2 → rejected
  assert.throws(
    () => normalizeResourcePlan(basePlan({ cap: { gpuMinutes: 800 } })),
    (err) => err.code === "ADM_PLAN_CAP_INVALID" && err.details.expectedCapGpuMinutes === 720,
  );
  // gate must be a non-empty object
  assert.throws(
    () => normalizeResourcePlan(basePlan({ gate: {} })),
    (err) => err.code === "ADM_PLAN_INVALID",
  );
  // owner required
  const noOwner = basePlan();
  delete noOwner.owner;
  assert.throws(() => normalizeResourcePlan(noOwner), (err) => err.code === "ADM_PLAN_OWNER_REQUIRED");
  // non-draft status cannot be submitted
  assert.throws(
    () => normalizeResourcePlan(basePlan({ status: "approved" })),
    (err) => err.code === "ADM_PLAN_INVALID",
  );
});

// ── 2. ac-adm-plan-approval ─────────────────────────────────────────────────

test("ac-adm-plan-approval: submit → pending_approval + attention item; unapproved no execution; repeated approve idempotent with one decision + agent_messages resolve", async () => {
  const root = mkRoot();
  const deps = makeDeps();
  const planFile = writePlanFile(root, "resource-plan.json", basePlan());

  // Submit
  const submitted = await runAdm([
    "plan", "submit",
    "--file", planFile,
    "--root", root,
    "--now", new Date(T0).toISOString(),
    "--json",
  ], deps);
  assert.equal(submitted.code, 0, JSON.stringify(submitted.err));
  assert.equal(submitted.out.ok, true);
  assert.equal(submitted.out.planId, "adm-plan-retrain");
  assert.equal(submitted.out.status, "pending_approval");
  assert.equal(submitted.out.plan.status, "pending_approval");
  assert.equal(submitted.out.plan.submittedAt, new Date(T0).toISOString());
  assert.equal(submitted.out.attention.queued, true);
  assert.equal(submitted.out.attention.itemId, "adm:plan:adm-plan-retrain");

  // On-disk ledger moved draft → pending_approval (audit records the transition)
  const onDisk = readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" });
  assert.equal(onDisk.status, "pending_approval");
  assert.equal(onDisk.cap.gpuMinutes, 720);
  const audit = readAdmPlanAudit({ root, env: {} });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].schema, ADM_PLAN_AUDIT_SCHEMA);
  assert.equal(audit[0].action, "submit");
  assert.equal(audit[0].status, "pending_approval");

  // Attention queue shows a pending kind=adm.resource_plan item with sourceRef/owner/deadline
  const pendingItems = await deps.attentionStore.listItems({ status: "pending", kind: ADM_RESOURCE_PLAN_ATTENTION_KIND });
  assert.equal(pendingItems.length, 1);
  const item = pendingItems[0];
  assert.equal(item.kind, "adm.resource_plan");
  assert.equal(item.kindLabel, "ADM 训练资源计划");
  assert.equal(item.itemId, "adm:plan:adm-plan-retrain");
  assert.equal(item.status, "pending");
  assert.equal(item.sourceRef, "adm:resource-plan:adm-plan-retrain");
  assert.equal(item.owner, "owner@local");
  assert.equal(typeof item.deadlineAt, "number");
  assert.equal(item.deadlineAt, T0 + 24 * 3600_000);
  assert.equal(item.metadata.planId, "adm-plan-retrain");
  assert.equal(item.metadata.capGpuMinutes, 720);
  assert.equal(item.metadata.estimateGpuMinutes, 600);

  // The generic collector wired with the file ledger derives the same item.
  const collected = await collectAttentionSources({
    admPlanStore: createAdmResourcePlanStore({ root, env: {} }),
    now: T0 + 1000,
  });
  assert.equal(collected.sources.adm, 1);
  assert.equal(collected.errors.length, 0);
  assert.equal(collected.items.length, 1);
  assert.equal(collected.items[0].itemId, "adm:plan:adm-plan-retrain");
  assert.equal(collected.items[0].sourceRef, "adm:resource-plan:adm-plan-retrain");
  assert.equal(collected.items[0].owner, "owner@local");
  assert.ok(collected.items[0].deadlineAt > T0);

  // Unapproved plan produces NO execution
  const unapproved = await runAdm([
    "train",
    "--plan", "adm-plan-retrain",
    "--root", root,
    "--gpu-minutes", "300",
    "--now", new Date(T0 + 5000).toISOString(),
    "--json",
  ], deps);
  assert.notEqual(unapproved.code, 0);
  assert.equal(unapproved.err.error.code, "ADM_PLAN_NOT_APPROVED");
  const stillPending = readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" });
  assert.equal(stillPending.status, "pending_approval");
  assert.equal(stillPending.runs.length, 0);
  assert.equal(stillPending.lastReconciliation ?? null, null);
  assert.equal(readAdmAlerts({ root, env: {} }).length, 0);

  // First approval through the unified attention orchestrator
  const approved = await runAdm([
    "plan", "approve",
    "--id", "adm-plan-retrain",
    "--actor", "owner@local",
    "--reason", "同意这笔 GPU 预算",
    "--root", root,
    "--now", new Date(T0 + 10_000).toISOString(),
    "--json",
  ], deps);
  assert.equal(approved.code, 0, JSON.stringify(approved.err));
  assert.equal(approved.out.ok, true);
  assert.equal(approved.out.idempotent, false);
  assert.equal(approved.out.action, "approve");
  assert.equal(approved.out.sourceResult.type, "adm.resource_plan");
  assert.equal(approved.out.sourceResult.planStatus, "approved");
  assert.equal(approved.out.item.status, "approved");
  assert.equal(approved.out.plan.status, "approved");
  assert.equal(approved.out.plan.decisions.length, 1);
  assert.equal(approved.out.plan.decisions[0].action, "approve");
  assert.equal(approved.out.plan.decisions[0].actor, "owner@local");
  assert.ok(approved.out.agentMessageId, "approval writes one decision message");

  // agent_messages carries exactly one resolved decision for this approval
  const messagesAfterApprove = [...deps.agentMessageStore.rows.values()];
  assert.equal(messagesAfterApprove.length, 1);
  assert.equal(messagesAfterApprove[0].state, "resolved");
  assert.equal(messagesAfterApprove[0].id, approved.out.agentMessageId);
  assert.equal(deps.attentionStore.actions.size, 1);

  // Repeated approve is idempotent: no second decision, no second agent message
  const again = await runAdm([
    "plan", "approve",
    "--id", "adm-plan-retrain",
    "--actor", "owner@local",
    "--reason", "同意这笔 GPU 预算",
    "--root", root,
    "--now", new Date(T0 + 20_000).toISOString(),
    "--json",
  ], deps);
  assert.equal(again.code, 0, JSON.stringify(again.err));
  assert.equal(again.out.idempotent, true);
  assert.equal(again.out.agentMessageId, approved.out.agentMessageId);
  assert.equal(deps.agentMessageStore.rows.size, 1);
  assert.equal(deps.attentionStore.actions.size, 1);
  const afterRepeat = readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" });
  assert.equal(afterRepeat.status, "approved");
  assert.equal(afterRepeat.decisions.length, 1);
  const decideCalls = readAdmPlanAudit({ root, env: {} }).filter((e) => e.action === "approve");
  assert.equal(decideCalls.length, 1, "audit records the decision exactly once");

  // Re-submitting the same plan after decision is a state conflict (never resets)
  const resubmit = await runAdm([
    "plan", "submit",
    "--file", planFile,
    "--root", root,
    "--now", new Date(T0 + 30_000).toISOString(),
    "--json",
  ], deps);
  assert.notEqual(resubmit.code, 0);
  assert.equal(resubmit.err.error.code, "ADM_PLAN_STATE_CONFLICT");
  assert.equal(readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" }).status, "approved");
});

// ── 3. ac-adm-run-cap ───────────────────────────────────────────────────────

test("ac-adm-run-cap: approved train stops at 100% cap as over_budget + alert; reconciliation written back; >20% deviation mints estimate revision draft", async () => {
  const root = mkRoot();
  const deps = makeDeps();

  async function submitAndApprove(plan, nowOffset, depsOverride = deps) {
    const file = writePlanFile(root, `${plan.planId}.plan.json`, plan);
    const sub = await runAdm([
      "plan", "submit", "--file", file, "--root", root,
      "--now", new Date(T0 + nowOffset).toISOString(), "--json",
    ], depsOverride);
    assert.equal(sub.code, 0, JSON.stringify(sub.err));
    const approve = await runAdm([
      "plan", "approve", "--id", plan.planId, "--actor", "owner@local",
      "--root", root, "--now", new Date(T0 + nowOffset + 1000).toISOString(), "--json",
    ], depsOverride);
    assert.equal(approve.code, 0, JSON.stringify(approve.err));
    assert.equal(approve.out.plan.status, "approved");
  }

  // (a) GPU minutes reach/exceed cap 720 (100% = 720): force stop over_budget → alert
  //     actual 780 vs estimate 600 = 30% deviation > 20% → estimate revision draft
  await submitAndApprove(basePlan(), 0);
  const over = await runAdm([
    "train", "--plan", "adm-plan-retrain", "--root", root,
    "--gpu-minutes", "780",
    "--now", new Date(T0 + 60_000).toISOString(), "--json",
  ], deps);
  assert.equal(over.code, 0, JSON.stringify(over.err));
  assert.equal(over.out.ok, true);
  assert.equal(over.out.status, "over_budget");
  assert.equal(over.out.run.status, "over_budget");
  assert.equal(over.out.run.stoppedReason, "over_budget");
  assert.equal(over.out.run.capGpuMinutes, 720);
  assert.equal(over.out.run.actualGpuMinutes, 780);

  // alert emitted (file + payload)
  assert.ok(over.out.alert);
  assert.equal(over.out.alert.schema, ADM_ALERT_SCHEMA);
  assert.equal(over.out.alert.kind, "adm.train.over_budget");
  assert.equal(over.out.alert.planId, "adm-plan-retrain");
  assert.equal(over.out.alert.capGpuMinutes, 720);
  assert.equal(over.out.alert.actualGpuMinutes, 780);
  const alerts = readAdmAlerts({ root, env: {} });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].alertId, over.out.alert.alertId);
  assert.equal(alerts[0].severity, "high");
  assert.equal(alerts[0].state, "open");

  // reconciliation written back: actual vs estimate with deviation > 20%
  const rec = over.out.reconciliation;
  assert.equal(rec.planId, "adm-plan-retrain");
  assert.equal(rec.estimateGpuMinutes, 600);
  assert.equal(rec.capGpuMinutes, 720);
  assert.equal(rec.actualGpuMinutes, 780);
  assert.equal(rec.deltaGpuMinutes, 180);
  assert.equal(rec.deviationRatio, 0.3);
  assert.equal(rec.threshold, 0.2);
  assert.equal(rec.exceedsTolerance, true);
  const planAfterOver = readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" });
  assert.equal(planAfterOver.status, "over_budget");
  assert.equal(planAfterOver.runs.length, 1);
  assert.deepEqual(planAfterOver.lastReconciliation, rec);
  assert.equal(planAfterOver.estimateRevisionDraft.planId, "adm-plan-retrain-rev-1");

  // estimate revision draft on disk: resource-plan/1 draft, revised estimate + cap=estimate×1.2
  const draft = over.out.revisionDraft;
  assert.ok(draft);
  assert.equal(draft.planId, "adm-plan-retrain-rev-1");
  assert.equal(draft.revisionOf, "adm-plan-retrain");
  const draftFile = path.join(root, "adm", "plans", "adm-plan-retrain-rev-1.json");
  assert.equal(fs.existsSync(draftFile), true);
  const draftPlan = JSON.parse(fs.readFileSync(draftFile, "utf8"));
  assert.equal(draftPlan.schema, ADM_RESOURCE_PLAN_SCHEMA);
  assert.equal(draftPlan.status, "draft");
  assert.equal(draftPlan.revisionOf, "adm-plan-retrain");
  assert.equal(draftPlan.estimate.gpuMinutes, 780);
  assert.equal(draftPlan.cap.gpuMinutes, 936);
  assert.deepEqual(draftPlan.dataset, { rows: 1200, minRequiredRows: 1000 });
  assert.deepEqual(draftPlan.gate, { minScore: 0.8, maxDrop: 0.05 });
  assert.equal(draftPlan.owner, "owner@local");
  assert.equal(draftPlan.decisions.length, 0);
  assert.equal(draftPlan.runs.length, 0);

  // the revision draft is NOT auto-approved and NOT in the attention queue
  const draftsInQueue = await deps.attentionStore.listItems({ status: "pending", kind: ADM_RESOURCE_PLAN_ATTENTION_KIND });
  assert.equal(draftsInQueue.length, 0);
  const draftTrain = await runAdm([
    "train", "--plan", "adm-plan-retrain-rev-1", "--root", root,
    "--gpu-minutes", "700", "--json",
  ], deps);
  assert.notEqual(draftTrain.code, 0);
  assert.equal(draftTrain.err.error.code, "ADM_PLAN_NOT_APPROVED");

  // (b) hitting cap exactly at 100% (600/500) → over_budget; deviation = 20% (not > 20%) → no draft
  await submitAndApprove(basePlan({
    planId: "adm-plan-exact",
    estimate: { gpuMinutes: 500 },
    cap: { gpuMinutes: 600 },
  }), 120_000);
  const exact = await runAdm([
    "train", "--plan", "adm-plan-exact", "--root", root,
    "--gpu-minutes", "600",
    "--now", new Date(T0 + 200_000).toISOString(), "--json",
  ], deps);
  assert.equal(exact.code, 0, JSON.stringify(exact.err));
  assert.equal(exact.out.status, "over_budget");
  assert.ok(exact.out.alert);
  assert.equal(exact.out.reconciliation.actualGpuMinutes, 600);
  assert.equal(exact.out.reconciliation.capGpuMinutes, 600);
  assert.equal(exact.out.reconciliation.deviationRatio, 0.2);
  assert.equal(exact.out.reconciliation.exceedsTolerance, false);
  assert.equal(exact.out.revisionDraft, null);
  assert.equal(fs.existsSync(path.join(root, "adm", "plans", "adm-plan-exact-rev-1.json")), false);
  assert.equal(readAdmAlerts({ root, env: {} }).length, 2);

  // (c) normal completion below cap with small deviation → completed, no alert, no draft
  await submitAndApprove(basePlan({
    planId: "adm-plan-ok",
    estimate: { gpuMinutes: 1000 },
    cap: { gpuMinutes: 1200 },
  }), 240_000);
  // --plan also accepts the resource-plan/1 file path; the ledger row stays authoritative
  const ok = await runAdm([
    "train", "--plan", path.join(root, "adm-plan-ok.plan.json"), "--root", root,
    "--gpu-minutes", "1050",
    "--now", new Date(T0 + 300_000).toISOString(), "--json",
  ], deps);
  assert.equal(ok.code, 0, JSON.stringify(ok.err));
  assert.equal(ok.out.status, "completed");
  assert.equal(ok.out.run.status, "completed");
  assert.equal(ok.out.run.stoppedReason, null);
  assert.equal(ok.out.alert, null);
  assert.equal(ok.out.reconciliation.actualGpuMinutes, 1050);
  assert.equal(ok.out.reconciliation.deviationRatio, 0.05);
  assert.equal(ok.out.reconciliation.exceedsTolerance, false);
  assert.equal(ok.out.revisionDraft, null);
  const okPlan = readResourcePlan({ root, env: {}, planId: "adm-plan-ok" });
  assert.equal(okPlan.status, "completed");
  assert.equal(okPlan.lastReconciliation.actualGpuMinutes, 1050);
  assert.equal(readAdmAlerts({ root, env: {} }).length, 2);
});

// ── 4. Reject path + idempotent submit + ledger-level idempotency ───────────

test("reject path blocks training; conflicting decision rejected; submit is idempotent while pending", async () => {
  const root = mkRoot();
  const deps = makeDeps();
  const plan = basePlan({ planId: "adm-plan-reject" });
  const file = writePlanFile(root, "reject.plan.json", plan);

  const first = await runAdm([
    "plan", "submit", "--file", file, "--root", root,
    "--now", new Date(T0).toISOString(), "--json",
  ], deps);
  assert.equal(first.code, 0);
  assert.equal(first.out.created, true);
  // same body resubmitted while pending → deduped, no second attention item, no duplicate audit
  const second = await runAdm([
    "plan", "submit", "--file", file, "--root", root,
    "--now", new Date(T0 + 1000).toISOString(), "--json",
  ], deps);
  assert.equal(second.code, 0);
  assert.equal(second.out.created, false);
  assert.equal(second.out.deduped, true);
  assert.equal((await deps.attentionStore.listItems({ kind: ADM_RESOURCE_PLAN_ATTENTION_KIND })).length, 1);
  assert.equal(readAdmPlanAudit({ root, env: {} }).filter((e) => e.action === "submit").length, 1);

  const rejected = await runAdm([
    "plan", "reject", "--id", "adm-plan-reject", "--actor", "owner@local",
    "--reason", "预算不足", "--root", root,
    "--now", new Date(T0 + 2000).toISOString(), "--json",
  ], deps);
  assert.equal(rejected.code, 0, JSON.stringify(rejected.err));
  assert.equal(rejected.out.plan.status, "rejected");
  assert.equal(rejected.out.sourceResult.planStatus, "rejected");
  assert.equal(rejected.out.item.status, "rejected");

  // repeat reject → idempotent (still one agent message, one decision)
  const again = await runAdm([
    "plan", "reject", "--id", "adm-plan-reject", "--actor", "owner@local",
    "--root", root, "--now", new Date(T0 + 3000).toISOString(), "--json",
  ], deps);
  assert.equal(again.code, 0);
  assert.equal(again.out.idempotent, true);
  assert.equal(deps.agentMessageStore.rows.size, 1);
  assert.equal(readResourcePlan({ root, env: {}, planId: "adm-plan-reject" }).decisions.length, 1);

  // conflicting approve after reject → conflict error, plan stays rejected
  const conflict = await runAdm([
    "plan", "approve", "--id", "adm-plan-reject", "--actor", "owner@local",
    "--root", root, "--now", new Date(T0 + 4000).toISOString(), "--json",
  ], deps);
  assert.notEqual(conflict.code, 0);
  assert.equal(conflict.err.error.code, "COLLAB_ATTENTION_ALREADY_DECIDED");
  assert.equal(readResourcePlan({ root, env: {}, planId: "adm-plan-reject" }).status, "rejected");

  // rejected plan cannot train
  const train = await runAdm([
    "train", "--plan", "adm-plan-reject", "--root", root,
    "--gpu-minutes", "100", "--json",
  ], deps);
  assert.notEqual(train.code, 0);
  assert.equal(train.err.error.code, "ADM_PLAN_NOT_APPROVED");
});

// ── 5. Ledger-level idempotency + meter stop with injected trainer ──────────

test("decideResourcePlan is idempotent on the ledger; injected trainer meter halts further consumption at cap", async () => {
  const root = mkRoot();
  const plan = basePlan({ planId: "adm-plan-ledger" });
  const submitted = submitResourcePlan({ root, env: {}, plan, now: T0 });
  assert.equal(submitted.plan.status, "pending_approval");

  // draft (unsubmitted) decisions are refused
  const draft = normalizeResourcePlan(basePlan({ planId: "adm-plan-draft-only" }));
  assert.equal(draft.status, "draft");
  assert.throws(
    () => decideResourcePlan({ root, env: {}, planId: "adm-plan-draft-only", action: "approve", actor: "owner@local", now: T0 }),
    (err) => err.code === "ADM_PLAN_NOT_FOUND",
  );

  const d1 = decideResourcePlan({ root, env: {}, planId: "adm-plan-ledger", action: "approve", actor: "owner@local", reason: "ok", now: T0 + 1000 });
  assert.equal(d1.idempotent, false);
  assert.equal(d1.plan.status, "approved");
  assert.equal(d1.plan.decisions.length, 1);
  const auditCount = readAdmPlanAudit({ root, env: {} }).filter((e) => e.action === "approve").length;

  const d2 = decideResourcePlan({ root, env: {}, planId: "adm-plan-ledger", action: "approve", actor: "someone-else@local", now: T0 + 2000 });
  assert.equal(d2.idempotent, true);
  assert.equal(d2.decision.decisionId, d1.decision.decisionId);
  assert.equal(readResourcePlan({ root, env: {}, planId: "adm-plan-ledger" }).decisions.length, 1);
  assert.equal(readAdmPlanAudit({ root, env: {} }).filter((e) => e.action === "approve").length, auditCount);
  assert.throws(
    () => decideResourcePlan({ root, env: {}, planId: "adm-plan-ledger", action: "reject", actor: "owner@local", now: T0 + 3000 }),
    (err) => err.code === "ADM_PLAN_ALREADY_DECIDED",
  );

  // Injected trainer reports GPU minutes in steps; contract says reaching cap
  // halts and any further consume() is refused (no extra usage recorded).
  const result = await runAdmTrain({
    root,
    env: {},
    plan: "adm-plan-ledger",
    trainer: ({ meter }) => {
      assert.equal(meter.consume(600), true, "600 < cap 720 keeps running");
      assert.equal(meter.consume(150), false, "750 >= cap 720 halts as over_budget");
      assert.equal(meter.consume(100), false, "halted meter refuses further consumption");
      return { stopped: true };
    },
    now: T0 + 4000,
  });
  assert.equal(result.status, "over_budget");
  assert.equal(result.simulated, false);
  assert.equal(result.run.actualGpuMinutes, 750);
  assert.equal(result.reconciliation.deviationRatio, 0.25);
  assert.ok(result.revisionDraft);
  assert.equal(result.revisionDraft.planId, "adm-plan-ledger-rev-1");
  assert.equal(result.alert.kind, "adm.train.over_budget");
  assert.equal(listResourcePlans({ root, env: {}, status: "draft" }).length, 1);
});

test("attention item projection ignores non-pending plans and preserves deadline/owner/sourceRef", () => {
  const items = attentionItemsFromAdmResourcePlans([
    { planId: "p1", status: "draft", owner: "o", dataset: {}, estimate: {}, cap: {}, gate: {} },
    { planId: "p2", status: "approved", owner: "o" },
    { planId: "p3", title: "T", status: "pending_approval", owner: "owner@local", priority: "urgent", dataset: { rows: 10, minRequiredRows: 8 }, estimate: { gpuMinutes: 50 }, cap: { gpuMinutes: 60 }, gate: { minScore: 0.9 }, submittedAt: "2026-12-29T00:00:00.000Z", deadlineAt: "2026-12-29T06:00:00.000Z" },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].itemId, "adm:plan:p3");
  assert.equal(items[0].kind, "adm.resource_plan");
  assert.equal(items[0].owner, "owner@local");
  assert.equal(items[0].priority, "urgent");
  assert.equal(items[0].sourceRef, "adm:resource-plan:p3");
  assert.equal(items[0].deadlineAt, Date.parse("2026-12-29T06:00:00.000Z"));
  assert.equal(items[0].metadata.planId, "p3");
  assert.equal(items[0].metadata.capGpuMinutes, 60);
});