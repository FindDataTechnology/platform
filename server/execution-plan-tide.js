// ── Execution Plan → Tide 物化器 ──────────────────────────────────────────────
//
// 把已验证的 execution-plan/1 变成一条 Tide wave + task_ledger 卡片：
//   · 每张 plan card → bl-<planId>--<cardId>，带 kind/needs/role/pack/agent/
//     harness/capabilities/permissions（source.tide），由 registerTideCard 写入台账；
//   · merge.mode=auto 时追加 bl-<planId>--merge 收口卡（role=tide-steward，
//     needs=merge.after 的全部卡）；
//   · 调用方负责配置 wave-ledger 的数据库后端（测试走 configureWaveLedgerDb）。

import path from "node:path";
import { validateExecutionPlan } from "../lib/execution-plan.js";
import {
  createWave,
  getWaveLedger,
  getTask,
  setWaveClusters,
} from "../lib/wave-ledger.js";
import { buildTideTaskCard } from "./tide-task-card.js";
import { registerTideCard } from "./tide-dispatch.js";
import {
  TIDE_CARD_KIND_FIELD,
  TIDE_CARD_NEEDS_FIELD,
  TIDE_CARD_ROLE_FIELD,
  TIDE_CARD_PACK_FIELD,
  TIDE_CARD_AGENT_FIELD,
  TIDE_CARD_HARNESS_FIELD,
} from "./tide-task-plan.js";

export const PLAN_MERGE_PLACEHOLDER_ROLE = "tide-steward";

export function planTaskId(planId, cardId) {
  return `bl-${planId}--${cardId}`;
}

export function planMergeTaskId(planId) {
  return `bl-${planId}--merge`;
}

/** plan card → Tide changes.acceptance.tasks item（PG 行即是调度计划源）。 */
export function planChangeTasks(plan) {
  return plan.cards.map((card) => {
    const role = plan.roles.find((r) => r.id === card.role) ?? null;
    return {
      id: card.id,
      kind: card.kind,
      title: card.title,
      role: tideRoleOf(role) ?? card.role,
      files: [...card.files],
      acceptance: card.acceptance ?? [],
      needs: [...card.needs],
      inputs: [],
      cls: "codeable",
      priority: card.priority ?? 0,
      // The plan-authored prompt is part of the plan contract: PG-only
      // changes (no openspec dir) are re-dispatched from the changes row,
      // so losing this field silently downgrades execution-plan cards to
      // the generic OpenSpec prompt (measured on plan-run-command-plan).
      prompt: cardPrompt(plan, card, role),
      ...(card.cluster ? { cluster: card.cluster } : {}),
      ...(role?.pack ? { pack: role.pack } : {}),
      ...(role?.agent ? { agent: role.agent } : {}),
      ...(role?.harness ? { harness: role.harness } : {}),
    };
  });
}

/**
 * PG `changes` 行输入：execution-plan/1 → Tide 调度候选。
 * change_id 必须是 planId（与 bl-<planId>--<cardId> 的 changeId 对齐）；
 * acceptance.tasks 让 Tide 无 openspec 目录也能从 PG 行派生计划。
 */
export function buildPlanChangeRowInput(plan) {
  const tasks = planChangeTasks(plan);
  const filesUnion = [...new Set(plan.cards.flatMap((c) => c.files ?? []).map(String))].sort();
  return {
    changeId: plan.planId,
    phase: "planned",
    blueprintId: plan.goalId,
    intent: [
      `[AI 执行计划 ${plan.planId}] ${plan.objective}`,
      "",
      `计划完成判据：${plan.acceptance.join("；")}`,
      `执行模式：${plan.executionMode}`,
      `合并模式：${plan.merge.mode}`,
    ].join("\n"),
    acceptance: {
      scenarios: [],
      tasks,
      meta: {
        source: "execution-plan/1",
        planId: plan.planId,
        goalId: plan.goalId,
        objective: plan.objective,
        planAcceptance: [...plan.acceptance],
        mergeMode: plan.merge.mode,
        mergeAfter: [...plan.merge.after],
        mergeAcceptance: plan.merge.mode === "auto" ? [...(plan.merge.acceptance ?? [])] : [],
      },
    },
    filesUnion,
  };
}

const TIDE_ROLE_BY_KIND = Object.freeze({
  implementer: "tide-implementer",
  reviewer: "tide-reviewer",
  verifier: "tide-verifier",
  steward: "tide-steward",
  operator: "tide-operator",
});

function roleOf(plan, roleId) {
  return plan.roles.find((r) => r.id === roleId) ?? null;
}

function tideRoleOf(role) {
  if (!role) return null;
  return TIDE_ROLE_BY_KIND[role.kind] ?? role.id;
}

function roleLines(role) {
  if (!role) return [];
  const perms = role.permissions.length
    ? role.permissions.map((p) => `${p.resource}:${p.actions.join(",")}`).join("; ")
    : "（无额外权限）";
  return [
    `岗位：${role.id}（${role.kind}${role.pack ? ` / pack=${role.pack}` : ""}${role.agent ? ` / agent=${role.agent}` : ""}${role.harness ? ` / harness=${role.harness}` : ""}）`,
    `能力：${role.capabilities.length ? role.capabilities.join(", ") : "（未额外声明）"}`,
    `权限边界：${perms}；不得越权修改白名单外文件、不得改验收判据或预算`,
    ...(role.budget?.maxRounds || role.budget?.maxTokens
      ? [`岗位预算：maxRounds=${role.budget.maxRounds ?? "未限"} maxTokens=${role.budget.maxTokens ?? "未限"}`]
      : []),
  ];
}

function cardPrompt(plan, card, role) {
  const deps = card.needs.length ? card.needs.join(", ") : "无";
  const taskId = planTaskId(plan.planId, card.id);
  const tideClosing = card.kind === "review"
    ? [
      "",
      `Tide 收口（必须落台账，不落 = 这一轮没交卷）：\`node scripts/tide.mjs review-state ${taskId} --verdict pass --reasons "..."\`；判不过就把 --verdict pass 改为 --verdict fail，且 reasons 必须非空（逐条 文件:行号 或 复跑命令）。`,
    ]
    : card.kind === "verify"
      ? [
        "",
        `Tide 收口（必须落台账，不落 = 这一轮没交卷）：\`node scripts/tide-regate.mjs ${taskId} --role verifier\`；退出码 0=pass / 1=block / 2=unknown，原样报告真实输出。`,
      ]
      : [];
  const lines = [
    `[AI 执行计划 ${plan.planId}] 目标：${plan.objective}`,
    "",
    ...roleLines(role),
    "",
    card.kind === "implement" ? `实现思路（按此实施，可自主决定细节）：\n${card.approach}` : `审查/验证重点：\n${card.approach ?? card.title}`,
    "",
    `依赖卡片：${deps}`,
    `计划级完成判据：${plan.acceptance.join("；")}`,
    ...(card.cluster ? [`聚类：${card.cluster}`] : []),
    "",
    "只在本卡白名单与权限边界内工作；完成标准以本卡验收判据和真实输出证据为准。",
    ...tideClosing,
  ];
  return lines.join("\n");
}

function mergePrompt(plan, merge, role) {
  return [
    `[AI 执行计划 ${plan.planId}] 合并/收口：${merge.title}`,
    `目标：${plan.objective}`,
    "",
    ...roleLines(role),
    "",
    `等待前置卡全部完成：${merge.after.join(", ")}`,
    "检查前置卡状态与证据，执行本计划的合并/收口动作，并产出可核对结果；不满足验收时如实说明阻塞，不要伪造完成。",
    `计划级完成判据：${plan.acceptance.join("；")}`,
  ].join("\n");
}

/**
 * Materialize a validated execution plan into a new Tide wave.
 * Returns { ok, applied } or throws (code on error object).
 */
export function materializeExecutionPlan(rawPlan, {
  repo,
  baseSha,
  branch,
  waveId = null,
  fleetId = null,
  capacity = null,
  runCwd = null,
  deadlineSeconds = 1800,
  now = Date.now(),
} = {}) {
  const checked = validateExecutionPlan(rawPlan, { now });
  if (!checked.ok) {
    throw Object.assign(new Error(`执行计划无效：${checked.errors.map((e) => e.message).join("; ")}`), {
      code: "PLAN_INVALID",
      errors: checked.errors,
    });
  }
  const plan = checked.plan;
  if (!repo || !String(repo).trim()) throw Object.assign(new Error("materialize 需要 repo"), { code: "PLAN_MATERIALIZE_ARGS_INVALID" });
  if (!baseSha || !String(baseSha).trim()) throw Object.assign(new Error("materialize 需要 baseSha"), { code: "PLAN_MATERIALIZE_ARGS_INVALID" });
  if (!branch || !String(branch).trim()) throw Object.assign(new Error("materialize 需要 branch"), { code: "PLAN_MATERIALIZE_ARGS_INVALID" });
  if (waveId && getWaveLedger(waveId)) {
    throw Object.assign(new Error(`wave 已存在：${waveId}`), { code: "WAVE_EXISTS", waveId });
  }
  // Pre-check every task id so a duplicate never leaves a half-built wave.
  const plannedTaskIds = plan.cards.map((c) => planTaskId(plan.planId, c.id));
  if (plan.merge.mode === "auto") plannedTaskIds.push(planMergeTaskId(plan.planId));
  for (const id of plannedTaskIds) {
    if (getTask(id)) {
      throw Object.assign(new Error(`任务卡已存在：${id}`), { code: "TASK_DUPLICATE", taskId: id });
    }
  }
  const waveCapacity = Math.max(1, Math.min(Number(capacity ?? plan.budget.maxConcurrent ?? 1) || 1, 18));
  let wave;
  try {
    wave = createWave({ capacity: waveCapacity, customId: waveId || null, fleetId: fleetId || null });
  } catch (e) {
    throw Object.assign(new Error(`创建 wave 失败：${e?.message || e}`), { code: "WAVE_CREATE_FAILED" });
  }
  const repoAbs = path.resolve(String(repo));
  const clusters = plan.clusters.map((cl) => {
    const cardsIn = plan.cards.filter((c) => (c.cluster || "cluster-1") === cl.id);
    const files = [...new Set(cardsIn.flatMap((c) => c.files))];
    return {
      clusterId: cl.id,
      changeIds: [plan.planId],
      targetRepo: repoAbs,
      sharedFiles: files,
      width: 1,
    };
  });
  if (clusters.length) setWaveClusters(wave.waveId, clusters);

  const taskIdByCard = {};
  const taskIds = [];
  const createCard = ({
    taskId, title, prompt, clusterId, files, acceptance, kind, needsIds,
    role, tideRole, priority, deliverable, planCardId, isMerge = false,
  }) => {
    const built = buildTideTaskCard({
      taskId,
      title,
      prompt,
      waveId: wave.waveId,
      clusterId,
      changeId: plan.planId,
      repo: repoAbs,
      baseSha: String(baseSha).trim(),
      branch: String(branch).trim(),
      fileWhitelist: files,
      acceptance,
      deadlineSeconds,
      deliverable,
      ...(runCwd ? { runCwd: path.resolve(runCwd) } : {}),
    });
    built.source.tide[TIDE_CARD_KIND_FIELD] = kind;
    built.source.tide[TIDE_CARD_ROLE_FIELD] = tideRole;
    built.source.tide[TIDE_CARD_NEEDS_FIELD] = needsIds;
    built.source.tide.planId = plan.planId;
    built.source.tide.planCardId = planCardId;
    built.source.tide.planRole = role?.id ?? tideRole;
    built.source.tide.planGoalId = plan.goalId;
    if (role?.pack) built.source.tide[TIDE_CARD_PACK_FIELD] = role.pack;
    if (role?.agent) built.source.tide[TIDE_CARD_AGENT_FIELD] = role.agent;
    if (role?.harness) built.source.tide[TIDE_CARD_HARNESS_FIELD] = role.harness;
    built.source.tide.capabilities = Array.isArray(role?.capabilities) ? role.capabilities : [];
    built.source.tide.permissions = Array.isArray(role?.permissions) ? role.permissions : [];
    if (role?.budget) built.source.tide.planRoleBudget = role.budget;
    if (isMerge) built.source.tide.merge = true;
    built.source.tide.planSource = "execution-plan/1";
    built.source.tide.planPrompt = prompt;
    // `input.prompt` carries the plan-specific block; buildTidePrompt (called
    // when the card is dispatched) wraps identity, whitelist, acceptance and
    // evidence rules around it. Do NOT pre-wrap here: double wrapping made the
    // worker see a nested 「任务说明」 block (measured on plan-run-command-plan).
    built.input.prompt = prompt;
    return registerTideCard(built, { waveId: wave.waveId, priority });
  };

  // Create in wave order so dependencies exist first for readers.
  const ordered = [];
  for (const w of plan.schedule?.waves ?? []) {
    for (const id of w.cards) {
      const c = plan.cards.find((x) => x.id === id);
      if (c) ordered.push(c);
    }
  }
  for (const c of plan.cards) if (!ordered.includes(c)) ordered.push(c);

  for (const card of ordered) {
    const role = roleOf(plan, card.role);
    const taskId = planTaskId(plan.planId, card.id);
    const created = createCard({
      taskId,
      title: card.title,
      prompt: cardPrompt(plan, card, role),
      clusterId: card.cluster,
      files: card.files,
      acceptance: card.acceptance,
      kind: card.kind,
      needsIds: card.needs.map((id) => planTaskId(plan.planId, id)),
      role,
      tideRole: tideRoleOf(role),
      priority: card.priority,
      deliverable: card.files.length ? "required" : "none",
      planCardId: card.id,
    });
    taskIdByCard[card.id] = created.taskId ?? taskId;
    taskIds.push(created.taskId ?? taskId);
  }

  let mergeTaskId = null;
  if (plan.merge.mode === "auto") {
    const role = roleOf(plan, plan.merge.role);
    const afterTaskIds = plan.merge.after.map((id) => taskIdByCard[id] ?? planTaskId(plan.planId, id));
    const files = [...new Set(plan.cards.filter((c) => plan.merge.after.includes(c.id)).flatMap((c) => c.files))];
    const taskId = planMergeTaskId(plan.planId);
    const created = createCard({
      taskId,
      title: plan.merge.title,
      prompt: mergePrompt(plan, plan.merge, role),
      clusterId: "merge",
      files,
      acceptance: plan.merge.acceptance,
      kind: "review",
      needsIds: afterTaskIds,
      role,
      tideRole: PLAN_MERGE_PLACEHOLDER_ROLE,
      priority: plan.merge.priority,
      deliverable: files.length ? "required" : "none",
      planCardId: "merge",
      isMerge: true,
    });
    mergeTaskId = created.taskId ?? taskId;
    taskIds.push(mergeTaskId);
  }

  return {
    ok: true,
    applied: {
      waveId: wave.waveId,
      taskIds,
      taskIdByCard,
      mergeTaskId,
      repo: repoAbs,
      baseSha: String(baseSha).trim(),
      branch: String(branch).trim(),
      fleetId: fleetId || null,
      appliedAt: Number(now),
    },
  };
}

const TIDE_STATUS_MAP = Object.freeze({
  queued: "queued",
  offered: "queued",
  claimed: "running",
  leased: "running",
  running: "running",
  ready: "ready",
  done: "done",
  failed: "failed",
  blocked: "blocked",
  cancelled: "cancelled",
  cancelled_by_budget: "cancelled",
  cancelled_by_user: "cancelled",
});

/**
 * Project Tide ledger rows back onto plan card ids for derivePlanState().
 * Pure over the rows; accepts listTaskLedger(waveId) output.
 */
export function planCardObservations(plan, tasks = []) {
  const byId = new Map(tasks.map((t) => [t.taskId, t]));
  const observations = {};
  const add = (cardId, taskId) => {
    const task = byId.get(taskId);
    if (!task) {
      observations[cardId] = { status: "queued", taskId, rawStatus: null };
      return;
    }
    const raw = String(task.status ?? "queued");
    observations[cardId] = {
      status: TIDE_STATUS_MAP[raw] ?? "queued",
      rawStatus: raw,
      taskId,
      gate: task.gate ?? null,
      evidenceRef: task.evidenceRef ?? null,
    };
  };
  for (const card of plan.cards) add(card.id, planTaskId(plan.planId, card.id));
  if (plan.merge.mode === "auto") add("merge", planMergeTaskId(plan.planId));
  return observations;
}

export default {
  materializeExecutionPlan,
  planCardObservations,
  planTaskId,
  planMergeTaskId,
  planChangeTasks,
  buildPlanChangeRowInput,
  PLAN_MERGE_PLACEHOLDER_ROLE,
};