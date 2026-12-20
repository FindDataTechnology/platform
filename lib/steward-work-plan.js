// ── Steward work plan: goal → checkable plan, missing deps, deviation options ─
// (openspec: facet-steward-team, task 1.4 / blueprint story us-steward-work-plan)
//
// Pure function leaf module: touches no database, writes no ledger. The real
// runtime wiring (server routes / MCP) is a later change — this module owns
// the judgeable contract only.
//
// Three exported behaviours:
//   1. buildPlan               — goal + tasks → a readable, queryable plan
//                                (task / responsible team or post / time /
//                                dependency) plus a `ledgerEntry` to land on
//                                the user's readable plan ledger. When the plan
//                                references a team that is not installed, a
//                                credential that is not configured, or a
//                                dependency that does not exist, the plan is
//                                explicitly `blocked` — never pretended
//                                scheduled (不假装已排好).
//   2. listMissingDependencies — names every missing item one by one with its
//                                reason and remedy (团队未安装 / 凭据未配 /
//                                依赖缺失 / 依赖成环).
//   3. deviationOptions        — a deviation (timeout / failed /
//                                awaiting-decision) → deviation + reason
//                                spelled out, 2–6 structured options for the
//                                owner to decide. Delegates option/evidence
//                                validation to buildDecisionItem
//                                (lib/steward-team-contract.js) so the rule is
//                                shared with the owner decision lane; never
//                                auto-acts (awaitsOwner:true, actions:[]).
//
// Design notes that must survive edits:
//   - `facts` is the read-face inventory: installedTeams /
//     configuredCredentials (alias: credentials). Entries may be plain strings
//     or objects ({name, installed?:false} / {name, configured?:false}).
//     Missing facts are NOT treated as "everything is fine": absent inventory
//     means referenced teams/credentials cannot be verified and are reported
//     as missing.
//   - Every task carries title + assignee {kind:"team"|"post", name, team?} +
//     due (parseable date/time) + dependsOn. Duplicate ids, self-dependencies
//     and malformed fields are refused (ok:false), never silently repaired.
//   - A post assignee with `team` inherits that team's install dependency;
//     a post without `team` is a steward-internal post (no external team).

import { buildDecisionItem } from "./steward-team-contract.js";

export const PLAN_LEDGER = Object.freeze({
  name: "plan-ledger",
  kind: "work-plan",
  queryBy: "planId",
});

export const ASSIGNEE_KINDS = Object.freeze(["team", "post"]);
export const REQUIRE_KINDS = Object.freeze(["team", "credential"]);
export const DEVIATION_KINDS = Object.freeze(["timeout", "failed", "awaiting-decision"]);
export const DEVIATION_LABELS = Object.freeze({
  timeout: "超时",
  failed: "失败",
  "awaiting-decision": "待拍板",
});

const DEVIATION_ALIASES = Object.freeze({
  timeout: "timeout",
  overdue: "timeout",
  late: "timeout",
  failed: "failed",
  failure: "failed",
  error: "failed",
  "awaiting-decision": "awaiting-decision",
  "pending-decision": "awaiting-decision",
  decision: "awaiting-decision",
});

const DEFAULT_DEVIATION_OPTIONS = Object.freeze({
  timeout: Object.freeze([
    Object.freeze({ value: "wait", label: "再等一个周期" }),
    Object.freeze({ value: "reassign", label: "改派其他团队/岗位" }),
    Object.freeze({ value: "descope", label: "缩减范围先交付" }),
  ]),
  failed: Object.freeze([
    Object.freeze({ value: "retry", label: "重试当前任务" }),
    Object.freeze({ value: "reassign", label: "改派其他团队/岗位" }),
    Object.freeze({ value: "pause", label: "暂停并人工排查" }),
  ]),
  "awaiting-decision": Object.freeze([
    Object.freeze({ value: "decide", label: "现在拍板" }),
    Object.freeze({ value: "defer", label: "暂缓，先跑不受影响的任务" }),
    Object.freeze({ value: "cancel", label: "取消该任务" }),
  ]),
});

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeAssignee(raw, idx) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: `task[${idx}].assignee must be {kind, name}` };
  }
  const kind = str(raw.kind).toLowerCase();
  if (!ASSIGNEE_KINDS.includes(kind)) {
    return { error: `task[${idx}].assignee.kind must be one of ${ASSIGNEE_KINDS.join(", ")}` };
  }
  const name = str(raw.name);
  if (!name) {
    return { error: `task[${idx}].assignee.name is required` };
  }
  if (kind === "post") {
    const team = str(raw.team);
    return { assignee: team ? { kind, name, team } : { kind, name } };
  }
  return { assignee: { kind, name } };
}

function normalizeTask(raw, idx, seenIds) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: `task[${idx}] must be an object` };
  }
  const idRaw = str(raw.id);
  const id = idRaw || `task-${idx + 1}`;
  if (seenIds.has(id)) {
    return { error: `duplicate task id: ${id}` };
  }
  const title = str(raw.title);
  if (!title) {
    return { error: `task[${idx}].title is required` };
  }
  const assignee = normalizeAssignee(raw.assignee, idx);
  if (assignee.error) return { error: assignee.error };

  const due = str(raw.due);
  if (!due) {
    return { error: `task "${id}" needs due (时间)` };
  }
  if (!Number.isFinite(Date.parse(due))) {
    return { error: `task "${id}".due is not a parseable date/time: ${due}` };
  }

  let start = null;
  if (raw.start !== undefined && raw.start !== null) {
    start = str(raw.start);
    if (!start || !Number.isFinite(Date.parse(start))) {
      return { error: `task "${id}".start is not a parseable date/time` };
    }
  }

  const dependsOn = [];
  if (raw.dependsOn !== undefined && raw.dependsOn !== null) {
    if (!Array.isArray(raw.dependsOn)) {
      return { error: `task "${id}".dependsOn must be an array of task ids` };
    }
    const seenDeps = new Set();
    for (const depRaw of raw.dependsOn) {
      const dep = str(depRaw);
      if (!dep) {
        return { error: `task "${id}".dependsOn entries must be non-empty task ids` };
      }
      if (dep === id) {
        return { error: `task "${id}" cannot depend on itself` };
      }
      if (seenDeps.has(dep)) continue;
      seenDeps.add(dep);
      dependsOn.push(dep);
    }
  }

  const credentials = [];
  if (raw.credentials !== undefined && raw.credentials !== null) {
    if (!Array.isArray(raw.credentials)) {
      return { error: `task "${id}".credentials must be an array of credential names` };
    }
    for (const credRaw of raw.credentials) {
      const cred = str(credRaw);
      if (!cred) {
        return { error: `task "${id}".credentials entries must be non-empty names` };
      }
      if (!credentials.includes(cred)) credentials.push(cred);
    }
  }

  const requires = [];
  if (raw.requires !== undefined && raw.requires !== null) {
    if (!Array.isArray(raw.requires)) {
      return { error: `task "${id}".requires must be an array of {kind, name}` };
    }
    for (const [ri, req] of raw.requires.entries()) {
      if (!req || typeof req !== "object" || Array.isArray(req)) {
        return { error: `task "${id}".requires[${ri}] must be {kind, name}` };
      }
      const kind = str(req.kind).toLowerCase();
      if (!REQUIRE_KINDS.includes(kind)) {
        return { error: `task "${id}".requires[${ri}].kind must be one of ${REQUIRE_KINDS.join(", ")}` };
      }
      const name = str(req.name);
      if (!name) {
        return { error: `task "${id}".requires[${ri}].name is required` };
      }
      if (kind === "credential") {
        if (!credentials.includes(name)) credentials.push(name);
      } else if (!requires.some((r) => r.kind === kind && r.name === name)) {
        requires.push({ kind, name });
      }
    }
  }

  return {
    task: {
      id,
      title,
      assignee: assignee.assignee,
      ...(start ? { start } : {}),
      due,
      dependsOn,
      credentials,
      requires,
    },
  };
}

// Task ids that sit on at least one dependsOn cycle (back-edge on the DFS stack).
function findCyclicTaskIds(tasks) {
  const ids = new Set();
  for (const task of tasks) {
    if (task && typeof task === "object" && typeof task.id === "string" && task.id) ids.add(task.id);
  }
  const deps = new Map();
  for (const task of tasks) {
    if (!task || typeof task !== "object") continue;
    const list = Array.isArray(task.dependsOn) ? task.dependsOn : [];
    deps.set(task.id, list.filter((d) => typeof d === "string" && ids.has(d)));
  }
  const state = new Map(); // 1 = visiting, 2 = done
  const cyclic = new Set();

  function visit(id, stack) {
    state.set(id, 1);
    stack.push(id);
    for (const dep of deps.get(id) || []) {
      if (!state.has(dep)) {
        visit(dep, stack);
      } else if (state.get(dep) === 1) {
        const at = stack.indexOf(dep);
        for (let i = at; i < stack.length; i += 1) cyclic.add(stack[i]);
      }
    }
    stack.pop();
    state.set(id, 2);
  }

  for (const id of ids) {
    if (!state.has(id)) visit(id, []);
  }
  return cyclic;
}

function normalizeFacts(facts) {
  const installedTeams = new Set();
  const configuredCredentials = new Set();
  if (!facts || typeof facts !== "object" || Array.isArray(facts)) {
    return { installedTeams, configuredCredentials };
  }
  const teams = Array.isArray(facts.installedTeams) ? facts.installedTeams : [];
  for (const entry of teams) {
    if (typeof entry === "string") {
      const name = entry.trim();
      if (name) installedTeams.add(name);
      continue;
    }
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const name = str(entry.name) || str(entry.title) || str(entry.id);
      if (name && entry.installed !== false) installedTeams.add(name);
    }
  }
  const creds = Array.isArray(facts.configuredCredentials)
    ? facts.configuredCredentials
    : Array.isArray(facts.credentials)
      ? facts.credentials
      : [];
  for (const entry of creds) {
    if (typeof entry === "string") {
      const name = entry.trim();
      if (name) configuredCredentials.add(name);
      continue;
    }
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const name = str(entry.name) || str(entry.id);
      if (name && entry.configured !== false && entry.present !== false) configuredCredentials.add(name);
    }
  }
  return { installedTeams, configuredCredentials };
}

/**
 * Name every missing dependency of a plan one by one, each with a concrete
 * remedy.
 *
 * Input:
 *   plan  — a normalized plan ({id, goal, tasks:[...]}) OR a buildPlan result
 *           ({ ok:true, plan, ... }). Each task:
 *           { id, title, assignee:{kind:"team"|"post", name, team?}, due,
 *             dependsOn:[taskId], credentials:[name], requires:[{kind,name}] }
 *   facts — read-face inventory (optional):
 *           { installedTeams: [string | {name, installed?}],
 *             configuredCredentials / credentials: [string | {name, configured?}] }
 *           Missing facts = nothing verified → referenced teams/credentials
 *           are reported missing (never "assume installed").
 *
 * Returns { ok:true, missing:[{kind, ref, taskId, reason, remedy}], count,
 *           ready } — or { ok:false, error, missing:[], count:0, ready:false }.
 */
export function listMissingDependencies(planInput, facts) {
  const plan =
    planInput && typeof planInput === "object" && !Array.isArray(planInput) && planInput.plan
      ? planInput.plan
      : planInput;
  if (!plan || typeof plan !== "object" || Array.isArray(plan) || !Array.isArray(plan.tasks)) {
    return { ok: false, error: "plan must be an object with a tasks array", missing: [], count: 0, ready: false };
  }
  const { installedTeams, configuredCredentials } = normalizeFacts(facts);
  const taskIds = new Set();
  for (const task of plan.tasks) {
    if (task && typeof task === "object" && typeof task.id === "string" && task.id) taskIds.add(task.id);
  }

  const missing = [];
  const seen = new Set();
  const push = (item) => {
    const key = `${item.kind}|${item.ref}|${item.taskId ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    missing.push(item);
  };

  for (const task of plan.tasks) {
    if (!task || typeof task !== "object") continue;
    const taskId = typeof task.id === "string" ? task.id : null;

    const assignee = task.assignee;
    if (assignee && typeof assignee === "object") {
      if (assignee.kind === "team" && !installedTeams.has(assignee.name)) {
        push({
          kind: "team",
          ref: assignee.name,
          taskId,
          reason: "团队未安装",
          remedy: `安装团队「${assignee.name}」（经用户确认后走既有安装链 POST /api/fleets/from-template）`,
        });
      }
      if (assignee.kind === "post" && assignee.team && !installedTeams.has(assignee.team)) {
        push({
          kind: "team",
          ref: assignee.team,
          taskId,
          reason: "团队未安装",
          remedy: `安装团队「${assignee.team}」（岗位「${assignee.name}」所属团队，经用户确认后走既有安装链 POST /api/fleets/from-template）`,
        });
      }
    }

    for (const req of Array.isArray(task.requires) ? task.requires : []) {
      if (req && req.kind === "team" && !installedTeams.has(req.name)) {
        push({
          kind: "team",
          ref: req.name,
          taskId,
          reason: "团队未安装",
          remedy: `安装团队「${req.name}」（经用户确认后走既有安装链 POST /api/fleets/from-template）`,
        });
      }
    }

    for (const cred of Array.isArray(task.credentials) ? task.credentials : []) {
      if (!configuredCredentials.has(cred)) {
        push({
          kind: "credential",
          ref: cred,
          taskId,
          reason: "凭据未配",
          remedy: `配置凭据「${cred}」（在模型凭证 / 连接器配置中补齐后重试）`,
        });
      }
    }

    for (const dep of Array.isArray(task.dependsOn) ? task.dependsOn : []) {
      if (!taskIds.has(dep)) {
        push({
          kind: "dependency",
          ref: dep,
          taskId,
          reason: "依赖缺失",
          remedy: `补建被依赖任务「${dep}」，或从任务「${taskId ?? ""}」的 dependsOn 中移除`,
        });
      }
    }
  }

  for (const id of findCyclicTaskIds(plan.tasks)) {
    push({
      kind: "dependency",
      ref: id,
      taskId: id,
      reason: "依赖成环",
      remedy: `打破循环依赖：调整任务「${id}」及其依赖链的 dependsOn`,
    });
  }

  return { ok: true, missing, count: missing.length, ready: missing.length === 0 };
}

/**
 * Turn a goal + task inputs into a readable, queryable plan and its ledger
 * entry.
 *
 * Input:
 *   { goal, id?, owner?, createdAt?, facts?, tasks:[
 *       { id?, title, assignee:{ kind:"team"|"post", name, team? },
 *         start?, due, dependsOn?, credentials?, requires?:[{kind,name}] }
 *   ] }
 *
 * Returns:
 *   ok:true  → { ok:true, plan:{id, goal, tasks, status, ready},
 *                ledgerEntry:{ kind:"work-plan", ledger:"plan-ledger",
 *                  queryBy:"planId", planId, goal, status, ready, taskCount,
 *                  tasks, missingDependencies, createdAt? },
 *                missingDependencies, ready, scheduled, status,
 *                notice? (only when blocked) }
 *   ok:false → { ok:false, error } — malformed goal/tasks are refused.
 *
 * `ready:false` / `status:"blocked"` / `scheduled:false` whenever any
 * referenced team is not installed, credential not configured, or dependency
 * missing — the plan is never presented as scheduled (不假装已排好).
 */
export function buildPlan(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "plan input must be an object with goal and tasks" };
  }
  const goal = str(input.goal);
  if (!goal) {
    return { ok: false, error: "goal is required" };
  }
  if (!Array.isArray(input.tasks) || input.tasks.length === 0) {
    return { ok: false, error: "tasks must be a non-empty array" };
  }

  const seenIds = new Set();
  const tasks = [];
  for (let i = 0; i < input.tasks.length; i += 1) {
    const res = normalizeTask(input.tasks[i], i, seenIds);
    if (res.error) return { ok: false, error: res.error };
    seenIds.add(res.task.id);
    tasks.push(res.task);
  }

  const id = str(input.id) || `plan-${tasks.length}`;
  const plan = {
    id,
    goal,
    ...(str(input.createdAt) ? { createdAt: str(input.createdAt) } : {}),
    ...(str(input.owner) ? { owner: str(input.owner) } : {}),
    tasks,
  };

  const deps = listMissingDependencies(plan, input.facts);
  if (!deps.ok) return { ok: false, error: deps.error };

  const ready = deps.ready;
  const status = ready ? "scheduled" : "blocked";
  const ledgerEntry = {
    kind: PLAN_LEDGER.kind,
    ledger: PLAN_LEDGER.name,
    queryBy: PLAN_LEDGER.queryBy,
    planId: plan.id,
    goal: plan.goal,
    status,
    ready,
    taskCount: tasks.length,
    tasks: plan.tasks,
    missingDependencies: deps.missing,
    ...(plan.createdAt ? { createdAt: plan.createdAt } : {}),
  };

  return {
    ok: true,
    plan: { ...plan, status, ready },
    ledgerEntry,
    missingDependencies: deps.missing,
    ready,
    scheduled: ready,
    status,
    ...(ready
      ? {}
      : { notice: `未排好：缺 ${deps.missing.length} 项依赖（见 missingDependencies 的逐条补法）` }),
  };
}

/**
 * Explain a plan deviation (timeout / failed / awaiting-decision) and give the
 * owner 2–6 structured options to decide.
 *
 * Input:
 *   { kind, reason, taskId?, planId?, evidence?, options?, severity?, id? }
 *   kind    — timeout | failed | awaiting-decision (aliases: overdue / late,
 *             failure / error, pending-decision / decision).
 *   reason  — REQUIRED non-empty: why the deviation happened (说清原因).
 *   evidence— optional traceable refs; when omitted it is derived from
 *             planId / taskId. No evidence, no planId and no taskId → refused.
 *   options — optional custom [{value,label}] (2–6); omitted → per-kind
 *             defaults (3 options).
 *
 * Returns:
 *   ok:true  → { ok:true, deviation:{kind,label,reason,taskId,planId},
 *                summary, options, decisionItem, awaitsOwner:true, actions:[] }
 *   ok:false → { ok:false, error } — unknown kind, blank reason, bad options
 *              (outside 2–6 / duplicates / missing label), or no traceable ref.
 */
export function deviationOptions(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "deviation must be an object with kind and reason" };
  }
  const kindRaw = str(input.kind).toLowerCase();
  const kind = DEVIATION_ALIASES[kindRaw];
  if (!kind) {
    return {
      ok: false,
      error: `unknown deviation kind: ${kindRaw || "(empty)"} — expected one of ${DEVIATION_KINDS.join(", ")}`,
    };
  }
  const reason = str(input.reason);
  if (!reason) {
    return { ok: false, error: "deviation.reason is required — a deviation must say what happened and why" };
  }

  const taskId = str(input.taskId) || null;
  const planId = str(input.planId) || null;

  let evidence = input.evidence;
  if (evidence === undefined || evidence === null) {
    const derived = [];
    if (planId) derived.push({ kind: "plan", ref: planId });
    if (taskId) derived.push({ kind: "task", ref: taskId });
    if (derived.length > 0) evidence = derived;
  }
  if (evidence === undefined || evidence === null) {
    return {
      ok: false,
      error: "deviation needs traceable evidence — provide evidence, planId or taskId",
    };
  }

  const label = DEVIATION_LABELS[kind];
  const scope = taskId ? `任务「${taskId}」` : planId ? `计划「${planId}」` : "计划";
  const summary = `计划偏离（${label}）：${scope}${reason}`;
  const question = `${summary}。请拍板如何处理？`;

  const options =
    input.options !== undefined && input.options !== null
      ? input.options
      : DEFAULT_DEVIATION_OPTIONS[kind].map((o) => ({ ...o }));

  const built = buildDecisionItem({
    ...(str(input.id) ? { id: str(input.id) } : taskId ? { id: `dev:${taskId}:${kind}` } : {}),
    question,
    options,
    evidence,
    ...(input.severity !== undefined ? { severity: input.severity } : {}),
  });
  if (!built.ok) {
    return { ok: false, error: built.error };
  }

  return {
    ok: true,
    deviation: { kind, label, reason, taskId, planId },
    summary,
    options: built.item.options,
    decisionItem: built.item,
    awaitsOwner: true,
    actions: [],
  };
}