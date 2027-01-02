// ── Goal Loop pure core (goal-loop/1) ───────────────────────────────────────
//
// A Facet-level goal-driven self-iteration control plane. Tide is the first
// consumer, but nothing in this module names Tide: a goal contract, a ranked
// queue of evidence-backed candidates, durable rounds with a two-level loop
// (local convergence → CI authoritative gate), and deterministic stop/pause
// decisions with a human-readable decision packet.
//
// This file is pure data + logic (no fs / no db / no clock except injected now)
// so the whole state machine can be pinned without a database or network.

import { ARTIFACT_AUDIENCES, ARTIFACT_KINDS } from "./artifact-ledger.js";

export const GOAL_LOOP_SCHEMA = "goal-loop/1";
export const GOAL_LOOP_ROUND_SCHEMA = "goal-loop-round/1";
export const GOAL_LOOP_DECISION_SCHEMA = "goal-loop-decision/1";
export const GOAL_LOOP_STATS_SCHEMA = "goal-loop-stats/1";

export const GOAL_STATUSES = Object.freeze(["active", "paused", "completed"]);
export const GOAL_ROUND_STATUSES = Object.freeze([
  "local_converging",
  "ci_pending",
  "deploy_pending",
  "verified",
  "paused",
  "abandoned",
  "cancelled",
]);
export const OPEN_ROUND_STATUSES = Object.freeze(["local_converging", "ci_pending", "deploy_pending"]);
export const GOAL_ROUND_EVENT_TYPES = Object.freeze([
  "local_attempt_failed",
  "local_green",
  "ci_red",
  "ci_green",
  "deploy_green",
  "deploy_red",
  "harness_blocked",
  "node_failover",
  "agent_blocked",
  "abandon",
  "pause",
]);

export const DEFAULT_GOAL_BUDGET = Object.freeze({
  maxRounds: 10,
  maxLocalAttemptsPerRound: 4,
  maxCiRetriesPerRound: 2,
  maxNoProgressRounds: 2,
});

export const DEFAULT_GOAL_AUTONOMY = Object.freeze({
  reversibleOnly: true,
  allowPush: false,
  allowDeploy: false,
  allowIrreversible: false,
});

export const DEFAULT_GOAL_STOP_CONDITIONS = Object.freeze({
  onBudgetExhausted: "pause",
  onRepeatedCiRed: "pause",
  onNoProgress: "pause",
  onAmbiguousGoal: "pause",
});

export const DEFAULT_GOAL_VERIFICATION = Object.freeze({
  localCommand: null,
  ciCommand: null,
  timeoutMs: 600_000,
});

// L4 bounded deployment: staging / canary only. Production promotion and any
// irreversible operation remain out of scope (autonomy.allowIrreversible is
// still rejected). Commands receive FACET_DEPLOY_SHA / FACET_DEPLOY_PHASE /
// FACET_DEPLOY_CANARY_PERCENT and must be idempotent per (sha, phase).
export const DEFAULT_GOAL_DEPLOYMENT = Object.freeze({
  environment: "staging",
  deployCommand: null,
  rollbackCommand: null,
  healthUrl: null,
  healthCommand: null,
  healthShaField: "buildSha",
  timeoutMs: 300_000,
  healthTimeoutMs: 60_000,
  canary: null,
});
const MAX_DEPLOY_TIMEOUT_MS = 3_600_000;
const DEPLOYMENT_KEYS = new Set(Object.keys(DEFAULT_GOAL_DEPLOYMENT));
const DEPLOYMENT_CANARY_KEYS = new Set([
  "percent",
  "deployCommand",
  "rollbackCommand",
  "promoteCommand",
  "healthUrl",
  "healthCommand",
  "healthShaField",
]);

export const GOAL_ARTIFACT_REQUIRED_STATUSES = Object.freeze(["draft", "in_review", "approved", "published"]);

export const DEFAULT_GOAL_ARTIFACT_REQUIREMENT = Object.freeze({
  requiredStatus: "published",
  requireFresh: true,
  minRevision: 1,
});

export const DEFAULT_GOAL_EXECUTION = Object.freeze({
  space: null,
  project: null,
  node: null,
  // Optional multi-node pool: one goal's rounds rotate across `nodes` (round N
  // runs on nodes[(N-1) % nodes.length]) so several machines share one goal.
  // An explicit `node` (contract or --node flag) still pins every round to it.
  nodes: [],
  // How many rounds of ONE goal may be open at the same time. 1 keeps the
  // classic single-round loop; >1 lets a multi-node pool run several candidates
  // in parallel, one machine per round.
  maxParallel: 1,
  repo: null,
  role: null,
  workerCapabilities: [],
  allowedHarnesses: [],
  maxTokens: null,
  deadlineSeconds: 1800,
});

const MAX_VERIFICATION_TIMEOUT_MS = 3_600_000;
const MAX_DEADLINE_SECONDS = 86_400;
const GOAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
const CANDIDATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,79}$/;
const GOAL_CONTRACT_KEYS = new Set([
  "schema",
  "goalId",
  "space",
  "title",
  "objective",
  "definitionOfDone",
  "nonGoals",
  "budget",
  "autonomy",
  "stopConditions",
  "verification",
  "deployment",
  "execution",
  "artifacts",
  "candidates",
  "metadata",
]);
const VERIFICATION_KEYS = new Set(Object.keys(DEFAULT_GOAL_VERIFICATION));
const EXECUTION_KEYS = new Set(Object.keys(DEFAULT_GOAL_EXECUTION));
const GOAL_ARTIFACT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/;
const GOAL_ARTIFACT_KEYS = new Set([
  "id",
  "title",
  "description",
  "kind",
  "audience",
  "path",
  "requiredStatus",
  "requireFresh",
  "minRevision",
  "sources",
  "evidence",
  "tags",
]);

export class GoalLoopError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "GoalLoopError";
    this.code = code;
    if (details && Object.keys(details).length) this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new GoalLoopError(code, message, details);
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function toIso(now) {
  const n = now instanceof Date ? now.getTime() : Number(now);
  return new Date(Number.isFinite(n) ? n : Date.now()).toISOString();
}

function stringList(raw, { name, required = false, allowEmpty = true } = {}) {
  if (raw === undefined || raw === null) {
    if (required) fail("GOAL_CONTRACT_INVALID", `${name} 必填`);
    return [];
  }
  const list = typeof raw === "string" ? [raw] : raw;
  if (!Array.isArray(list)) fail("GOAL_CONTRACT_INVALID", `${name} 必须是字符串数组`);
  const out = list.map((item) => {
    if (!nonEmptyString(item)) fail("GOAL_CONTRACT_INVALID", `${name} 每项必须是非空字符串`);
    return item.trim();
  });
  if (required && out.length === 0) fail("GOAL_CONTRACT_INVALID", `${name} 不能为空`);
  if (!allowEmpty && out.length === 0) fail("GOAL_CONTRACT_INVALID", `${name} 不能为空`);
  return out;
}

function normalizeBudget(raw) {
  if (raw === undefined) return { ...DEFAULT_GOAL_BUDGET };
  if (!isPlainObject(raw)) fail("GOAL_CONTRACT_INVALID", "budget 必须是对象");
  const b = { ...DEFAULT_GOAL_BUDGET, ...raw };
  const positiveInt = (key, min = 1) => {
    if (!Number.isInteger(b[key]) || b[key] < min) {
      fail("GOAL_CONTRACT_INVALID", `budget.${key} 必须是 >= ${min} 的整数`, { [key]: b[key] });
    }
  };
  positiveInt("maxRounds", 1);
  positiveInt("maxLocalAttemptsPerRound", 1);
  positiveInt("maxCiRetriesPerRound", 0);
  positiveInt("maxNoProgressRounds", 1);
  return {
    maxRounds: b.maxRounds,
    maxLocalAttemptsPerRound: b.maxLocalAttemptsPerRound,
    maxCiRetriesPerRound: b.maxCiRetriesPerRound,
    maxNoProgressRounds: b.maxNoProgressRounds,
  };
}

function normalizeAutonomy(raw) {
  if (raw === undefined) return { ...DEFAULT_GOAL_AUTONOMY };
  if (!isPlainObject(raw)) fail("GOAL_CONTRACT_INVALID", "autonomy 必须是对象");
  const a = { ...DEFAULT_GOAL_AUTONOMY, ...raw };
  for (const key of Object.keys(DEFAULT_GOAL_AUTONOMY)) {
    if (typeof a[key] !== "boolean") fail("GOAL_CONTRACT_INVALID", `autonomy.${key} 必须是布尔值`);
  }
  if (a.allowIrreversible) {
    fail("GOAL_IRREVERSIBLE_NOT_ALLOWED", "不允许无人介入的不可逆操作（autonomy.allowIrreversible 必须为 false）");
  }
  // allowDeploy is only meaningful together with an explicit staging
  // deployment block; normalizeGoalContract enforces the pairing and rejects
  // anything that targets production. Production rollout remains L5.
  return {
    reversibleOnly: a.reversibleOnly,
    allowPush: a.allowPush,
    allowDeploy: a.allowDeploy,
    allowIrreversible: false,
  };
}

function normalizeStopConditions(raw) {
  if (raw === undefined) return { ...DEFAULT_GOAL_STOP_CONDITIONS };
  if (!isPlainObject(raw)) fail("GOAL_CONTRACT_INVALID", "stopConditions 必须是对象");
  const allowedKeys = new Set(Object.keys(DEFAULT_GOAL_STOP_CONDITIONS));
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) fail("GOAL_CONTRACT_INVALID", `stopConditions 未知字段 ${key}`);
  }
  const s = { ...DEFAULT_GOAL_STOP_CONDITIONS, ...raw };
  for (const key of allowedKeys) {
    if (s[key] !== "pause" && s[key] !== "escalate") {
      fail("GOAL_CONTRACT_INVALID", `stopConditions.${key} 必须是 pause 或 escalate`);
    }
  }
  return { ...s };
}

function optionalCommand(value, name) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !value.trim()) {
    fail("GOAL_CONTRACT_INVALID", `${name} 必须是非空字符串或 null`);
  }
  return value.trim();
}

export function normalizeGoalVerification(raw) {
  if (raw === undefined || raw === null) return { ...DEFAULT_GOAL_VERIFICATION };
  if (!isPlainObject(raw)) fail("GOAL_CONTRACT_INVALID", "verification 必须是对象");
  for (const key of Object.keys(raw)) {
    if (!VERIFICATION_KEYS.has(key)) fail("GOAL_CONTRACT_INVALID", `verification 未知字段 ${key}`);
  }
  const merged = { ...DEFAULT_GOAL_VERIFICATION, ...raw };
  const timeoutMs = Number(merged.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_VERIFICATION_TIMEOUT_MS) {
    fail("GOAL_CONTRACT_INVALID", `verification.timeoutMs 必须是 1..${MAX_VERIFICATION_TIMEOUT_MS} 的整数`);
  }
  return {
    localCommand: optionalCommand(raw.localCommand, "verification.localCommand"),
    ciCommand: optionalCommand(raw.ciCommand, "verification.ciCommand"),
    timeoutMs,
  };
}

function optionalHealthUrl(value, name) {
  if (value === undefined || value === null) return null;
  if (!nonEmptyString(value)) fail("GOAL_CONTRACT_INVALID", `${name} 必须是非空 http(s) URL 或 null`);
  const trimmed = value.trim();
  let parsed = null;
  try {
    parsed = new URL(trimmed);
  } catch {
    parsed = null;
  }
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    fail("GOAL_CONTRACT_INVALID", `${name} 必须是合法的 http(s) URL`, { value: trimmed });
  }
  return trimmed;
}

function normalizeHealthShaField(value, name, fallback = "buildSha") {
  if (value === undefined || value === null) return fallback;
  if (!nonEmptyString(value) || !/^[A-Za-z0-9_.-]+$/.test(value.trim())) {
    fail("GOAL_CONTRACT_INVALID", `${name} 必须是非空的响应字段名（字母数字 . _ -）`);
  }
  return value.trim();
}

function normalizeGoalDeploymentCanary(raw, parent) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) fail("GOAL_CONTRACT_INVALID", "deployment.canary 必须是对象或 null");
  for (const key of Object.keys(raw)) {
    if (!DEPLOYMENT_CANARY_KEYS.has(key)) fail("GOAL_CONTRACT_INVALID", `deployment.canary 未知字段 ${key}`);
  }
  const percent = raw.percent;
  if (typeof percent !== "number" || !Number.isInteger(percent) || percent < 1 || percent > 99) {
    fail("GOAL_CONTRACT_INVALID", "deployment.canary.percent 必须是 1..99 的整数", { percent: raw.percent });
  }
  return {
    percent,
    deployCommand: optionalString(raw.deployCommand, "deployment.canary.deployCommand"),
    rollbackCommand: optionalString(raw.rollbackCommand, "deployment.canary.rollbackCommand"),
    promoteCommand: optionalString(raw.promoteCommand, "deployment.canary.promoteCommand"),
    healthUrl: optionalHealthUrl(raw.healthUrl, "deployment.canary.healthUrl"),
    healthCommand: optionalString(raw.healthCommand, "deployment.canary.healthCommand"),
    healthShaField: normalizeHealthShaField(raw.healthShaField, "deployment.canary.healthShaField", parent.healthShaField),
  };
}

export function normalizeGoalDeployment(raw) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) fail("GOAL_CONTRACT_INVALID", "deployment 必须是对象或 null");
  for (const key of Object.keys(raw)) {
    if (!DEPLOYMENT_KEYS.has(key)) fail("GOAL_CONTRACT_INVALID", `deployment 未知字段 ${key}`);
  }
  const environment = nonEmptyString(raw.environment) ? raw.environment.trim() : "staging";
  if (environment !== "staging") {
    fail("GOAL_DEPLOY_ENV_NOT_ALLOWED", "L4 只允许自动部署到 staging（production 发布需要 L5 策略）", { environment: raw.environment });
  }
  const deployCommand = optionalString(raw.deployCommand, "deployment.deployCommand");
  if (!deployCommand) fail("GOAL_CONTRACT_INVALID", "deployment.deployCommand 必填");
  const rollbackCommand = optionalString(raw.rollbackCommand, "deployment.rollbackCommand");
  const healthUrl = optionalHealthUrl(raw.healthUrl, "deployment.healthUrl");
  const healthCommand = optionalString(raw.healthCommand, "deployment.healthCommand");
  if (!healthUrl && !healthCommand) {
    fail("GOAL_CONTRACT_INVALID", "deployment 需要 healthUrl 或 healthCommand 作为独立健康门禁");
  }
  const healthShaField = normalizeHealthShaField(raw.healthShaField, "deployment.healthShaField", "buildSha");
  const timeoutRaw = raw.timeoutMs ?? DEFAULT_GOAL_DEPLOYMENT.timeoutMs;
  const healthTimeoutRaw = raw.healthTimeoutMs ?? DEFAULT_GOAL_DEPLOYMENT.healthTimeoutMs;
  const timeoutMs = Number(timeoutRaw);
  const healthTimeoutMs = Number(healthTimeoutRaw);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_DEPLOY_TIMEOUT_MS) {
    fail("GOAL_CONTRACT_INVALID", `deployment.timeoutMs 必须是 1000..${MAX_DEPLOY_TIMEOUT_MS} 的整数`);
  }
  if (!Number.isInteger(healthTimeoutMs) || healthTimeoutMs < 1000 || healthTimeoutMs > MAX_DEPLOY_TIMEOUT_MS) {
    fail("GOAL_CONTRACT_INVALID", `deployment.healthTimeoutMs 必须是 1000..${MAX_DEPLOY_TIMEOUT_MS} 的整数`);
  }
  const canary = normalizeGoalDeploymentCanary(raw.canary, { healthShaField });
  return {
    environment,
    deployCommand,
    rollbackCommand,
    healthUrl,
    healthCommand,
    healthShaField,
    timeoutMs,
    healthTimeoutMs,
    canary,
  };
}

function optionalString(value, name) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !value.trim()) {
    fail("GOAL_CONTRACT_INVALID", `${name} 必须是非空字符串或 null`);
  }
  return value.trim();
}

export const MAX_GOAL_PARALLEL = 8;

function parallelLimitOf(value, name) {
  if (value === undefined || value === null || value === "") return 1;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
    fail("GOAL_CONTRACT_INVALID", `${name} 必须是 ≥1 的整数`);
  }
  if (n > MAX_GOAL_PARALLEL) fail("GOAL_CONTRACT_INVALID", `${name} 不能超过 ${MAX_GOAL_PARALLEL}`);
  return n;
}

function optionalStringList(value, name) {
  if (value === undefined || value === null) return [];
  return stringList(value, { name });
}

export function normalizeGoalExecution(raw) {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_GOAL_EXECUTION, nodes: [], maxParallel: 1, workerCapabilities: [], allowedHarnesses: [] };
  }
  if (!isPlainObject(raw)) fail("GOAL_CONTRACT_INVALID", "execution 必须是对象");
  for (const key of Object.keys(raw)) {
    if (!EXECUTION_KEYS.has(key)) fail("GOAL_CONTRACT_INVALID", `execution 未知字段 ${key}`);
  }
  const merged = { ...DEFAULT_GOAL_EXECUTION, ...raw };
  let maxTokens = null;
  if (merged.maxTokens !== undefined && merged.maxTokens !== null) {
    maxTokens = Number(merged.maxTokens);
    if (!Number.isInteger(maxTokens) || maxTokens < 100) {
      fail("GOAL_CONTRACT_INVALID", "execution.maxTokens 必须是 >= 100 的整数或 null");
    }
  }
  const deadlineSeconds = Number(merged.deadlineSeconds);
  if (!Number.isInteger(deadlineSeconds) || deadlineSeconds < 1 || deadlineSeconds > MAX_DEADLINE_SECONDS) {
    fail("GOAL_CONTRACT_INVALID", `execution.deadlineSeconds 必须是 1..${MAX_DEADLINE_SECONDS} 的整数`);
  }
  return {
    space: optionalString(raw.space, "execution.space"),
    project: optionalString(raw.project, "execution.project"),
    node: optionalString(raw.node, "execution.node"),
    nodes: optionalStringList(raw.nodes, "execution.nodes"),
    maxParallel: parallelLimitOf(raw.maxParallel, "execution.maxParallel"),
    repo: optionalString(raw.repo, "execution.repo"),
    role: optionalString(raw.role, "execution.role"),
    workerCapabilities: optionalStringList(raw.workerCapabilities, "execution.workerCapabilities"),
    allowedHarnesses: optionalStringList(raw.allowedHarnesses, "execution.allowedHarnesses"),
    maxTokens,
    deadlineSeconds,
  };
}

export function normalizeGoalArtifactRequirement(raw, { index = 0 } = {}) {
  if (!isPlainObject(raw)) fail("GOAL_CONTRACT_INVALID", `artifacts[${index}] 必须是对象`);
  for (const key of Object.keys(raw)) {
    if (!GOAL_ARTIFACT_KEYS.has(key)) fail("GOAL_CONTRACT_INVALID", `artifacts[${index}] 未知字段 ${key}`);
  }
  const id = nonEmptyString(raw.id) ? raw.id.trim() : "";
  if (!GOAL_ARTIFACT_ID_RE.test(id)) {
    fail("GOAL_CONTRACT_INVALID", `artifacts[${index}].id 不合法（2-120 位字母数字开头，允许 . _ : -）`, { artifactId: raw.id });
  }
  const title = raw.title === undefined || raw.title === null ? null : optionalString(raw.title, `artifacts[${index}].title`);
  const description =
    raw.description === undefined || raw.description === null
      ? null
      : optionalString(raw.description, `artifacts[${index}].description`);
  let kind = null;
  if (raw.kind !== undefined && raw.kind !== null) {
    if (!nonEmptyString(raw.kind) || !ARTIFACT_KINDS.includes(raw.kind.trim())) {
      fail("GOAL_CONTRACT_INVALID", `artifacts[${index}].kind 不在 ${ARTIFACT_KINDS.join("/")} 内`, { kind: raw.kind });
    }
    kind = raw.kind.trim();
  }
  let audience = null;
  if (raw.audience !== undefined && raw.audience !== null) {
    if (!nonEmptyString(raw.audience) || !ARTIFACT_AUDIENCES.includes(raw.audience.trim())) {
      fail("GOAL_CONTRACT_INVALID", `artifacts[${index}].audience 不在 ${ARTIFACT_AUDIENCES.join("/")} 内`, { audience: raw.audience });
    }
    audience = raw.audience.trim();
  }
  const artifactPath = raw.path === undefined || raw.path === null ? null : optionalString(raw.path, `artifacts[${index}].path`);
  const requiredStatusRaw =
    raw.requiredStatus === undefined || raw.requiredStatus === null
      ? DEFAULT_GOAL_ARTIFACT_REQUIREMENT.requiredStatus
      : String(raw.requiredStatus).trim();
  if (!GOAL_ARTIFACT_REQUIRED_STATUSES.includes(requiredStatusRaw)) {
    fail(
      "GOAL_CONTRACT_INVALID",
      `artifacts[${index}].requiredStatus 必须是 ${GOAL_ARTIFACT_REQUIRED_STATUSES.join("|")}`,
      { requiredStatus: raw.requiredStatus },
    );
  }
  const requireFresh = raw.requireFresh === undefined ? DEFAULT_GOAL_ARTIFACT_REQUIREMENT.requireFresh : raw.requireFresh;
  if (typeof requireFresh !== "boolean") {
    fail("GOAL_CONTRACT_INVALID", `artifacts[${index}].requireFresh 必须是布尔值`);
  }
  const minRevision =
    raw.minRevision === undefined || raw.minRevision === null
      ? DEFAULT_GOAL_ARTIFACT_REQUIREMENT.minRevision
      : Number(raw.minRevision);
  if (!Number.isInteger(minRevision) || minRevision < 1) {
    fail("GOAL_CONTRACT_INVALID", `artifacts[${index}].minRevision 必须是 >= 1 的整数`);
  }
  const sources = stringList(raw.sources, { name: `artifacts[${index}].sources` });
  const evidence = stringList(raw.evidence, { name: `artifacts[${index}].evidence` });
  const tags = stringList(raw.tags, { name: `artifacts[${index}].tags` });
  return {
    id,
    title,
    description,
    kind,
    audience,
    path: artifactPath,
    requiredStatus: requiredStatusRaw,
    requireFresh,
    minRevision,
    sources,
    evidence,
    tags,
  };
}

export function normalizeGoalArtifacts(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail("GOAL_CONTRACT_INVALID", "artifacts 必须是数组");
  const seen = new Set();
  return raw.map((item, index) => {
    const normalized = normalizeGoalArtifactRequirement(item, { index });
    if (seen.has(normalized.id)) {
      fail("GOAL_CONTRACT_INVALID", `artifacts id 重复：${normalized.id}`, { artifactId: normalized.id });
    }
    seen.add(normalized.id);
    return normalized;
  });
}

export function normalizeCandidate(raw, { index = 0 } = {}) {
  if (!isPlainObject(raw)) fail("GOAL_CANDIDATE_INVALID", `candidates[${index}] 必须是对象`);
  const id = nonEmptyString(raw.id) ? raw.id.trim() : "";
  if (!CANDIDATE_ID_RE.test(id)) {
    fail("GOAL_CANDIDATE_INVALID", `candidates[${index}].id 不合法（2-80 位字母数字开头，允许 . _ : -）`, { id: raw.id });
  }
  const title = nonEmptyString(raw.title) ? raw.title.trim() : "";
  if (!title) fail("GOAL_CANDIDATE_INVALID", `candidate ${id} 缺 title`);
  const evidence = stringList(raw.evidence, { name: `candidate ${id}.evidence`, required: true, allowEmpty: false });
  const value = raw.value === undefined ? 0 : Number(raw.value);
  const riskReduction = raw.riskReduction === undefined ? 0 : Number(raw.riskReduction);
  const cost = raw.cost === undefined ? 1 : Number(raw.cost);
  for (const [key, v] of Object.entries({ value, riskReduction, cost })) {
    if (!Number.isFinite(v) || v < 0) fail("GOAL_CANDIDATE_INVALID", `candidate ${id}.${key} 必须是非负有限数`);
  }
  if (value + riskReduction <= 0) fail("GOAL_CANDIDATE_INVALID", `candidate ${id} 的 value + riskReduction 必须 > 0`);
  if (cost <= 0) fail("GOAL_CANDIDATE_INVALID", `candidate ${id}.cost 必须 > 0`);
  let scope = [];
  if (raw.scope !== undefined) scope = stringList(raw.scope, { name: `candidate ${id}.scope` });
  let acceptance = [];
  if (raw.acceptance !== undefined) acceptance = stringList(raw.acceptance, { name: `candidate ${id}.acceptance` });
  const out = {
    id,
    title,
    evidence,
    value,
    riskReduction,
    cost,
    ...(raw.changeId !== undefined && nonEmptyString(raw.changeId) ? { changeId: raw.changeId.trim() } : {}),
    ...(acceptance.length ? { acceptance } : {}),
    ...(scope.length ? { scope } : {}),
    ...(isPlainObject(raw.metadata) ? { metadata: raw.metadata } : {}),
  };
  return out;
}

/**
 * Validate and normalize a goal-loop/1 contract. Fail-closed on unknown fields
 * (typos in contract keys would otherwise silently disable a guardrail) and on
 * any v1-irreversible autonomy flag.
 */
export function normalizeGoalContract(input) {
  if (!isPlainObject(input)) fail("GOAL_CONTRACT_INVALID", "goal contract 必须是 JSON 对象");
  for (const key of Object.keys(input)) {
    if (!GOAL_CONTRACT_KEYS.has(key)) fail("GOAL_CONTRACT_INVALID", `goal contract 未知字段 ${key}`);
  }
  if (input.schema !== GOAL_LOOP_SCHEMA) {
    fail("GOAL_CONTRACT_INVALID", `goal contract schema 必须是 '${GOAL_LOOP_SCHEMA}'`, { schema: input.schema });
  }
  const goalId = nonEmptyString(input.goalId) ? input.goalId.trim() : "";
  if (!GOAL_ID_RE.test(goalId)) fail("GOAL_CONTRACT_INVALID", "goalId 不合法（2-64 位字母数字开头，允许 . _ -）", { goalId: input.goalId });
  const space = nonEmptyString(input.space) ? input.space.trim() : "";
  if (!space) fail("GOAL_CONTRACT_INVALID", "space 必填");
  const title = nonEmptyString(input.title) ? input.title.trim() : "";
  if (!title) fail("GOAL_CONTRACT_INVALID", "title 必填");
  const objective = nonEmptyString(input.objective) ? input.objective.trim() : "";
  if (!objective) fail("GOAL_CONTRACT_INVALID", "objective 必填");
  const definitionOfDone = stringList(input.definitionOfDone, { name: "definitionOfDone", required: true, allowEmpty: false });
  const nonGoals = stringList(input.nonGoals, { name: "nonGoals" });
  const budget = normalizeBudget(input.budget);
  const autonomy = normalizeAutonomy(input.autonomy);
  const stopConditions = normalizeStopConditions(input.stopConditions);
  const verification = normalizeGoalVerification(input.verification);
  const deployment = normalizeGoalDeployment(input.deployment);
  if (autonomy.allowDeploy && !deployment) {
    fail("GOAL_DEPLOY_CONFIG_REQUIRED", "autonomy.allowDeploy=true 必须同时提供 deployment 配置（仅 staging）");
  }
  if (!autonomy.allowDeploy && deployment) {
    fail("GOAL_DEPLOY_NOT_ALLOWED", "配置了 deployment 时必须显式设置 autonomy.allowDeploy=true");
  }
  const execution = normalizeGoalExecution(input.execution);
  const artifacts = normalizeGoalArtifacts(input.artifacts);
  const candidatesRaw = input.candidates === undefined ? [] : input.candidates;
  if (!Array.isArray(candidatesRaw)) fail("GOAL_CONTRACT_INVALID", "candidates 必须是数组");
  const seen = new Set();
  const candidates = candidatesRaw.map((c, i) => {
    const normalized = normalizeCandidate(c, { index: i });
    if (seen.has(normalized.id)) fail("GOAL_CANDIDATE_INVALID", `candidate id 重复：${normalized.id}`);
    seen.add(normalized.id);
    return normalized;
  });
  const metadata = input.metadata === undefined ? undefined : input.metadata;
  if (metadata !== undefined && !isPlainObject(metadata)) fail("GOAL_CONTRACT_INVALID", "metadata 必须是对象");
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId,
    space,
    title,
    objective,
    definitionOfDone,
    nonGoals,
    budget,
    autonomy,
    stopConditions,
    verification,
    ...(deployment ? { deployment } : {}),
    execution,
    artifacts,
    candidates,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

export function scoreCandidate(candidate) {
  return Math.round(((candidate.value + candidate.riskReduction) / Math.max(candidate.cost, 0.1)) * 1000) / 1000;
}

export function rankCandidates(candidates, { excludeIds = [] } = {}) {
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(excludeIds);
  return (Array.isArray(candidates) ? candidates : [])
    .filter((c) => c && !excluded.has(c.id))
    .map((candidate) => ({ candidate, score: scoreCandidate(candidate) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const av = a.candidate.value + a.candidate.riskReduction;
      const bv = b.candidate.value + b.candidate.riskReduction;
      if (bv !== av) return bv - av;
      if (a.candidate.cost !== b.candidate.cost) return a.candidate.cost - b.candidate.cost;
      return a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0;
    });
}

export function verifiedCandidateIds(rounds = []) {
  return new Set((Array.isArray(rounds) ? rounds : []).filter((r) => r?.status === "verified").map((r) => r.candidateId));
}

export function abandonedCandidateIds(rounds = []) {
  return new Set((Array.isArray(rounds) ? rounds : []).filter((r) => r?.status === "abandoned").map((r) => r.candidateId));
}

export function openRoundOf(rounds = []) {
  return (Array.isArray(rounds) ? rounds : []).find((r) => OPEN_ROUND_STATUSES.includes(r?.status)) ?? null;
}

/** Every round still in flight, oldest round first. Parallel goals can have >1. */
export function openRoundsOf(rounds = []) {
  return (Array.isArray(rounds) ? rounds : [])
    .filter((r) => OPEN_ROUND_STATUSES.includes(r?.status))
    .sort((a, b) => (Number(a?.roundNumber) || 0) - (Number(b?.roundNumber) || 0));
}

/** Contract-level parallelism: how many rounds of one goal may be open at once. */
export function goalParallelLimit(goal) {
  const raw = goal?.contract?.execution?.maxParallel;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(MAX_GOAL_PARALLEL, Math.floor(n)) : 1;
}

/**
 * Effective parallel slots: `maxParallel` capped by the machine pool, because
 * two rounds on the same machine buy nothing. A pinned `node` is a pool of one;
 * a goal with no machine constraint may use the requested parallelism.
 */
export function goalParallelSlots(goal) {
  const limit = goalParallelLimit(goal);
  const ex = goal?.contract?.execution ?? {};
  const nodes = Array.isArray(ex.nodes) ? ex.nodes.filter((n) => typeof n === "string" && n.trim()) : [];
  if (nodes.length > 0) return Math.max(1, Math.min(limit, nodes.length));
  if (ex.node) return 1;
  return limit;
}

export function eligibleCandidates(goal, rounds = []) {
  const candidates = goal?.contract?.candidates ?? [];
  const exclude = new Set([...verifiedCandidateIds(rounds), ...abandonedCandidateIds(rounds)]);
  return candidates.filter((c) => !exclude.has(c.id));
}

// Two candidates that declare overlapping file scopes would edit the same
// files from the same base branch. Running them in parallel only produces a
// merge conflict on the second delivery and burns a whole round attempting
// again, so the scheduler admits at most one in-flight round per scope.
function normalizeScopePath(entry) {
  let p = String(entry ?? "").trim().replace(/\\/g, "/");
  if (!p) return "";
  p = p.replace(/^\.\/+/, "").replace(/\/{2,}/g, "/");
  if (p === ".") return "";
  const star = p.search(/[*?[]/);
  if (star >= 0) {
    p = p.slice(0, star);
    p = p.replace(/[^/]*$/, "").replace(/\/+$/, "");
  }
  return p.replace(/\/+$/, "").toLowerCase();
}

export function candidateScopePaths(candidate) {
  const raw = Array.isArray(candidate?.scope) ? candidate.scope : [];
  const out = [];
  for (const entry of raw) {
    const p = normalizeScopePath(entry);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

export function scopesOverlap(a = [], b = []) {
  for (const x of candidateScopePaths({ scope: a })) {
    for (const y of candidateScopePaths({ scope: b })) {
      if (x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)) return true;
    }
  }
  return false;
}

export function scopeConflictWith(candidate, inFlight = []) {
  const mine = candidateScopePaths(candidate);
  if (mine.length === 0) return null;
  for (const other of inFlight) {
    if (!other?.scope?.length) continue;
    if (scopesOverlap(mine, other.scope)) return other;
  }
  return null;
}

export function trailingAbandonedRounds(rounds = []) {
  const list = (Array.isArray(rounds) ? rounds : [])
    .filter((r) => r && r.status !== "cancelled")
    .slice()
    .sort((a, b) => Number(a.roundNumber ?? 0) - Number(b.roundNumber ?? 0));
  let count = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const status = list[i].status;
    if (status === "verified") break;
    if (status === "abandoned") count += 1;
    else break;
  }
  return count;
}

export function computeGoalStats({ goal, rounds = [] }) {
  const list = Array.isArray(rounds) ? rounds : [];
  const contract = goal?.contract ?? {};
  const candidates = contract.candidates ?? [];
  const verifiedIds = verifiedCandidateIds(list);
  const abandonedIds = abandonedCandidateIds(list);
  const eligible = eligibleCandidates(goal, list);
  const totalRounds = list.length;
  const maxRounds = contract.budget?.maxRounds ?? DEFAULT_GOAL_BUDGET.maxRounds;
  const count = (status) => list.filter((r) => r?.status === status).length;
  // 被 `goal resume` 作废的 cancelled round 没有跑完任何尝试（操作员中断），
  // 不占 maxRounds 预算；否则 maxRounds=1 的 goal 一 resume 就 budget_exhausted，永远救不回来。
  const budgetedRounds = list.filter((r) => r?.status !== "cancelled").length;
  return {
    schema: GOAL_LOOP_STATS_SCHEMA,
    totalRounds,
    budgetedRounds,
    maxRounds,
    roundsRemaining: Math.max(0, maxRounds - budgetedRounds),
    verifiedRounds: count("verified"),
    openRounds: list.filter((r) => OPEN_ROUND_STATUSES.includes(r?.status)).length,
    pausedRounds: count("paused"),
    abandonedRounds: count("abandoned"),
    cancelledRounds: count("cancelled"),
    localAttempts: list.reduce((sum, r) => sum + (Number(r?.localAttempts) || 0), 0),
    ciRetries: list.reduce((sum, r) => sum + (Number(r?.ciRetries) || 0), 0),
    candidates: candidates.length,
    verifiedCandidates: verifiedIds.size,
    abandonedCandidates: abandonedIds.size,
    eligibleCandidates: eligible.length,
    trailingAbandonedRounds: trailingAbandonedRounds(list),
  };
}

const NEXT_STEPS = Object.freeze({
  budget_exhausted: [
    "目标轮次预算已用完：检查已验证轮次与剩余候选",
    "如要继续，调高 goal contract 的 budget.maxRounds 后 resume",
  ],
  no_progress: [
    "连续多个方案被放弃：检查候选证据是否成立、目标是否需要拆分",
    "补充更具体的候选或调整目标边界后 resume",
  ],
  local_attempts_exhausted: [
    "单轮本地收敛次数已用完：查看该轮事件记录与失败原因",
    "修复根因、调整方案或补充运行证据后 resume",
  ],
  ci_retries_exhausted: [
    "CI 连续失败的反馈次数已用完：不要继续盲改",
    "定位 CI 失败是代码、环境还是验收问题，更新候选/目标后 resume",
  ],
  no_eligible_candidates: [
    "没有可执行的证据候选：已有候选可能都已验证或被放弃",
    "添加新的证据候选后目标会自动恢复 active",
  ],
  operator_paused: [
    "目标已由操作员暂停：确认现场后 resume",
  ],
  agent_blocked: [
    "执行智能体明确报告被外部条件/决策阻塞：补齐条件或回答阻塞原因后 resume",
    "查看该 round 的 agent_blocked 事件与 REASON",
  ],
  candidates_exhausted: [
    "目标完成定义对应的全部候选均已通过本地收敛与 CI 验证",
    "归档本轮证据；如需继续扩展，添加新候选后目标会自动重新激活",
  ],
  artifacts_verified: [
    "声明的全部产出物已达到要求状态、评审门禁与新鲜度要求",
    "查看 /artifacts 看板确认成果；如需继续生长，追加产出物要求或新候选",
  ],
  artifacts_incomplete: [
    "候选已全部验证，但声明产出物尚未达到要求状态",
    "查看 artifactGate.gaps；补齐产出物、处理评审意见或等待评审/发布后继续 drive",
  ],
  awaiting_artifacts_review: [
    "产出物已登记并等待评审/发布；Goal Loop 不会把待评审当完成",
    "在 /artifacts 看板或 facet artifact review/publish 处理后再次 drive",
  ],
});

export function makeDecisionPacket({ goal, action = "paused", reason, stats, round = null, now = Date.now(), note = null }) {
  const goalId = goal?.goalId ?? goal?.contract?.goalId ?? null;
  const title = goal?.contract?.title ?? null;
  const summary = `${action === "completed" ? "完成" : "暂停"}：${reason}（已验证 ${stats?.verifiedRounds ?? 0}/${stats?.totalRounds ?? 0} 轮，剩余候选 ${stats?.eligibleCandidates ?? 0}）`;
  return {
    schema: GOAL_LOOP_DECISION_SCHEMA,
    goalId,
    title,
    action,
    reason,
    at: toIso(now),
    summary,
    ...(note ? { note: String(note) } : {}),
    ...(round ? { roundId: round.roundId, candidateId: round.candidateId } : {}),
    stats,
    nextSteps: [...(NEXT_STEPS[reason] ?? ["检查目标契约与轮次记录后再决定是否继续"])],
  };
}

export function createGoalRecord(contractInput, { now = Date.now() } = {}) {
  const contract = normalizeGoalContract(contractInput);
  const ms = typeof now === "function" ? now() : Number(now);
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId: contract.goalId,
    space: contract.space,
    status: "active",
    contract,
    pauseReason: null,
    decision: null,
    createdAt: ms,
    updatedAt: ms,
    completedAt: null,
  };
}

export function createRound({ goal, candidate, roundNumber, now = Date.now() }) {
  const ms = typeof now === "function" ? now() : Number(now);
  const goalId = goal.goalId;
  return {
    schema: GOAL_LOOP_ROUND_SCHEMA,
    roundId: `${goalId}:r${roundNumber}`,
    goalId,
    roundNumber,
    candidateId: candidate.id,
    candidate,
    status: "local_converging",
    localAttempts: 1,
    ciRetries: 0,
    harnessRetries: 0,
    pauseReason: null,
    events: [],
    execution: {},
    createdAt: ms,
    updatedAt: ms,
    finishedAt: null,
  };
}

function allCandidatesVerified(goal, rounds) {
  const candidates = goal?.contract?.candidates ?? [];
  if (candidates.length === 0) return false;
  const verified = verifiedCandidateIds(rounds);
  return candidates.every((c) => verified.has(c.id));
}

function goalArtifactCount(goal) {
  return Array.isArray(goal?.contract?.artifacts) ? goal.contract.artifacts.length : 0;
}

/**
 * Deterministic next action for an active goal. Does not mutate anything.
 * Returns { action, status?, reason?, round?, candidate?, roundNumber?, score?, stats, decision? }.
 */
export function decideNextAction({ goal, rounds = [], now = Date.now(), artifactGate = null }) {
  const stats = computeGoalStats({ goal, rounds });
  const declaredArtifacts = goalArtifactCount(goal);
  const gate = declaredArtifacts > 0 ? artifactGate ?? { ok: false, reason: "artifact_gate_unavailable", gaps: [] } : { ok: true, declared: 0, satisfied: 0, gaps: [] };
  const artifactFields = declaredArtifacts > 0 ? { artifactGate: gate } : {};
  if (goal.status !== "active") {
    return { action: "idle", status: goal.status, reason: goal.pauseReason ?? null, stats, decision: goal.decision ?? null, ...artifactFields };
  }
  const openRounds = openRoundsOf(rounds);
  const maxParallel = goalParallelSlots(goal);
  if (openRounds.length >= maxParallel) {
    return { action: "wait_round", round: openRounds[0], rounds: openRounds, stats, decision: null, ...artifactFields };
  }
  // A round already in flight must be allowed to finish. Parking the goal for
  // budget/no-progress while a machine is still working strands that round
  // (its harness retry never becomes due) and throws away real progress.
  const inFlightWait = () => (openRounds.length > 0
    ? { action: "wait_round", round: openRounds[0], rounds: openRounds, stats, decision: null, ...artifactFields }
    : null);
  if (stats.budgetedRounds >= goal.contract.budget.maxRounds) {
    const wait = inFlightWait();
    if (wait) return wait;
    return {
      action: "pause",
      reason: "budget_exhausted",
      decision: makeDecisionPacket({ goal, reason: "budget_exhausted", stats, now }),
      stats,
      ...artifactFields,
    };
  }
  if (trailingAbandonedRounds(rounds) >= goal.contract.budget.maxNoProgressRounds) {
    const wait = inFlightWait();
    if (wait) return wait;
    return {
      action: "pause",
      reason: "no_progress",
      decision: makeDecisionPacket({ goal, reason: "no_progress", stats, now }),
      stats,
      ...artifactFields,
    };
  }
  const candidates = goal.contract.candidates ?? [];
  const artifactGaps = Array.isArray(gate?.gaps) ? gate.gaps : [];
  if (candidates.length === 0 || allCandidatesVerified(goal, rounds)) {
    if (declaredArtifacts > 0 && !gate?.ok) {
      if (artifactGaps.length > 0) {
        return {
          action: "artifact_gaps",
          reason: "artifacts_incomplete",
          gaps: artifactGaps,
          artifactGate: gate,
          stats,
          decision: null,
        };
      }
      return {
        action: "wait_artifacts",
        reason: gate?.waitingReason ?? "awaiting_artifacts_review",
        artifactGate: gate,
        stats,
        decision: null,
      };
    }
    if (allCandidatesVerified(goal, rounds)) {
      const reason = declaredArtifacts > 0 ? "artifacts_verified" : "candidates_exhausted";
      return {
        action: "complete",
        reason,
        decision: makeDecisionPacket({ goal, action: "completed", reason, stats, now }),
        stats,
        ...artifactFields,
      };
    }
    if (candidates.length === 0) return { action: "awaiting_candidates", stats, decision: null, ...artifactFields };
  }
  // A candidate already in flight must not be started a second time just
  // because the goal has a free parallel slot.
  const inFlight = new Set(openRounds.map((r) => r.candidateId));
  const ranked = rankCandidates(eligibleCandidates(goal, rounds).filter((c) => !inFlight.has(c.id)));
  if (ranked.length === 0) {
    if (openRounds.length > 0) {
      return { action: "wait_round", round: openRounds[0], rounds: openRounds, stats, decision: null, ...artifactFields };
    }
    return {
      action: "pause",
      reason: "no_eligible_candidates",
      decision: makeDecisionPacket({ goal, reason: "no_eligible_candidates", stats, now }),
      stats,
      ...artifactFields,
    };
  }
  // Scope exclusion: never run two candidates that declare overlapping files
  // at the same time. The blocked candidate stays eligible for a later slot.
  const inFlightScopes = openRounds.map((r) => {
    const c = candidates.find((x) => x.id === r.candidateId);
    return { roundId: r.roundId, candidateId: r.candidateId, scope: c ? candidateScopePaths(c) : [] };
  }).filter((x) => x.scope.length > 0);
  let scopeBlocked = [];
  let allowed = ranked;
  if (inFlightScopes.length > 0) {
    allowed = [];
    for (const item of ranked) {
      const hit = scopeConflictWith(item.candidate, inFlightScopes);
      if (hit) scopeBlocked.push({ candidateId: item.candidate.id, blockedBy: hit.candidateId, roundId: hit.roundId });
      else allowed.push(item);
    }
  }
  if (allowed.length === 0) {
    if (openRounds.length > 0) {
      return { action: "wait_round", reason: "scope_conflict", round: openRounds[0], rounds: openRounds, scopeBlocked, stats, decision: null, ...artifactFields };
    }
    return {
      action: "pause",
      reason: "no_eligible_candidates",
      decision: makeDecisionPacket({ goal, reason: "no_eligible_candidates", stats, now }),
      stats,
      ...artifactFields,
    };
  }
  const top = allowed[0];
  return {
    action: "start_round",
    candidate: top.candidate,
    score: top.score,
    roundNumber: Math.max(0, ...(Array.isArray(rounds) ? rounds : []).map((r) => Number(r?.roundNumber) || 0)) + 1,
    stats,
    decision: null,
    ...(scopeBlocked.length > 0 ? { scopeBlocked } : {}),
    ...artifactFields,
  };
}

function normalizeEvent(event, now, defaults = {}) {
  if (!isPlainObject(event)) fail("GOAL_ROUND_EVENT_INVALID", "event 必须是对象");
  const type = nonEmptyString(event.type) ? event.type.trim() : "";
  if (!GOAL_ROUND_EVENT_TYPES.includes(type)) {
    fail("GOAL_ROUND_EVENT_INVALID", `未知 round event type：${type}`, { allowed: [...GOAL_ROUND_EVENT_TYPES] });
  }
  const at = event.at === undefined ? toIso(now) : String(event.at);
  return {
    type,
    at,
    ...(nonEmptyString(event.note) ? { note: event.note.trim() } : {}),
    ...(nonEmptyString(event.reason) ? { reason: event.reason.trim() } : {}),
    ...(isPlainObject(event.data) ? { data: event.data } : {}),
    ...defaults,
  };
}

function appendEvent(round, event) {
  const from = round.status;
  return { ...round, events: [...(round.events ?? []), { seq: (round.events?.length ?? 0) + 1, from, ...event }] };
}

/**
 * Apply one round event to a goal/round pair. Pure: returns new objects and
 * never mutates inputs. `rounds` is the full list including `round` (pre-event);
 * it is used for completion and consecutive no-progress decisions.
 */
export function applyRoundEvent({ goal, round, rounds = [], event, now = Date.now(), artifactGate = null }) {
  const ms = typeof now === "function" ? now() : Number(now);
  const ev = normalizeEvent(event, ms);
  if (!OPEN_ROUND_STATUSES.includes(round.status)) {
    fail("GOAL_ROUND_NOT_OPEN", `round ${round.roundId} 状态 ${round.status} 不接受事件 ${ev.type}`);
  }
  const contract = goal.contract;
  const budget = contract.budget;
  let nextGoal = { ...goal, updatedAt: ms };
  let nextRound = { ...round, updatedAt: ms };
  let decision = null;
  const from = round.status;
  const finish = (outcome) => {
    nextRound = { ...outcome, finishedAt: outcome.finishedAt ?? ms };
  };

  const replaceInRounds = (r) => (Array.isArray(rounds) && rounds.length ? rounds.map((x) => (x.roundId === r.roundId ? r : x)) : [r]);
  const verifyRound = (normalizedEvent) => {
    finish({ ...nextRound, status: "verified", pauseReason: null });
    nextRound = appendEvent(nextRound, { ...normalizedEvent });
    const updatedRounds = replaceInRounds(nextRound);
    const stats = computeGoalStats({ goal: nextGoal, rounds: updatedRounds });
    const declaredArtifacts = goalArtifactCount(nextGoal);
    const artifactGateOk = declaredArtifacts === 0 || artifactGate?.ok === true;
    if (allCandidatesVerified(nextGoal, updatedRounds) && artifactGateOk) {
      const reason = declaredArtifacts > 0 ? "artifacts_verified" : "candidates_exhausted";
      decision = makeDecisionPacket({ goal: nextGoal, action: "completed", reason, stats, round: nextRound, now: ms });
      nextGoal = { ...nextGoal, status: "completed", pauseReason: reason, completedAt: ms, decision };
    }
  };
  // harnessRetries/harnessBlocked are mirrored in execution because the PG
  // store persists execution JSON (not arbitrary top-level round columns).
  const withHarnessState = (r, retries, blocked) => {
    const execution = isPlainObject(r.execution) ? { ...r.execution } : {};
    if (retries > 0) execution.harnessRetries = retries;
    else delete execution.harnessRetries;
    if (blocked) execution.harnessBlocked = blocked;
    else delete execution.harnessBlocked;
    return { ...r, harnessRetries: retries, ...(blocked ? { harnessBlocked: blocked } : { harnessBlocked: null }), execution };
  };

  if (ev.type === "local_attempt_failed") {
    if (from !== "local_converging") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 local_converging，当前 ${from}`);
    }
    if (round.localAttempts >= budget.maxLocalAttemptsPerRound) {
      finish({ ...nextRound, status: "paused", pauseReason: "local_attempts_exhausted" });
      nextRound = appendEvent(nextRound, { ...ev });
      const stats = computeGoalStats({ goal: nextGoal, rounds: replaceInRounds(nextRound) });
      decision = makeDecisionPacket({ goal: nextGoal, reason: "local_attempts_exhausted", stats, round: nextRound, now: ms, note: ev.note ?? null });
      nextGoal = { ...nextGoal, status: "paused", pauseReason: "local_attempts_exhausted", decision };
    } else {
      nextRound = withHarnessState({ ...nextRound, localAttempts: nextRound.localAttempts + 1 }, 0, null);
      nextRound = appendEvent(nextRound, { ...ev });
    }
  } else if (ev.type === "harness_blocked") {
    // Environment interruption (quota/rate limit/transport/worker lost): keep
    // the same logical attempt and the same conversation; bump only the harness
    // retry epoch so the next work task id is fresh while localAttempts stays.
    if (from !== "local_converging") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 local_converging，当前 ${from}`);
    }
    const data = isPlainObject(ev.data) ? ev.data : {};
    const retryAfterMs = Number.isFinite(Number(data.retryAfterMs)) && Number(data.retryAfterMs) >= 0 ? Math.floor(Number(data.retryAfterMs)) : null;
    const retries = (Number(round.harnessRetries ?? round.execution?.harnessRetries) || 0) + 1;
    const harnessBlocked = {
      failureClass: nonEmptyString(data.failureClass) ? data.failureClass.trim() : "infra_failed",
      reason: nonEmptyString(ev.note) ? ev.note.trim() : (nonEmptyString(ev.reason) ? ev.reason.trim() : null),
      taskId: nonEmptyString(data.taskId) ? data.taskId.trim() : null,
      // Which host produced the block. The wait belongs to that machine: after a
      // `node_failover` moves the round elsewhere the same record must not park
      // the healthy host.
      node: nonEmptyString(data.node) ? data.node.trim() : null,
      retryable: data.retryable !== false,
      retryAfterMs,
      at: toIso(ms),
    };
    nextRound = withHarnessState(nextRound, retries, harnessBlocked);
    nextRound = appendEvent(nextRound, { ...ev });
  } else if (ev.type === "node_failover") {
    // The round's machine went bad (harness could not even open a session).
    // Moving the same round — same candidate, same logical attempt — onto the
    // next machine in the pool is a bookkeeping change, not a verdict, so the
    // round keeps its status and its attempt counters.
    if (from !== "local_converging" && from !== "ci_pending") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 local_converging 或 ci_pending，当前 ${from}`);
    }
    const data = isPlainObject(ev.data) ? ev.data : {};
    const node = nonEmptyString(data.node) ? data.node.trim() : "";
    if (!node) fail("GOAL_ROUND_EVENT_INVALID", "node_failover 需要 data.node");
    const tried = Array.isArray(data.nodeTried) ? data.nodeTried.filter((n) => nonEmptyString(n)).map((n) => n.trim()) : [];
    const execution = { ...(nextRound.execution ?? {}), node, nodeTried: tried.length > 0 ? tried : [node] };
    if (Array.isArray(data.failures) && data.failures.length > 0) {
      const prev = Array.isArray(execution.nodeFailures) ? execution.nodeFailures : [];
      execution.nodeFailures = [...prev, ...data.failures].slice(-10);
    }
    nextRound = appendEvent({ ...nextRound, execution }, { ...ev });
  } else if (ev.type === "agent_blocked") {
    // Agent reported it needs external input/conditions to proceed: pause the
    // goal for a human decision instead of burning local attempts in a loop.
    if (from !== "local_converging") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 local_converging，当前 ${from}`);
    }
    const note = ev.reason ?? ev.note ?? "agent_blocked";
    finish({ ...nextRound, status: "paused", pauseReason: "agent_blocked" });
    nextRound = appendEvent(nextRound, { ...ev });
    const stats = computeGoalStats({ goal: nextGoal, rounds: replaceInRounds(nextRound) });
    decision = makeDecisionPacket({ goal: nextGoal, reason: "agent_blocked", stats, round: nextRound, now: ms, note });
    nextGoal = { ...nextGoal, status: "paused", pauseReason: "agent_blocked", decision };
  } else if (ev.type === "local_green") {
    if (from !== "local_converging") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 local_converging，当前 ${from}`);
    }
    nextRound = withHarnessState({ ...nextRound, status: "ci_pending" }, Number(round.harnessRetries ?? round.execution?.harnessRetries) || 0, null);
    nextRound = appendEvent(nextRound, { ...ev });
  } else if (ev.type === "ci_red") {
    if (from !== "ci_pending") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 ci_pending，当前 ${from}`);
    }
    if (round.ciRetries >= budget.maxCiRetriesPerRound) {
      finish({ ...nextRound, status: "paused", pauseReason: "ci_retries_exhausted" });
      nextRound = appendEvent(nextRound, { ...ev });
      const stats = computeGoalStats({ goal: nextGoal, rounds: replaceInRounds(nextRound) });
      decision = makeDecisionPacket({ goal: nextGoal, reason: "ci_retries_exhausted", stats, round: nextRound, now: ms, note: ev.note ?? null });
      nextGoal = { ...nextGoal, status: "paused", pauseReason: "ci_retries_exhausted", decision };
    } else {
      nextRound = withHarnessState({ ...nextRound, status: "local_converging", ciRetries: nextRound.ciRetries + 1 }, 0, null);
      nextRound = appendEvent(nextRound, { ...ev });
    }
  } else if (ev.type === "ci_green") {
    if (from !== "ci_pending") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 ci_pending，当前 ${from}`);
    }
    const needsDeploy = Boolean(contract?.deployment) && contract?.autonomy?.allowDeploy === true;
    if (needsDeploy) {
      // CI green is necessary but not sufficient when the goal declared an L4
      // staging/canary deployment: keep the round open until health proves the
      // exact SHA is live.
      nextRound = appendEvent({ ...nextRound, status: "deploy_pending", pauseReason: null }, { ...ev });
    } else {
      verifyRound(ev);
    }
  } else if (ev.type === "deploy_green") {
    if (from !== "deploy_pending") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 deploy_pending，当前 ${from}`);
    }
    verifyRound(ev);
  } else if (ev.type === "deploy_red") {
    if (from !== "deploy_pending") {
      fail("GOAL_ROUND_TRANSITION_INVALID", `${ev.type} 需要 deploy_pending，当前 ${from}`);
    }
    finish({ ...nextRound, status: "paused", pauseReason: "deployment_failed" });
    nextRound = appendEvent(nextRound, { ...ev });
    const stats = computeGoalStats({ goal: nextGoal, rounds: replaceInRounds(nextRound) });
    decision = makeDecisionPacket({ goal: nextGoal, reason: "deployment_failed", stats, round: nextRound, now: ms, note: ev.note ?? null });
    nextGoal = { ...nextGoal, status: "paused", pauseReason: "deployment_failed", decision };
  } else if (ev.type === "abandon") {
    finish({ ...nextRound, status: "abandoned", pauseReason: ev.reason ?? ev.note ?? "abandoned" });
    nextRound = appendEvent(nextRound, { ...ev });
    const updatedRounds = replaceInRounds(nextRound);
    const stats = computeGoalStats({ goal: nextGoal, rounds: updatedRounds });
    if (trailingAbandonedRounds(updatedRounds) >= budget.maxNoProgressRounds) {
      decision = makeDecisionPacket({ goal: nextGoal, reason: "no_progress", stats, round: nextRound, now: ms, note: ev.note ?? null });
      nextGoal = { ...nextGoal, status: "paused", pauseReason: "no_progress", decision };
    }
  } else if (ev.type === "pause") {
    const note = ev.reason ?? ev.note ?? "operator_paused";
    finish({ ...nextRound, status: "paused", pauseReason: "operator_paused" });
    nextRound = appendEvent(nextRound, { ...ev });
    const stats = computeGoalStats({ goal: nextGoal, rounds: replaceInRounds(nextRound) });
    decision = makeDecisionPacket({ goal: nextGoal, reason: "operator_paused", stats, round: nextRound, now: ms, note });
    nextGoal = { ...nextGoal, status: "paused", pauseReason: "operator_paused", decision };
  } else {
    fail("GOAL_ROUND_EVENT_INVALID", `未支持的 round event：${ev.type}`);
  }

  const stats = computeGoalStats({ goal: nextGoal, rounds: replaceInRounds(nextRound) });
  return { goal: nextGoal, round: nextRound, decision, stats };
}