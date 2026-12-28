#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// ability-decision-model 故事 us-adm-resource-plan-approval 场景判据
// （openspec: facet-adm-resource-plan-approval-evidence）。
//
// 证据对象是真实 CLI 入口（facet/cli/adm-commands.mjs 的 admMain → `facet adm plan …` /
// `facet adm train --plan …`）、真实 resource-plan/1 磁盘账本（<root>/adm/plans/*.json、
// plan-audit.jsonl、alerts.jsonl）与真实统一 attention 拍板编排器（decideAttentionItem）；
// 仅 attention / agent_messages 的 PG 存储以同契约内存替身注入（与 test/adm-resource-plan.test.mjs
// 一致，真实 PG 路径由 test/collab-attention-pg.test.mjs 的 adm.resource_plan 用例单独覆盖）：
//   ac-adm-plan-approval  resource-plan/1 校验（dataset 达到 minRequiredRows、estimate、
//                         cap=estimate×1.2、gate）→ 提交 draft→pending_approval；
//                         attention queue 出现 kind=adm.resource_plan 的待批项（带
//                         sourceRef / owner / deadline）；未批不产生执行；重复批准
//                         幂等只出一条决策并写 agent_messages resolve
//   ac-adm-run-cap        已批准 plan 执行 facet adm train --plan …，GPU 分钟到 cap 的
//                         100% → 被强停为 over_budget 并发告警；结束后 actual vs
//                         estimate 写回对账，偏差 >20% 产出 estimate 修订草稿
//
// 用法：node scripts/test-adm-resource-plan.mjs --story us-adm-resource-plan-approval --scenario <id> | --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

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
  normalizeResourcePlan,
  readAdmAlerts,
  readAdmPlanAudit,
  readResourcePlan,
  runAdmTrain,
  submitResourcePlan,
} from "../lib/adm-resource-plan.js";
import { collectAttentionSources } from "../lib/collab-attention-sources.js";
import { normalizeAttentionItem } from "../lib/collab-attention.js";

const STORY = "us-adm-resource-plan-approval";
const SCENARIOS = ["ac-adm-plan-approval", "ac-adm-run-cap"];
const T0 = Date.parse("2026-12-29T02:00:00.000Z");
const DAY_MS = 24 * 3600_000;

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.log(`usage: node scripts/test-adm-resource-plan.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
  process.exit(0);
}
if (!all && story !== STORY) {
  console.error(`unknown story '${story}' (expected ${STORY})`);
  process.exit(2);
}
if (!all && !SCENARIOS.includes(scenario)) {
  console.error(`unknown scenario '${scenario}' (expected ${SCENARIOS.join("|")})`);
  process.exit(2);
}

function mkRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "adm-resource-plan-evidence-"));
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

function writePlanFile(root, name, plan) {
  const file = path.join(root, name);
  fs.writeFileSync(file, JSON.stringify(plan, null, 2));
  return file;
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

// ── Faithful in-memory attention + agent_messages stores (same contract as PG) ─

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
    async deleteAction(actionId) {
      actions.delete(actionId);
    },
    async recordAction({ actionId, itemId, action, actor, target = null, reason = null, agentMessageId = null, metadata = {}, now = Date.now() }) {
      if (actions.has(actionId)) return { created: false, action: clone(actions.get(actionId)) };
      const record = { actionId, itemId, action, actor, target, reason, agentMessageId, metadata, createdAt: now };
      actions.set(actionId, record);
      return { created: true, action: clone(record) };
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

function makeDeps() {
  return {
    env: {},
    attentionStore: createMemoryAttentionStore(),
    agentMessageStore: createMemoryAgentMessageStore(),
    narrativeStore: null,
  };
}

async function submitAndApprove(root, deps, plan, nowOffset) {
  const file = writePlanFile(root, `${plan.planId}.plan.json`, plan);
  const submitted = await runAdm([
    "plan", "submit", "--file", file, "--root", root,
    "--now", new Date(T0 + nowOffset).toISOString(), "--json",
  ], deps);
  assert.equal(submitted.code, 0, `submit failed: ${JSON.stringify(submitted.err)}`);
  assert.equal(submitted.out.status, "pending_approval");
  const approved = await runAdm([
    "plan", "approve", "--id", plan.planId, "--actor", "owner@local",
    "--root", root, "--now", new Date(T0 + nowOffset + 1000).toISOString(), "--json",
  ], deps);
  assert.equal(approved.code, 0, `approve failed: ${JSON.stringify(approved.err)}`);
  assert.equal(approved.out.plan.status, "approved");
  return { submitted, approved };
}

// ── ac-adm-plan-approval ────────────────────────────────────────────────────

async function scenarioPlanApproval() {
  const root = mkRoot();
  const deps = makeDeps();

  // Given: a valid resource-plan/1 (dataset >= minRequiredRows, estimate, cap = estimate×1.2, gate)
  const normalized = normalizeResourcePlan(basePlan());
  assert.equal(normalized.schema, ADM_RESOURCE_PLAN_SCHEMA);
  assert.equal(normalized.status, "draft", "submitted body starts as draft");
  assert.equal(normalized.dataset.rows, 1200);
  assert.equal(normalized.dataset.minRequiredRows, 1000);
  assert.equal(normalized.estimate.gpuMinutes, 600);
  assert.equal(normalized.cap.gpuMinutes, 720, "cap = estimate × 1.2");
  assert.deepEqual(normalized.gate, { minScore: 0.8, maxDrop: 0.05 });
  assert.match(normalized.digest, /^sha256:[0-9a-f]{64}$/);

  // Rejections that prove the plan contract is enforced at submit time
  assert.throws(
    () => normalizeResourcePlan(basePlan({ dataset: { rows: 999, minRequiredRows: 1000 } })),
    (err) => err.code === "ADM_PLAN_DATASET_INSUFFICIENT",
    "dataset below minRequiredRows must be rejected",
  );
  assert.throws(
    () => normalizeResourcePlan(basePlan({ cap: { gpuMinutes: 800 } })),
    (err) => err.code === "ADM_PLAN_CAP_INVALID",
    "cap != estimate × 1.2 must be rejected",
  );
  assert.throws(
    () => normalizeResourcePlan(basePlan({ gate: {} })),
    (err) => err.code === "ADM_PLAN_INVALID",
    "empty gate must be rejected",
  );

  // When: submit via the real CLI handler (facet adm plan submit --file …)
  const planFile = writePlanFile(root, "resource-plan.json", basePlan());
  const submitted = await runAdm([
    "plan", "submit", "--file", planFile, "--root", root,
    "--now", new Date(T0).toISOString(), "--json",
  ], deps);
  assert.equal(submitted.code, 0, JSON.stringify(submitted.err));
  assert.equal(submitted.out.ok, true);
  assert.equal(submitted.out.planId, "adm-plan-retrain");
  assert.equal(submitted.out.status, "pending_approval");
  assert.equal(submitted.out.plan.status, "pending_approval");
  assert.equal(submitted.out.plan.submittedAt, new Date(T0).toISOString());
  assert.equal(submitted.out.attention.queued, true);
  assert.equal(submitted.out.attention.itemId, "adm:plan:adm-plan-retrain");

  // Then: on-disk ledger moved draft → pending_approval, audit records the transition
  const onDisk = readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" });
  assert.equal(onDisk.status, "pending_approval");
  assert.equal(onDisk.cap.gpuMinutes, 720);
  const audit = readAdmPlanAudit({ root, env: {} });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].schema, ADM_PLAN_AUDIT_SCHEMA);
  assert.equal(audit[0].action, "submit");
  assert.equal(audit[0].status, "pending_approval");

  // Then: attention queue has one pending kind=adm.resource_plan item with sourceRef/owner/deadline
  const pendingItems = await deps.attentionStore.listItems({ status: "pending", kind: ADM_RESOURCE_PLAN_ATTENTION_KIND });
  assert.equal(pendingItems.length, 1);
  const item = pendingItems[0];
  assert.equal(item.kind, "adm.resource_plan");
  assert.equal(item.itemId, "adm:plan:adm-plan-retrain");
  assert.equal(item.status, "pending");
  assert.equal(item.sourceRef, "adm:resource-plan:adm-plan-retrain");
  assert.equal(item.owner, "owner@local");
  assert.equal(item.deadlineAt, T0 + DAY_MS);
  assert.equal(item.metadata.planId, "adm-plan-retrain");
  assert.equal(item.metadata.estimateGpuMinutes, 600);
  assert.equal(item.metadata.capGpuMinutes, 720);

  // The generic collector wired to the real file ledger derives the same item
  const collected = await collectAttentionSources({
    admPlanStore: createAdmResourcePlanStore({ root, env: {} }),
    now: T0 + 1000,
  });
  assert.equal(collected.sources.adm, 1);
  assert.equal(collected.errors.length, 0);
  assert.equal(collected.items[0].itemId, "adm:plan:adm-plan-retrain");
  assert.equal(collected.items[0].sourceRef, "adm:resource-plan:adm-plan-retrain");
  assert.equal(collected.items[0].owner, "owner@local");
  assert.ok(collected.items[0].deadlineAt > T0);

  // Then: unapproved plan produces NO execution (no run / alert / reconciliation)
  const unapproved = await runAdm([
    "train", "--plan", "adm-plan-retrain", "--root", root,
    "--gpu-minutes", "300", "--now", new Date(T0 + 5000).toISOString(), "--json",
  ], deps);
  assert.notEqual(unapproved.code, 0, "unapproved train must fail");
  assert.equal(unapproved.err.error.code, "ADM_PLAN_NOT_APPROVED");
  const stillPending = readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" });
  assert.equal(stillPending.status, "pending_approval");
  assert.equal(stillPending.runs.length, 0);
  assert.equal(stillPending.lastReconciliation ?? null, null);
  assert.equal(readAdmAlerts({ root, env: {} }).length, 0);

  // Then: approval through the unified attention orchestrator writes one decision + resolved agent_messages
  const approved = await runAdm([
    "plan", "approve", "--id", "adm-plan-retrain", "--actor", "owner@local",
    "--reason", "同意这笔 GPU 预算", "--root", root,
    "--now", new Date(T0 + 10_000).toISOString(), "--json",
  ], deps);
  assert.equal(approved.code, 0, JSON.stringify(approved.err));
  assert.equal(approved.out.ok, true);
  assert.equal(approved.out.idempotent, false);
  assert.equal(approved.out.sourceResult.type, "adm.resource_plan");
  assert.equal(approved.out.sourceResult.planStatus, "approved");
  assert.equal(approved.out.item.status, "approved");
  assert.equal(approved.out.plan.status, "approved");
  assert.equal(approved.out.plan.decisions.length, 1);
  assert.equal(approved.out.plan.decisions[0].action, "approve");
  assert.equal(approved.out.plan.decisions[0].actor, "owner@local");
  assert.ok(approved.out.agentMessageId, "approval writes one decision message");

  const messagesAfterApprove = [...deps.agentMessageStore.rows.values()];
  assert.equal(messagesAfterApprove.length, 1);
  assert.equal(messagesAfterApprove[0].state, "resolved");
  assert.equal(messagesAfterApprove[0].id, approved.out.agentMessageId);
  assert.equal(deps.attentionStore.actions.size, 1);

  // Then: repeating approve is idempotent — one decision, one agent message, one action, one audit row
  const again = await runAdm([
    "plan", "approve", "--id", "adm-plan-retrain", "--actor", "owner@local",
    "--reason", "同意这笔 GPU 预算", "--root", root,
    "--now", new Date(T0 + 20_000).toISOString(), "--json",
  ], deps);
  assert.equal(again.code, 0, JSON.stringify(again.err));
  assert.equal(again.out.idempotent, true);
  assert.equal(again.out.agentMessageId, approved.out.agentMessageId);
  assert.equal(deps.agentMessageStore.rows.size, 1);
  assert.equal(deps.attentionStore.actions.size, 1);
  const afterRepeat = readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" });
  assert.equal(afterRepeat.status, "approved");
  assert.equal(afterRepeat.decisions.length, 1);
  assert.equal(readAdmPlanAudit({ root, env: {} }).filter((e) => e.action === "approve").length, 1);

  // A conflicting reject after approval is refused; resubmitting never resets the plan
  const conflict = await runAdm([
    "plan", "reject", "--id", "adm-plan-retrain", "--actor", "owner@local",
    "--root", root, "--now", new Date(T0 + 25_000).toISOString(), "--json",
  ], deps);
  assert.notEqual(conflict.code, 0);
  assert.equal(conflict.err.error.code, "COLLAB_ATTENTION_ALREADY_DECIDED");
  const resubmit = await runAdm([
    "plan", "submit", "--file", planFile, "--root", root,
    "--now", new Date(T0 + 30_000).toISOString(), "--json",
  ], deps);
  assert.notEqual(resubmit.code, 0);
  assert.equal(resubmit.err.error.code, "ADM_PLAN_STATE_CONFLICT");
  assert.equal(readResourcePlan({ root, env: {}, planId: "adm-plan-retrain" }).status, "approved");

  return "resource-plan/1 校验通过后提交 draft→pending_approval，attention queue 出现 kind=adm.resource_plan 待批项（sourceRef/owner/deadline 齐全）；未批 train 被拒；重复批准幂等仅 1 条决策 + 1 条 resolved agent_messages";
}

// ── ac-adm-run-cap ──────────────────────────────────────────────────────────

async function scenarioRunCap() {
  const root = mkRoot();
  const deps = makeDeps();

  // (a) approved plan, train crosses 100% of cap (780 >= 720) → over_budget + alert;
  //     reconciliation written back; actual 780 vs estimate 600 = 30% > 20% → estimate revision draft
  await submitAndApprove(root, deps, basePlan(), 0);
  const over = await runAdm([
    "train", "--plan", "adm-plan-retrain", "--root", root,
    "--gpu-minutes", "780", "--now", new Date(T0 + 60_000).toISOString(), "--json",
  ], deps);
  assert.equal(over.code, 0, JSON.stringify(over.err));
  assert.equal(over.out.ok, true);
  assert.equal(over.out.status, "over_budget");
  assert.equal(over.out.run.status, "over_budget");
  assert.equal(over.out.run.stoppedReason, "over_budget");
  assert.equal(over.out.run.capGpuMinutes, 720);
  assert.equal(over.out.run.actualGpuMinutes, 780);

  // Alert emitted to adm-alert/1 and appended to alerts.jsonl
  assert.ok(over.out.alert, "over_budget must emit an alert");
  assert.equal(over.out.alert.schema, ADM_ALERT_SCHEMA);
  assert.equal(over.out.alert.kind, "adm.train.over_budget");
  assert.equal(over.out.alert.severity, "high");
  assert.equal(over.out.alert.state, "open");
  assert.equal(over.out.alert.planId, "adm-plan-retrain");
  assert.equal(over.out.alert.capGpuMinutes, 720);
  assert.equal(over.out.alert.actualGpuMinutes, 780);
  const alerts = readAdmAlerts({ root, env: {} });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].alertId, over.out.alert.alertId);

  // Reconciliation written back into the plan: actual vs estimate + deviation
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

  // Estimate revision draft on disk: resource-plan/1 draft with revisionOf=original, cap=estimate×1.2
  const draft = over.out.revisionDraft;
  assert.ok(draft, "deviation > 20% must mint an estimate revision draft");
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

  // Revision draft is NOT auto-approved, NOT queued, and cannot train before approval
  assert.equal((await deps.attentionStore.listItems({ status: "pending", kind: ADM_RESOURCE_PLAN_ATTENTION_KIND })).length, 0);
  const draftTrain = await runAdm([
    "train", "--plan", "adm-plan-retrain-rev-1", "--root", root,
    "--gpu-minutes", "700", "--json",
  ], deps);
  assert.notEqual(draftTrain.code, 0);
  assert.equal(draftTrain.err.error.code, "ADM_PLAN_NOT_APPROVED");

  // (b) exactly 100% of cap (600 / estimate 500): over_budget + alert; deviation exactly 20% (not >20%) → no draft
  await submitAndApprove(root, deps, basePlan({
    planId: "adm-plan-exact",
    estimate: { gpuMinutes: 500 },
    cap: { gpuMinutes: 600 },
  }), 120_000);
  const exact = await runAdm([
    "train", "--plan", "adm-plan-exact", "--root", root,
    "--gpu-minutes", "600", "--now", new Date(T0 + 200_000).toISOString(), "--json",
  ], deps);
  assert.equal(exact.code, 0, JSON.stringify(exact.err));
  assert.equal(exact.out.status, "over_budget");
  assert.equal(exact.out.run.stoppedReason, "over_budget");
  assert.ok(exact.out.alert);
  assert.equal(exact.out.reconciliation.actualGpuMinutes, 600);
  assert.equal(exact.out.reconciliation.capGpuMinutes, 600);
  assert.equal(exact.out.reconciliation.deviationRatio, 0.2);
  assert.equal(exact.out.reconciliation.exceedsTolerance, false);
  assert.equal(exact.out.revisionDraft, null);
  assert.equal(fs.existsSync(path.join(root, "adm", "plans", "adm-plan-exact-rev-1.json")), false);
  assert.equal(readAdmAlerts({ root, env: {} }).length, 2);

  // (c) completion below cap with small deviation → completed, no alert, no draft
  await submitAndApprove(root, deps, basePlan({
    planId: "adm-plan-ok",
    estimate: { gpuMinutes: 1000 },
    cap: { gpuMinutes: 1200 },
  }), 240_000);
  const ok = await runAdm([
    "train", "--plan", path.join(root, "adm-plan-ok.plan.json"), "--root", root,
    "--gpu-minutes", "1050", "--now", new Date(T0 + 300_000).toISOString(), "--json",
  ], deps);
  assert.equal(ok.code, 0, JSON.stringify(ok.err));
  assert.equal(ok.out.status, "completed");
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

  // (d) injected trainer meter contract: further consumption is refused once cap is reached
  const meterPlan = basePlan({ planId: "adm-plan-meter" });
  submitResourcePlan({ root, env: {}, plan: meterPlan, now: T0 + 360_000 });
  decideResourcePlan({ root, env: {}, planId: "adm-plan-meter", action: "approve", actor: "owner@local", reason: "ok", now: T0 + 361_000 });
  const metered = await runAdmTrain({
    root,
    env: {},
    plan: "adm-plan-meter",
    trainer: ({ meter }) => {
      assert.equal(meter.consume(600), true, "600 < cap 720 keeps running");
      assert.equal(meter.consume(150), false, "750 >= cap 720 halts as over_budget");
      assert.equal(meter.consume(100), false, "halted meter refuses further consumption");
      return { stopped: true };
    },
    now: T0 + 362_000,
  });
  assert.equal(metered.status, "over_budget");
  assert.equal(metered.simulated, false);
  assert.equal(metered.run.actualGpuMinutes, 750);
  assert.equal(metered.run.stoppedReason, "over_budget");
  assert.equal(metered.reconciliation.deviationRatio, 0.25);
  assert.equal(metered.alert.kind, "adm.train.over_budget");
  assert.equal(metered.revisionDraft.planId, "adm-plan-meter-rev-1");

  return "已批准 plan 执行 facet adm train --plan …：780/600 触及 cap 720（100%）强停 over_budget 并写 alerts.jsonl 告警，对账 actual 780 vs estimate 600 写回（偏差 30% > 20%）产出 estimate 修订草稿 rev-1（draft 不自动入队/不可执行）；恰好 100% cap 且偏差恰 20% 不出草稿；1050/1000 正常 completed 无告警无草稿；注入 trainer 封顶后拒绝继续计费";
}

const CHECKS = {
  "ac-adm-plan-approval": scenarioPlanApproval,
  "ac-adm-run-cap": scenarioRunCap,
};

const toRun = all ? SCENARIOS : [scenario];
let failed = 0;
for (const id of toRun) {
  try {
    const detail = await CHECKS[id]();
    console.log(`pass ${STORY}.${id}: ${detail}`);
  } catch (err) {
    failed += 1;
    console.error(`fail ${STORY}.${id}: ${err?.message || String(err)}`);
    if (err?.stack) console.error(err.stack);
  }
}
process.exit(failed ? 1 : 0);