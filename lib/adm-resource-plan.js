// ── ADM training resource plan (resource-plan/1) ────────────────────────────
//
// Story us-adm-resource-plan-approval (blueprint: ability-decision-model):
//   预估 → 人批（attention queue）→ 封顶执行 → 对账
//
//   1. 一份 resource-plan/1 声明 dataset（rows >= minRequiredRows）、estimate
//      （gpuMinutes，可选 costUsd）、cap（必须 = estimate × 1.2，缺省自动推导）
//      与 gate；submitResourcePlan 校验后把状态从 draft 推到 pending_approval，
//      落盘到 <root>/adm/plans/<planId>.json，并以稳定 itemId adm:plan:<planId>
//      同步进统一 attention queue（kind=adm.resource_plan，带 sourceRef /
//      owner / deadline）。
//   2. 未批不产生执行：runAdmTrain 对非 approved 的 plan 直接拒绝
//      （ADM_PLAN_NOT_APPROVED），不写 run / alert / reconciliation。
//   3. 人批：decideResourcePlan 幂等（同一 action 重复调用返回既有 decision，
//      不追加第二条、不重写 plan）。统一 attention 动作（approve/reject）在
//      collab-attention-actions 里回写 plan 状态，并由共享链路写 agent_messages
//      决策记录（resolved）。
//   4. 封顶执行：runAdmTrain 用 GPU 分钟 meter 计费，达到 cap 的 100% 即强停为
//      over_budget 并追加告警（adm-alert/1 → <root>/adm/alerts.jsonl）；正常结束
//      为 completed。
//   5. 对账：运行结束把 actual vs estimate 写回 plan（lastReconciliation /
//      runs[]）；偏差 > 20% 产出新的 estimate 修订草稿（resource-plan/1 draft，
//      revisionOf=原 planId），草稿不自动提交、不自动执行。

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { resolveAdmDir } from "./adm-registry-smoke.js";
import { attentionItemsFromAdmResourcePlans } from "./collab-attention-sources.js";

export const ADM_RESOURCE_PLAN_SCHEMA = "resource-plan/1";
export const ADM_RESOURCE_PLAN_DECISION_SCHEMA = "adm-resource-plan-decision/1";
export const ADM_RESOURCE_PLAN_RUN_SCHEMA = "adm-resource-plan-run/1";
export const ADM_RESOURCE_PLAN_RECONCILIATION_SCHEMA = "adm-resource-plan-reconciliation/1";
export const ADM_RESOURCE_PLAN_REVISION_SCHEMA = "adm-resource-plan-revision/1";
export const ADM_PLAN_AUDIT_SCHEMA = "adm-plan-audit/1";
export const ADM_ALERT_SCHEMA = "adm-alert/1";
export const ADM_RESOURCE_PLAN_ATTENTION_KIND = "adm.resource_plan";
export const ADM_RESOURCE_PLAN_CAP_RATIO = 1.2;
export const ADM_RESOURCE_PLAN_DEVIATION_THRESHOLD = 0.2;
export const ADM_RESOURCE_PLAN_SLA_MS = 24 * 3600_000;
export const ADM_RESOURCE_PLAN_STATUSES = Object.freeze([
  "draft",
  "pending_approval",
  "approved",
  "rejected",
  "completed",
  "over_budget",
]);

const PLAN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PRIORITIES = Object.freeze(["low", "normal", "high", "urgent"]);

function planError(code, message, details = null) {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function sha256(text) {
  return `sha256:${createHash("sha256").update(String(text)).digest("hex")}`;
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function isoOf(now) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
}

function parseInstant(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text);
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function closeEnough(actual, expected) {
  return Math.abs(Number(actual) - Number(expected)) <= Math.max(1e-6, Math.abs(Number(expected)) * 1e-6);
}

function writeJsonAtomic(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function appendJsonLine(file, record) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

function readJsonLines(file) {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  const out = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      /* ignore malformed line — audit is append-only, never fatal for reads */
    }
  }
  return out;
}

// ── Paths ───────────────────────────────────────────────────────────────────

export function resolveAdmPlansDir({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "plans");
}

export function resolveAdmPlanAuditFile({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "plan-audit.jsonl");
}

export function resolveAdmAlertsFile({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "alerts.jsonl");
}

export function admPlanAttentionItemId(planId) {
  return `adm:plan:${String(planId ?? "").trim()}`;
}

function assertPlanId(planId) {
  const id = String(planId ?? "").trim();
  if (!id) throw planError("ADM_PLAN_INVALID", "planId 必填");
  if (!PLAN_ID_RE.test(id)) throw planError("ADM_PLAN_INVALID", `planId '${id}' 必须匹配 ${PLAN_ID_RE}`);
  return id;
}

function planFileFor({ root = null, env = process.env, home = null, planId }) {
  return path.join(resolveAdmPlansDir({ root, env, home }), `${assertPlanId(planId)}.json`);
}

function appendPlanAudit({ root, env, home, entry }) {
  const file = resolveAdmPlanAuditFile({ root, env, home });
  const record = { schema: ADM_PLAN_AUDIT_SCHEMA, ...entry };
  appendJsonLine(file, record);
  return record;
}

// ── resource-plan/1 validation ──────────────────────────────────────────────

/**
 * Validate + normalize a resource-plan/1 document. Pure (no IO). Enforces:
 *   · dataset.rows >= dataset.minRequiredRows (minRequiredRows >= 1)
 *   · estimate.gpuMinutes > 0 (optional costUsd >= 0)
 *   · cap == estimate × 1.2 (derived when omitted; mismatched cap is rejected)
 *   · gate is a non-empty object
 *   · owner is present (plan field or override)
 */
export function normalizeResourcePlan(input, { owner = null } = {}) {
  if (!isPlainObject(input)) throw planError("ADM_PLAN_INVALID", "resource-plan/1 需要一个 JSON 对象");
  if (input.schema !== undefined && input.schema !== ADM_RESOURCE_PLAN_SCHEMA) {
    throw planError("ADM_PLAN_INVALID", `schema 必须是 ${ADM_RESOURCE_PLAN_SCHEMA}（got ${String(input.schema)}）`);
  }
  if (input.status !== undefined && input.status !== "draft") {
    throw planError("ADM_PLAN_INVALID", `提交的 resource-plan/1 初始状态必须是 draft（got ${String(input.status)}）`);
  }

  // dataset
  if (!isPlainObject(input.dataset)) {
    throw planError("ADM_PLAN_INVALID", "resource-plan/1 缺少 dataset { rows, minRequiredRows }");
  }
  const ds = input.dataset;
  const rows = Number(ds.rows);
  const minRequiredRows = Number(ds.minRequiredRows);
  if (!Number.isFinite(rows) || !Number.isInteger(rows) || rows < 0) {
    throw planError("ADM_PLAN_INVALID", "dataset.rows 必须是非负整数");
  }
  if (!Number.isFinite(minRequiredRows) || !Number.isInteger(minRequiredRows) || minRequiredRows < 1) {
    throw planError("ADM_PLAN_INVALID", "dataset.minRequiredRows 必须是正整数");
  }
  if (rows < minRequiredRows) {
    throw planError(
      "ADM_PLAN_DATASET_INSUFFICIENT",
      `dataset rows ${rows} < minRequiredRows ${minRequiredRows}`,
      { rows, minRequiredRows },
    );
  }
  const dataset = { rows, minRequiredRows };
  if (typeof ds.digest === "string" && ds.digest.trim()) dataset.digest = ds.digest.trim();
  if (typeof ds.ref === "string" && ds.ref.trim()) dataset.ref = ds.ref.trim();

  // estimate
  if (!isPlainObject(input.estimate)) {
    throw planError("ADM_PLAN_INVALID", "resource-plan/1 缺少 estimate { gpuMinutes, costUsd? }");
  }
  const estGpu = Number(input.estimate.gpuMinutes);
  if (!Number.isFinite(estGpu) || estGpu <= 0) {
    throw planError("ADM_PLAN_INVALID", "estimate.gpuMinutes 必须是正数");
  }
  let estCost = null;
  if (input.estimate.costUsd !== undefined && input.estimate.costUsd !== null) {
    estCost = Number(input.estimate.costUsd);
    if (!Number.isFinite(estCost) || estCost < 0) {
      throw planError("ADM_PLAN_INVALID", "estimate.costUsd 必须是非负数");
    }
  }
  const estimate = { gpuMinutes: round6(estGpu), ...(estCost !== null ? { costUsd: round6(estCost) } : {}) };

  // cap = estimate × 1.2
  const expectedCapGpu = round6(estimate.gpuMinutes * ADM_RESOURCE_PLAN_CAP_RATIO);
  const expectedCapCost = estimate.costUsd !== undefined ? round6(estimate.costUsd * ADM_RESOURCE_PLAN_CAP_RATIO) : null;
  let cap;
  if (input.cap === undefined || input.cap === null) {
    cap = { gpuMinutes: expectedCapGpu, ...(expectedCapCost !== null ? { costUsd: expectedCapCost } : {}) };
  } else {
    if (!isPlainObject(input.cap)) throw planError("ADM_PLAN_INVALID", "cap 必须是对象 { gpuMinutes, costUsd? }");
    const capGpu = Number(input.cap.gpuMinutes);
    if (!Number.isFinite(capGpu) || capGpu <= 0) {
      throw planError("ADM_PLAN_INVALID", "cap.gpuMinutes 必须是正数");
    }
    if (!closeEnough(capGpu, expectedCapGpu)) {
      throw planError(
        "ADM_PLAN_CAP_INVALID",
        `cap.gpuMinutes ${capGpu} 必须等于 estimate.gpuMinutes × ${ADM_RESOURCE_PLAN_CAP_RATIO} = ${expectedCapGpu}`,
        { capGpuMinutes: capGpu, expectedCapGpuMinutes: expectedCapGpu },
      );
    }
    let capCost;
    if (expectedCapCost !== null) {
      if (input.cap.costUsd === undefined || input.cap.costUsd === null) {
        capCost = expectedCapCost;
      } else {
        capCost = Number(input.cap.costUsd);
        if (!Number.isFinite(capCost) || !closeEnough(capCost, expectedCapCost)) {
          throw planError(
            "ADM_PLAN_CAP_INVALID",
            `cap.costUsd ${capCost} 必须等于 estimate.costUsd × ${ADM_RESOURCE_PLAN_CAP_RATIO} = ${expectedCapCost}`,
            { capCostUsd: capCost, expectedCapCostUsd: expectedCapCost },
          );
        }
      }
    } else if (input.cap.costUsd !== undefined && input.cap.costUsd !== null) {
      throw planError("ADM_PLAN_CAP_INVALID", "estimate 未声明 costUsd 时 cap 不能单独声明 costUsd");
    }
    cap = { gpuMinutes: round6(capGpu), ...(capCost !== undefined ? { costUsd: round6(capCost) } : {}) };
  }

  // gate
  if (!isPlainObject(input.gate) || Object.keys(input.gate).length === 0) {
    throw planError("ADM_PLAN_INVALID", "resource-plan/1 缺少非空 gate");
  }
  const gate = JSON.parse(JSON.stringify(input.gate));

  // owner
  const resolvedOwner = typeof owner === "string" && owner.trim()
    ? owner.trim()
    : typeof input.owner === "string" && input.owner.trim()
      ? input.owner.trim()
      : null;
  if (!resolvedOwner) {
    throw planError("ADM_PLAN_OWNER_REQUIRED", "resource-plan/1 需要 owner（计划内 owner 或 --owner）");
  }

  // deadline / priority / notes / revision linkage
  let deadlineAt = null;
  const rawDeadline = input.deadlineAt !== undefined ? input.deadlineAt : input.deadline;
  if (rawDeadline !== undefined && rawDeadline !== null) {
    const ms = parseInstant(rawDeadline);
    if (ms === null) throw planError("ADM_PLAN_INVALID", "deadline/deadlineAt 不是合法时间");
    deadlineAt = isoOf(ms);
  }
  const priority = input.priority === undefined ? "high" : String(input.priority);
  if (!PRIORITIES.includes(priority)) {
    throw planError("ADM_PLAN_INVALID", `priority 必须是 ${PRIORITIES.join("|")}（got ${priority}）`);
  }
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0, 2000) : "";
  const titleRaw = typeof input.title === "string" && input.title.trim() ? input.title.trim().slice(0, 200) : "";

  let revisionOf = null;
  if (input.revisionOf !== undefined && input.revisionOf !== null) {
    revisionOf = assertPlanId(input.revisionOf);
  }
  const revisionReason = typeof input.revisionReason === "string" ? input.revisionReason.trim().slice(0, 1000) : "";

  const coreForId = {
    schema: ADM_RESOURCE_PLAN_SCHEMA,
    title: titleRaw || "ADM 训练资源计划",
    dataset,
    estimate,
    cap,
    gate,
    owner: resolvedOwner,
    priority,
    ...(notes ? { notes } : {}),
    ...(deadlineAt ? { deadlineAt } : {}),
    ...(revisionOf ? { revisionOf } : {}),
    ...(revisionReason ? { revisionReason } : {}),
  };
  let planId = typeof input.planId === "string" ? input.planId.trim() : "";
  if (input.planId !== undefined && input.planId !== null && !PLAN_ID_RE.test(planId)) {
    throw planError("ADM_PLAN_INVALID", `planId 非法：${String(input.planId)}`);
  }
  if (!planId) planId = `adm-plan-${sha256(canonicalJson(coreForId)).slice(7, 23)}`;
  const title = titleRaw || `ADM 训练资源计划 ${planId}`;
  const digest = sha256(canonicalJson({ planId, ...coreForId, title }));

  return {
    schema: ADM_RESOURCE_PLAN_SCHEMA,
    planId,
    title,
    ...(revisionOf ? { revisionOf } : {}),
    ...(revisionReason ? { revisionReason } : {}),
    dataset,
    estimate,
    cap,
    gate,
    owner: resolvedOwner,
    priority,
    ...(notes ? { notes } : {}),
    ...(deadlineAt ? { deadlineAt } : {}),
    status: "draft",
    digest,
  };
}

// ── Plan ledger (files under <root>/adm/plans/) ─────────────────────────────

export function readResourcePlan({ root = null, env = process.env, home = null, planId = null } = {}) {
  const file = planFileFor({ root, env, home, planId });
  if (!fs.existsSync(file)) return null;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw planError("ADM_PLAN_STATE_INVALID", `plan 文件 '${file}' 不是合法 JSON：${err?.message || err}`);
  }
  if (!isPlainObject(doc)) throw planError("ADM_PLAN_STATE_INVALID", `plan 文件 '${file}' 必须是 JSON 对象`);
  return doc;
}

export function listResourcePlans({ root = null, env = process.env, home = null, status = null } = {}) {
  const dir = resolveAdmPlansDir({ root, env, home });
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      throw planError("ADM_PLAN_STATE_INVALID", `plan 文件 '${file}' 不是合法 JSON：${err?.message || err}`);
    }
    if (!isPlainObject(doc) || typeof doc.planId !== "string") continue;
    if (status && doc.status !== status) continue;
    out.push(doc);
  }
  out.sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) || a.planId.localeCompare(b.planId));
  return out;
}

export function readAdmAlerts({ root = null, env = process.env, home = null } = {}) {
  return readJsonLines(resolveAdmAlertsFile({ root, env, home }));
}

export function readAdmPlanAudit({ root = null, env = process.env, home = null } = {}) {
  return readJsonLines(resolveAdmPlanAuditFile({ root, env, home }));
}

/**
 * Submit a resource-plan/1: validate, write as pending_approval, append audit.
 * Submitting the same plan again is idempotent while it is still pending; a
 * different body or a terminal plan is a state conflict (never resets).
 */
export function submitResourcePlan({
  root = null,
  env = process.env,
  home = null,
  plan = null,
  owner = null,
  now = Date.now(),
} = {}) {
  const nowMs = parseInstant(now) ?? Date.now();
  const normalized = normalizeResourcePlan(plan, { owner });
  const file = planFileFor({ root, env, home, planId: normalized.planId });
  const existing = readResourcePlan({ root, env, home, planId: normalized.planId });
  if (existing) {
    if (existing.status === "pending_approval" && existing.digest === normalized.digest) {
      return {
        ok: true,
        created: false,
        deduped: true,
        plan: existing,
        file,
        attentionItemId: admPlanAttentionItemId(existing.planId),
      };
    }
    throw planError(
      "ADM_PLAN_STATE_CONFLICT",
      `plan ${normalized.planId} 已存在且处于 ${existing.status}（或内容不同），不能重复提交`,
      { planId: normalized.planId, status: existing.status },
    );
  }
  const createdAt = isoOf(nowMs);
  const deadlineAt = normalized.deadlineAt ?? isoOf(nowMs + ADM_RESOURCE_PLAN_SLA_MS);
  const next = {
    ...normalized,
    status: "pending_approval",
    createdAt,
    updatedAt: createdAt,
    submittedAt: createdAt,
    deadlineAt,
    decisions: [],
    runs: [],
  };
  writeJsonAtomic(file, next);
  appendPlanAudit({
    root,
    env,
    home,
    entry: {
      at: createdAt,
      action: "submit",
      planId: next.planId,
      status: next.status,
      digest: next.digest,
      owner: next.owner,
      deadlineAt,
      estimateGpuMinutes: next.estimate.gpuMinutes,
      capGpuMinutes: next.cap.gpuMinutes,
    },
  });
  return {
    ok: true,
    created: true,
    deduped: false,
    plan: next,
    file,
    attentionItemId: admPlanAttentionItemId(next.planId),
  };
}

/**
 * Record a human decision (approve|reject) on a pending plan. Idempotent for
 * repeated identical actions (returns the first decision, writes nothing);
 * a conflicting action after a decision throws ADM_PLAN_ALREADY_DECIDED.
 */
export function decideResourcePlan({
  root = null,
  env = process.env,
  home = null,
  planId = null,
  action = null,
  actor = null,
  reason = null,
  now = Date.now(),
} = {}) {
  const nowMs = parseInstant(now) ?? Date.now();
  if (action !== "approve" && action !== "reject") {
    throw planError("ADM_PLAN_ACTION_INVALID", `action 必须是 approve|reject（got ${String(action)}）`);
  }
  const actorId = typeof actor === "string"
    ? actor.trim()
    : isPlainObject(actor) && typeof actor.id === "string"
      ? actor.id.trim()
      : "";
  if (!actorId) throw planError("ADM_PLAN_ACTOR_REQUIRED", "拍板需要 actor");
  const id = assertPlanId(planId);
  const file = planFileFor({ root, env, home, planId: id });
  const plan = readResourcePlan({ root, env, home, planId: id });
  if (!plan) throw planError("ADM_PLAN_NOT_FOUND", `plan 不存在：${id}`, { planId: id });
  const decisions = Array.isArray(plan.decisions) ? plan.decisions : [];
  const existingSame = decisions.find((d) => d && d.action === action);
  if (plan.status !== "pending_approval") {
    if (existingSame) return { ok: true, idempotent: true, plan, decision: existingSame, file };
    if (plan.status === "draft") {
      throw planError("ADM_PLAN_NOT_SUBMITTED", `plan ${id} 尚未提交（status=draft），不能拍板`, { planId: id, status: plan.status });
    }
    throw planError(
      "ADM_PLAN_ALREADY_DECIDED",
      `plan ${id} 已处于 ${plan.status}，不能再 ${action}`,
      { planId: id, status: plan.status, decision: decisions[decisions.length - 1] ?? null },
    );
  }
  const at = isoOf(nowMs);
  const decision = {
    schema: ADM_RESOURCE_PLAN_DECISION_SCHEMA,
    decisionId: `${id}:${action}`,
    planId: id,
    action,
    status: action === "approve" ? "approved" : "rejected",
    actor: actorId,
    reason: reason == null ? null : String(reason).trim().slice(0, 1000) || null,
    at,
  };
  const nextPlan = {
    ...plan,
    status: decision.status,
    decidedAt: at,
    updatedAt: at,
    decisions: [...decisions, decision],
  };
  writeJsonAtomic(file, nextPlan);
  appendPlanAudit({
    root,
    env,
    home,
    entry: {
      at,
      action,
      planId: id,
      actor: actorId,
      reason: decision.reason,
      decisionId: decision.decisionId,
      fromStatus: "pending_approval",
      toStatus: nextPlan.status,
    },
  });
  return { ok: true, idempotent: false, plan: nextPlan, decision, file };
}

// ── Attention queue sync (kind=adm.resource_plan) ───────────────────────────

/**
 * Project every pending_approval plan into the unified attention queue (the
 * file ledger stays the source of truth; the queue is an index). Passing
 * sourceKinds restricts stale-row cancellation to adm.resource_plan only.
 */
export async function syncAdmPlanAttention({
  store,
  root = null,
  env = process.env,
  home = null,
  profile = null,
  now = Date.now(),
} = {}) {
  if (!store || typeof store.syncDerivedItems !== "function") {
    throw planError("ADM_PLAN_ATTENTION_STORE_REQUIRED", "syncAdmPlanAttention 需要 attention store（syncDerivedItems）");
  }
  const nowMs = parseInstant(now) ?? Date.now();
  const plans = listResourcePlans({ root, env, home, status: "pending_approval" });
  const items = attentionItemsFromAdmResourcePlans(plans);
  const sync = await store.syncDerivedItems({
    items,
    profile: profile ?? undefined,
    now: nowMs,
    sourceKinds: [ADM_RESOURCE_PLAN_ATTENTION_KIND],
  });
  return { items, sync, itemIds: items.map((it) => it.itemId) };
}

// ── Cap-enforced training run + reconciliation ──────────────────────────────

function resolvePlanArg(planArg) {
  if (isPlainObject(planArg)) {
    return { planId: assertPlanId(planArg.planId) };
  }
  const text = String(planArg ?? "").trim();
  if (!text) throw planError("USAGE", "train 需要 --plan <planId|plan.json>");
  if (fs.existsSync(text) && fs.statSync(text).isFile()) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(text, "utf8"));
    } catch (err) {
      throw planError("ADM_PLAN_STATE_INVALID", `plan 文件不是合法 JSON：${err?.message || err}`);
    }
    if (!isPlainObject(doc) || typeof doc.planId !== "string" || !doc.planId.trim()) {
      throw planError("ADM_PLAN_INVALID", `plan 文件缺少 planId：${text}`);
    }
    return { planId: assertPlanId(doc.planId) };
  }
  return { planId: assertPlanId(text) };
}

/**
 * Execute a training run against an APPROVED resource-plan/1. A GPU-minute
 * meter charges each reported increment; reaching 100% of cap halts the run as
 * over_budget and emits an alert. After the run the actual-vs-estimate
 * reconciliation is written back to the plan; a deviation above 20% mints a
 * new estimate revision draft (resource-plan/1, status=draft) that still needs
 * to go through submit → approval before it can run.
 *
 * Without an injected `trainer`, the run uses a deterministic simulated meter
 * (`gpuMinutes`, defaulting to the plan's estimate) and marks simulated=true.
 */
export async function runAdmTrain({
  root = null,
  env = process.env,
  home = null,
  plan = null,
  gpuMinutes = null,
  trainer = null,
  now = Date.now(),
} = {}) {
  const nowMs = parseInstant(now) ?? Date.now();
  const { planId } = resolvePlanArg(plan);
  const planFile = planFileFor({ root, env, home, planId });
  const planRecord = readResourcePlan({ root, env, home, planId });
  if (!planRecord) throw planError("ADM_PLAN_NOT_FOUND", `plan 不存在：${planId}`, { planId });
  if (planRecord.status !== "approved") {
    throw planError(
      "ADM_PLAN_NOT_APPROVED",
      `plan ${planId} 状态为 ${planRecord.status}，未经批准不能执行训练`,
      { planId, status: planRecord.status },
    );
  }
  const estimate = Number(planRecord.estimate?.gpuMinutes);
  const cap = Number(planRecord.cap?.gpuMinutes);
  if (!Number.isFinite(estimate) || estimate <= 0 || !Number.isFinite(cap) || cap <= 0) {
    throw planError("ADM_PLAN_STATE_INVALID", `plan ${planId} 缺少合法 estimate/cap`);
  }

  const simulated = typeof trainer !== "function";
  let simulatedMinutes = null;
  if (simulated) {
    const raw = gpuMinutes === null || gpuMinutes === undefined ? estimate : Number(gpuMinutes);
    if (!Number.isFinite(raw) || raw <= 0) {
      throw planError("ADM_PLAN_TRAIN_INVALID", "--gpu-minutes 必须为正数（未指定时默认等于 estimate.gpuMinutes）");
    }
    simulatedMinutes = round6(raw);
  }

  const meter = {
    usedGpuMinutes: 0,
    capGpuMinutes: cap,
    halted: false,
    stoppedReason: null,
    consume(minutes) {
      if (this.halted) return false;
      const delta = Number(minutes);
      if (!Number.isFinite(delta) || delta < 0) {
        throw planError("ADM_PLAN_TRAIN_INVALID", "GPU 分钟增量必须为非负数");
      }
      this.usedGpuMinutes = round6(this.usedGpuMinutes + delta);
      if (this.usedGpuMinutes >= this.capGpuMinutes) {
        this.halted = true;
        this.stoppedReason = "over_budget";
        return false;
      }
      return true;
    },
  };

  if (simulated) {
    meter.consume(simulatedMinutes);
  } else {
    const trainerResult = await trainer({
      plan: planRecord,
      meter,
      capGpuMinutes: cap,
      estimateGpuMinutes: estimate,
      now: nowMs,
    });
    if (trainerResult && typeof trainerResult === "object" && trainerResult.gpuMinutes !== undefined && meter.usedGpuMinutes === 0) {
      meter.consume(Number(trainerResult.gpuMinutes));
    }
  }

  const runNumber = (Array.isArray(planRecord.runs) ? planRecord.runs.length : 0) + 1;
  const startedAt = isoOf(nowMs);
  const runId = `adm-run-${sha256(canonicalJson({ planId, runNumber, startedAt })).slice(7, 23)}`;
  const actual = round6(meter.usedGpuMinutes);
  const status = meter.halted || actual >= cap ? "over_budget" : "completed";
  const delta = round6(actual - estimate);
  const deviationRatio = round6(Math.abs(delta) / estimate);
  const exceedsTolerance = deviationRatio > ADM_RESOURCE_PLAN_DEVIATION_THRESHOLD;
  const reconciliation = {
    schema: ADM_RESOURCE_PLAN_RECONCILIATION_SCHEMA,
    planId,
    runId,
    status,
    estimateGpuMinutes: estimate,
    capGpuMinutes: cap,
    actualGpuMinutes: actual,
    deltaGpuMinutes: delta,
    deviationRatio,
    threshold: ADM_RESOURCE_PLAN_DEVIATION_THRESHOLD,
    exceedsTolerance,
    at: startedAt,
  };

  let alert = null;
  let alertsFile = null;
  if (status === "over_budget") {
    alertsFile = resolveAdmAlertsFile({ root, env, home });
    alert = {
      schema: ADM_ALERT_SCHEMA,
      alertId: `adm-alert-${sha256(canonicalJson({ planId, runId, kind: "adm.train.over_budget" })).slice(7, 23)}`,
      kind: "adm.train.over_budget",
      severity: "high",
      state: "open",
      planId,
      runId,
      message: `ADM 训练 GPU 分钟达到封顶 100%（cap=${cap}，actual=${actual}），已强停为 over_budget`,
      estimateGpuMinutes: estimate,
      capGpuMinutes: cap,
      actualGpuMinutes: actual,
      at: startedAt,
    };
    appendJsonLine(alertsFile, alert);
  }

  let revisionDraft = null;
  if (exceedsTolerance) {
    const plansDir = resolveAdmPlansDir({ root, env, home });
    let n = 1;
    while (fs.existsSync(path.join(plansDir, `${planId}-rev-${n}.json`))) n += 1;
    const revisionPlanId = `${planId}-rev-${n}`;
    const revisedGpu = round6(actual);
    const revisedCost = planRecord.estimate?.costUsd !== undefined
      ? round6(Number(planRecord.estimate.costUsd) * (actual / estimate))
      : undefined;
    const draftCore = {
      schema: ADM_RESOURCE_PLAN_SCHEMA,
      planId: revisionPlanId,
      title: `${planRecord.title}（估计修订草稿）`,
      dataset: planRecord.dataset,
      estimate: { gpuMinutes: revisedGpu, ...(revisedCost !== undefined ? { costUsd: revisedCost } : {}) },
      cap: {
        gpuMinutes: round6(revisedGpu * ADM_RESOURCE_PLAN_CAP_RATIO),
        ...(revisedCost !== undefined ? { costUsd: round6(revisedCost * ADM_RESOURCE_PLAN_CAP_RATIO) } : {}),
      },
      gate: planRecord.gate,
      owner: planRecord.owner,
      priority: planRecord.priority ?? "high",
      revisionOf: planId,
      revisionReason: `run ${runId} 对账偏差 ${Math.round(deviationRatio * 10000) / 100}% > ${Math.round(ADM_RESOURCE_PLAN_DEVIATION_THRESHOLD * 100)}%（actual ${actual} vs estimate ${estimate} GPU 分钟）`,
    };
    const normalizedDraft = normalizeResourcePlan(draftCore);
    const draftFile = planFileFor({ root, env, home, planId: revisionPlanId });
    const draftPlan = {
      ...normalizedDraft,
      status: "draft",
      createdAt: startedAt,
      updatedAt: startedAt,
      decisions: [],
      runs: [],
    };
    writeJsonAtomic(draftFile, draftPlan);
    appendPlanAudit({
      root,
      env,
      home,
      entry: {
        at: startedAt,
        action: "estimate_revision_draft",
        planId,
        draftPlanId: revisionPlanId,
        runId,
        deviationRatio,
        actualGpuMinutes: actual,
        estimateGpuMinutes: estimate,
        file: draftFile,
      },
    });
    revisionDraft = {
      schema: ADM_RESOURCE_PLAN_REVISION_SCHEMA,
      planId: revisionPlanId,
      revisionOf: planId,
      deviationRatio,
      estimateGpuMinutes: revisedGpu,
      capGpuMinutes: draftPlan.cap.gpuMinutes,
      plan: draftPlan,
      file: draftFile,
    };
  }

  const finishedAt = isoOf(nowMs);
  const runRecord = {
    schema: ADM_RESOURCE_PLAN_RUN_SCHEMA,
    runId,
    planId,
    runNumber,
    status,
    stoppedReason: status === "over_budget" ? "over_budget" : null,
    simulated,
    requestedGpuMinutes: simulated ? simulatedMinutes : null,
    estimateGpuMinutes: estimate,
    capGpuMinutes: cap,
    actualGpuMinutes: actual,
    startedAt,
    finishedAt,
    reconciliation,
    alert,
    revisionDraft: revisionDraft
      ? { planId: revisionDraft.planId, file: revisionDraft.file, deviationRatio }
      : null,
  };
  const nextPlan = {
    ...planRecord,
    status,
    updatedAt: finishedAt,
    runs: [...(Array.isArray(planRecord.runs) ? planRecord.runs : []), runRecord],
    lastReconciliation: reconciliation,
    ...(revisionDraft
      ? {
          estimateRevisionDraft: {
            planId: revisionDraft.planId,
            file: revisionDraft.file,
            deviationRatio,
            at: finishedAt,
          },
        }
      : {}),
  };
  writeJsonAtomic(planFile, nextPlan);
  appendPlanAudit({
    root,
    env,
    home,
    entry: {
      at: startedAt,
      action: status === "over_budget" ? "train_over_budget" : "train_completed",
      planId,
      runId,
      status,
      simulated,
      estimateGpuMinutes: estimate,
      capGpuMinutes: cap,
      actualGpuMinutes: actual,
      deviationRatio,
    },
  });
  appendPlanAudit({
    root,
    env,
    home,
    entry: {
      at: startedAt,
      action: "reconcile",
      planId,
      runId,
      deviationRatio,
      exceedsTolerance,
      actualGpuMinutes: actual,
      estimateGpuMinutes: estimate,
    },
  });
  return {
    ok: true,
    planId,
    runId,
    status,
    simulated,
    run: runRecord,
    reconciliation,
    alert,
    revisionDraft,
    plan: nextPlan,
    planFile,
    alertsFile,
  };
}

/** Store facade injected into the unified attention action orchestrator. */
export function createAdmResourcePlanStore({ root = null, env = process.env, home = null } = {}) {
  return {
    root,
    env,
    home,
    listResourcePlans: (opts = {}) => listResourcePlans({ root, env, home, ...opts }),
    readResourcePlan: (planId) => readResourcePlan({ root, env, home, planId }),
    submitResourcePlan: (args = {}) => submitResourcePlan({ root, env, home, ...args }),
    decideResourcePlan: (args = {}) => decideResourcePlan({ root, env, home, ...args }),
    runAdmTrain: (args = {}) => runAdmTrain({ root, env, home, ...args }),
  };
}