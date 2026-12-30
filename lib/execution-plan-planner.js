// ── AI 执行计划规划器（planner adapter）──────────────────────────────────────
//
// 把“目标 + 仓库事实 + 角色目录”交给一个可注入的 AI runner，拿回
// execution-plan/1。规划器只负责协议、容错抽取和校验重试；真正的模型调用
// 由调用方决定（CLI 默认走 `facet chat --harness ... --json`，测试注入 fake）。

import { EXECUTION_PLAN_SCHEMA, validateExecutionPlan, summarizeExecutionPlan } from "./execution-plan.js";

export class PlannerError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "PlannerError";
    this.code = code;
    this.details = extra;
  }
}

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function slug(s, fallback = "plan") {
  const out = String(s ?? "").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").slice(0, 48);
  return out || fallback;
}

function acceptanceTextOf(a) {
  if (typeof a === "string") return a.trim();
  if (!isObj(a)) return String(a ?? "").trim();
  const id = a.id ? `${a.id}: ` : "";
  const kind = a.kind ?? "assertion";
  const target = a.target ? ` target=${a.target}` : "";
  const expect = a.expect !== undefined && a.expect !== null ? ` expect=${typeof a.expect === "string" ? a.expect : JSON.stringify(a.expect)}` : "";
  const rubric = a.rubric ? ` rubric=${a.rubric}` : "";
  const text = `${id}${kind}${target}${expect}${rubric}`.trim();
  return text || JSON.stringify(a);
}

function normalizeGoalAcceptance(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list.map(acceptanceTextOf).filter(Boolean);
}

/**
 * Normalize user-supplied goal files (also accepts a goal-loop/1 contract).
 * Returns { ok, errors, goal }.
 */
export function normalizePlanGoalInput(raw) {
  const errors = [];
  if (!isObj(raw)) {
    return { ok: false, errors: [{ code: "GOAL_INPUT_INVALID", message: "goal 必须是 JSON 对象" }], goal: null };
  }
  const src = isObj(raw.goal) ? raw.goal : raw;
  const contract = isObj(src.contract) ? src.contract : {};
  const definition = isObj(contract.definitionOfDone) ? contract.definitionOfDone : {};
  const goalIdRaw = String(src.goalId ?? src.id ?? raw.goalId ?? "").trim();
  const goalId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(goalIdRaw) ? goalIdRaw : slug(goalIdRaw || "goal", "goal").slice(0, 48);
  const title = String(src.title ?? contract.title ?? "").trim();
  const objective = String(src.objective ?? contract.objective ?? contract.summary ?? src.summary ?? src.description ?? "").trim();
  const acceptance = normalizeGoalAcceptance(
    src.acceptance ?? src.definitionOfDone ?? contract.acceptance ?? definition.criteria ?? definition.items ?? [],
  );
  if (!title) errors.push({ code: "GOAL_TITLE_REQUIRED", message: "goal.title 必填" });
  if (!objective) errors.push({ code: "GOAL_OBJECTIVE_REQUIRED", message: "goal.objective 必填" });
  if (acceptance.length === 0) errors.push({ code: "GOAL_ACCEPTANCE_REQUIRED", message: "goal.acceptance 至少一条（可执行判定或验收说明）" });
  const files = Array.isArray(src.files) ? src.files.map(String).filter(Boolean) : [];
  const constraints = Array.isArray(src.constraints) ? src.constraints.map(String).filter(Boolean) : [];
  const notes = String(src.notes ?? "").trim();
  return {
    ok: errors.length === 0,
    errors,
    goal: errors.length === 0 ? {
      goalId,
      title,
      objective,
      acceptance,
      files,
      constraints,
      notes,
      planId: String(src.planId ?? "").trim() || `${goalId}-plan`,
      repo: String(src.repo ?? "").trim() || null,
    } : null,
  };
}

function compactRoleCatalog(roleCatalog) {
  if (!Array.isArray(roleCatalog) || roleCatalog.length === 0) return null;
  return roleCatalog.slice(0, 24).map((r) => {
    if (typeof r === "string") return r;
    if (!isObj(r)) return String(r);
    return {
      id: r.id ?? r.name ?? null,
      kind: r.kind ?? r.role ?? null,
      pack: r.pack ?? null,
      capabilities: Array.isArray(r.capabilities) ? r.capabilities.slice(0, 8) : undefined,
    };
  });
}

/** Build the planner prompt. Kept compact to respect the user's token budget. */
export function buildPlannerPrompt({ goal, repoFacts = null, roleCatalog = null, previousErrors = null }) {
  const input = {
    goal,
    repo: repoFacts ?? {},
    roleCatalog: compactRoleCatalog(roleCatalog),
  };
  const lines = [
    "你是 Tide/Facet 的执行统筹 AI（planner）。只输出一个 JSON 对象，不要 Markdown 代码块或解释。",
    `输出必须是 ${EXECUTION_PLAN_SCHEMA}。`,
    "",
    "硬约束（不满足会被 validator 拒绝）：",
    "1) 小目标默认 executionMode=single_session 且仅 1 张卡；只有 ≥2 个可独立验证且文件不重叠的切片才用 multi_session。",
    "2) roles[].kind ∈ implementer|reviewer|verifier|steward|operator；permissions 必须最小化，resource 禁止 '*'；reviewer/verifier 只能 read/call；implementer 可 read/create/update/call；delete 仅 steward。",
    "3) cards[].kind ∈ implement|review；verify 亦可；implement 卡必须有 approach 与非空 files，且 files 只能是你计划修改的文件范围。",
    "4) 依赖用 needs（卡片 id，无环）。同一波次（无依赖）不得有文件重叠：共享文件请用 needs 串行或合成一张卡。",
    "5) 每张卡的 acceptance 必须是可执行断言数组，kind 可用 command-succeeds（target=命令）、file-contains（target+expect）、output-contains（expect）、artifact-exists（target）、exit-code（expect=数字）、llm-judged（rubric）。不要写空泛验收。",
    "6) merge.mode=auto 时必须给 role（steward 岗位）和可执行 acceptance，after 必须包含全部 implement 卡；也可用 manual/none。",
    "7) 默认把实现/验证步骤直接放进卡片的 approach，由执行会话自主完成；只有真正需要人工把关的 review 才单独建卡。尽量少开会话，但保留必要并行。",
    "8) budget.maxConcurrent 是同时运行会话上限（1..18），maxRounds 是单卡最多重试轮次。",
    "9) 需要周期执行（巡检、盯价、每日汇总）时用顶层 cadence（或单卡 cadence 覆盖）：{every:{number:1..200,unit:'minute'|'hour'|'day'|'week'},anchor?} 或 {cron:'分 时 日 月 周',tz:'<IANA>'};一次性定时用 {at:'<ISO>'}。不写 = 物化后立刻跑一次。周期卡的上游即使重新挂起，下游也按它上一轮 committed 放行。",
    "",
    "输入：",
    JSON.stringify(input),
    "",
    "输出 JSON 结构（字段必须使用这些名字）：",
    JSON.stringify({
      schema: EXECUTION_PLAN_SCHEMA,
      planId: "<slug>",
      goalId: "<goal.goalId>",
      title: "<title>",
      objective: "<objective>",
      acceptance: ["<goal acceptance>"],
      executionMode: "single_session|multi_session",
      cadence: "可选：{every:{number,unit},anchor?} | {cron:'0 9 * * *',tz:'Asia/Shanghai'} | {at:'<ISO>'}；不写 = 一次性",
      roles: [{ id: "implementer", kind: "implementer", pack: null, agent: null, harness: null, capabilities: ["<capability>"], permissions: [{ resource: "repo:<path>", actions: ["read", "update"] }], budget: { maxRounds: 3, maxTokens: null } }],
      cards: [{ id: "c1", title: "<title>", kind: "implement", role: "implementer", cluster: "cluster-1", approach: "<具体怎么做：改哪些文件、关键设计与验证方式>", files: ["<relative path>"], acceptance: [{ id: "a1", kind: "command-succeeds", target: "node --test test/x.test.mjs" }], needs: [], priority: 0, budget: { maxRounds: 3, maxTokens: null } }],
      merge: { mode: "auto|manual|none", role: null, after: [], acceptance: [], title: "合并收口" },
      budget: { maxConcurrent: 1, maxTokens: null, maxRounds: 10 },
      replan: { triggers: ["acceptance_fail", "spec_ambiguity", "file_conflict", "budget_exceeded", "session_lost"] },
    }),
  ];
  if (Array.isArray(previousErrors) && previousErrors.length > 0) {
    lines.push(
      "",
      "上一次输出未通过校验，请修正以下错误后重新输出完整 JSON：",
      JSON.stringify(previousErrors.slice(0, 12)),
    );
  }
  return lines.join("\n");
}

/**
 * Tolerant JSON extraction: strips markdown fences, prose before/after, and
 * returns the first complete JSON object that parses.
 */
export function extractPlannerJson(text) {
  if (isObj(text)) return text;
  if (typeof text !== "string") throw new PlannerError("PLANNER_OUTPUT_INVALID", "planner 输出不是文本或 JSON 对象");
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const tryParse = (candidate) => {
    try {
      const v = JSON.parse(candidate);
      if (isObj(v)) return v;
    } catch { /* keep scanning */ }
    return null;
  };
  const direct = tryParse(s);
  if (direct) return direct;
  // Scan balanced braces (string-aware) for the first parseable object.
  for (let start = s.indexOf("{"); start >= 0; start = s.indexOf("{", start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i += 1) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === "\"") inStr = false;
        continue;
      }
      if (ch === "\"") { inStr = true; continue; }
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          const parsed = tryParse(s.slice(start, i + 1));
          if (parsed) return parsed;
          break;
        }
      }
    }
  }
  throw new PlannerError("PLANNER_OUTPUT_INVALID", "planner 输出中找不到合法 JSON 对象", { sample: s.slice(0, 300) });
}

function runnerText(result) {
  if (typeof result === "string") return result;
  if (isObj(result)) {
    if (typeof result.text === "string") return result.text;
    if (typeof result.output === "string") return result.output;
    if (isObj(result.json)) return result.json;
    if (isObj(result.plan)) return { plan: result.plan };
  }
  throw new PlannerError("PLANNER_OUTPUT_INVALID", "runner 未返回文本或 JSON");
}

function idFromPlanId(raw) {
  const s = String(raw ?? "").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").slice(0, 64);
  return s && /^[a-z0-9]/.test(s) ? s : null;
}

function patchParsedPlan(parsed, goal) {
  if (!isObj(parsed)) return parsed;
  const next = { ...parsed };
  next.schema = next.schema || EXECUTION_PLAN_SCHEMA;
  next.goalId = goal.goalId;
  next.title = typeof next.title === "string" && next.title.trim() ? next.title.trim() : goal.title;
  next.objective = typeof next.objective === "string" && next.objective.trim() ? next.objective.trim() : goal.objective;
  const acc = Array.isArray(next.acceptance) ? next.acceptance.map(acceptanceTextOf).filter(Boolean) : [];
  next.acceptance = acc.length ? acc : goal.acceptance;
  next.planId = idFromPlanId(next.planId || goal.planId) || idFromPlanId(goal.planId) || null;
  return next;
}

async function invokeRunner(runner, prompt, ctx) {
  if (typeof runner === "function") return runner(prompt, ctx);
  if (runner && typeof runner.runTask === "function") return runner.runTask({ prompt, ...ctx }, ctx);
  if (runner && typeof runner.run === "function") return runner.run(prompt, ctx);
  throw new PlannerError("PLANNER_RUNNER_MISSING", "未提供 planner runner（函数或 {run/runTask}）");
}

/**
 * Ask AI to propose an execution plan; validate and retry on malformed output.
 * Returns { ok, plan, summary, attempts, errors?, code? }.
 */
export async function planExecutionWithAI({
  goal,
  repoFacts = {},
  roleCatalog = null,
  runner,
  maxAttempts = 2,
  cwd = process.cwd(),
} = {}) {
  const normalized = normalizePlanGoalInput(goal);
  if (!normalized.ok) {
    return { ok: false, code: "GOAL_INPUT_INVALID", errors: normalized.errors, attempts: 0 };
  }
  const g = normalized.goal;
  let previousErrors = null;
  let lastErrors = [];
  let attempts = 0;
  const limit = Math.max(1, Math.min(5, Number.isInteger(maxAttempts) ? maxAttempts : 2));
  for (let attempt = 1; attempt <= limit; attempt += 1) {
    attempts = attempt;
    const prompt = buildPlannerPrompt({ goal: g, repoFacts, roleCatalog, previousErrors });
    let rawResult;
    try {
      rawResult = await invokeRunner(runner, prompt, { attempt, cwd });
    } catch (e) {
      if (e instanceof PlannerError && e.code === "PLANNER_RUNNER_MISSING") {
        return { ok: false, code: e.code, errors: [{ code: e.code, message: e.message }], attempts };
      }
      // Runner failure (timeout/network/model) is not a plan-validation retry.
      return {
        ok: false,
        code: "PLANNER_RUNNER_FAILED",
        errors: [{ code: "PLANNER_RUNNER_FAILED", message: String(e?.message || e) }],
        attempts,
      };
    }
    let parsed;
    try {
      parsed = extractPlannerJson(runnerText(rawResult));
    } catch (e) {
      lastErrors = [{ code: "PLANNER_OUTPUT_INVALID", message: String(e?.message || e) }];
      previousErrors = lastErrors;
      continue;
    }
    if (isObj(parsed.plan) && !parsed.cards) parsed = parsed.plan;
    const patched = patchParsedPlan(parsed, g);
    const checked = validateExecutionPlan(patched);
    if (checked.ok) {
      return { ok: true, plan: checked.plan, summary: summarizeExecutionPlan(checked.plan), attempts };
    }
    lastErrors = checked.errors;
    previousErrors = checked.errors;
  }
  return { ok: false, code: "PLAN_INVALID", errors: lastErrors, attempts };
}

export default {
  PlannerError,
  normalizePlanGoalInput,
  buildPlannerPrompt,
  extractPlannerJson,
  planExecutionWithAI,
};