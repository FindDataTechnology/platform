// Tide task card bridge (tide-v2-task-lease-acp-workers ②).
// Reuses the canonical run-card/1 transport (`server/run-card-bridge.js`).
// The task identity + repo/base/branch/whitelist ride in `source.tide`; the
// card never carries an executor address (no session/agent/worktree path).
import { toRunCard, fromRunCard } from "./run-card-bridge.js";
// Field names come from the one vocabulary module; this file must not restate
// them (a restated name can drift from the gate/ledger and still pass locally).
import { TASK_FIELDS, DELIVERABLE_DECLARATIONS, DEFAULT_DELIVERABLE } from "./tide-task-fields.js";

const REQUIRED_TIDE = Object.freeze([
  TASK_FIELDS.waveId,
  TASK_FIELDS.repo,
  TASK_FIELDS.baseSha,
  TASK_FIELDS.branch,
]);

function assertTideSource(source) {
  const missing = [];
  if (!source || typeof source !== "object") throw new Error("TIDE_CARD_SOURCE_REQUIRED: missing source.tide");
  for (const key of REQUIRED_TIDE) {
    if (typeof source[key] !== "string" || !source[key].trim()) missing.push(key);
  }
  const deliverable = source[TASK_FIELDS.deliverable] ?? DEFAULT_DELIVERABLE;
  if (!DELIVERABLE_DECLARATIONS.includes(deliverable)) {
    throw new Error(`TIDE_CARD_DELIVERABLE_INVALID: ${deliverable}`);
  }
  // A Q&A card (`deliverable:"none"`) has no file to hand over; requiring a
  // non-empty whitelist there forces a fake path into the card, which is
  // exactly the declaration that would then lie to the convergence check.
  const whitelist = source[TASK_FIELDS.fileWhitelist];
  if (!Array.isArray(whitelist) || (whitelist.length === 0 && deliverable !== "none")) missing.push(TASK_FIELDS.fileWhitelist);
  if (missing.length) throw new Error(`TIDE_CARD_FIELD_REQUIRED: ${missing.join(", ")}`);
}

/**
 * Build one run-card/1 for a task. Acceptance must be a non-empty array in the
 * task-flow vocabulary; deadline is explicit (never fabricated).
 */
export function buildTideTaskCard({
  taskId,
  title = null,
  prompt,
  waveId,
  clusterId = null,
  changeId = null,
  repo,
  baseSha,
  branch,
  fileWhitelist,
  acceptance,
  deadlineSeconds,
  deliverable = DEFAULT_DELIVERABLE,
}) {
  if (!taskId || typeof taskId !== "string") throw new Error("TIDE_CARD_TASK_ID_REQUIRED");
  if (!Array.isArray(acceptance) || acceptance.length === 0) {
    throw new Error("TIDE_CARD_ACCEPTANCE_REQUIRED: acceptance must be a non-empty array");
  }
  if (!baseSha || typeof baseSha !== "string" || !baseSha.trim()) {
    throw new Error("TIDE_CARD_BASE_SHA_REQUIRED: base_sha must name the commit the card was cut from");
  }
  if (!DELIVERABLE_DECLARATIONS.includes(deliverable)) {
    throw new Error(`TIDE_CARD_DELIVERABLE_INVALID: ${deliverable}`);
  }
  if (!Array.isArray(fileWhitelist) || (fileWhitelist.length === 0 && deliverable !== "none")) {
    throw new Error("TIDE_CARD_FILE_WHITELIST_REQUIRED");
  }
  const tide = {
    [TASK_FIELDS.waveId]: waveId,
    [TASK_FIELDS.clusterId]: clusterId,
    [TASK_FIELDS.changeId]: changeId,
    [TASK_FIELDS.repo]: repo,
    [TASK_FIELDS.baseSha]: baseSha,
    [TASK_FIELDS.branch]: branch,
    [TASK_FIELDS.fileWhitelist]: fileWhitelist,
    [TASK_FIELDS.deliverable]: deliverable,
  };
  assertTideSource(tide);
  const task = {
    id: taskId,
    ...(title ? { title } : {}),
    prompt,
    flow: { acceptance },
  };
  const card = toRunCard(task, { deadlineSeconds, acceptance });
  card.source.tide = tide;
  return card;
}

/** Read one card back; refuses missing/blank tide fields instead of defaulting. */
export function readTideTaskCard(card) {
  const task = fromRunCard(card);
  const tide = card.source?.tide;
  assertTideSource(tide);
  return {
    ...task,
    [TASK_FIELDS.waveId]: tide[TASK_FIELDS.waveId],
    [TASK_FIELDS.clusterId]: tide[TASK_FIELDS.clusterId] ?? null,
    [TASK_FIELDS.changeId]: tide[TASK_FIELDS.changeId] ?? null,
    [TASK_FIELDS.repo]: tide[TASK_FIELDS.repo],
    [TASK_FIELDS.baseSha]: tide[TASK_FIELDS.baseSha],
    [TASK_FIELDS.branch]: tide[TASK_FIELDS.branch],
    [TASK_FIELDS.fileWhitelist]: tide[TASK_FIELDS.fileWhitelist],
    [TASK_FIELDS.deliverable]: tide[TASK_FIELDS.deliverable] ?? DEFAULT_DELIVERABLE,
    [TASK_FIELDS.acceptance]: task.flow?.[TASK_FIELDS.acceptance] ?? task[TASK_FIELDS.acceptance] ?? [],
    card,
  };
}

/** Deterministic task prompt: identity, whitelist, acceptance, evidence rules. */
export function buildTidePrompt(card) {
  const t = readTideTaskCard(card);
  const cluster = t[TASK_FIELDS.clusterId];
  const deliverable = t[TASK_FIELDS.deliverable];
  const workLines = deliverable === "none"
    ? ["本任务不需要文件交付（问答类）：直接在回复里交付结论与证据。"]
    : ["只允许改这些文件:", ...t[TASK_FIELDS.fileWhitelist].map((f) => `- ${f}`)];
  const lines = [
    `任务: ${t.id}`,
    `波次: ${t[TASK_FIELDS.waveId]}${cluster ? ` / 簇: ${cluster}` : ""}`,
    `仓库: ${t[TASK_FIELDS.repo]}`,
    `基线: ${t[TASK_FIELDS.baseSha]}`,
    `分支: ${t[TASK_FIELDS.branch]}`,
    "",
    ...(t.prompt ? ["任务说明:", t.prompt, ""] : []),
    ...workLines,
    "",
    "验收判据:",
    ...t[TASK_FIELDS.acceptance].map((a, i) => `${i + 1}. ${a.target ?? a.rubric ?? a.kind}`),
    "",
    "交付纪律: 每项给 path:line + 复跑命令 + 真实输出；做不动写 BLOCKED + 解除条件；不要提交、不要合并、不要动生产 tag。",
  ];
  return lines.join("\n");
}

/**
 * The continuation prompt for round N>1 of the SAME attempt (2.1).
 *
 * Why the prior text is echoed: each round is its own ACP session, so the
 * agent has no memory of round N-1. The observation says what is missing; the
 * tail of the previous reply says where it stopped. Both are evidence, and
 * neither is used to *judge* convergence — this is the only place text is read.
 */
export function buildTideContinuePrompt(card, { round = 2, verdict = null, priorText = null } = {}) {
  const t = readTideTaskCard(card);
  const obs = verdict?.deliverable ?? null;
  const files = Array.isArray(obs?.files) ? obs.files : [];
  const commits = obs?.commits;
  const tail = typeof priorText === "string" && priorText.trim()
    ? String(priorText).trim().slice(-1000)
    : "（上一轮没有文本输出）";
  const lines = [
    `续跑第 ${round} 轮：上一轮没有完成交付（进度不完整，请继续）。`,
    `上一轮结束状态: ${verdict?.stopReason ?? "unknown"}`,
    `交付观察: 白名单命中文件 ${files.length} 个${files.length ? `（${files.slice(0, 5).join(", ")}）` : ""}；分支相对基线 ${commits == null ? "未知" : `${commits} 个新提交`}。`,
    deliverableLine(t),
    "不要重述计划，直接动手把交付物落到工作区；若确实做不动，写 BLOCKED + 解除条件。",
    "",
    "上一轮末尾输出（供接续）:",
    tail,
    "",
    "===== 原始任务 =====",
    buildTidePrompt(card),
  ];
  return lines.join("\n");
}

function deliverableLine(t) {
  return t[TASK_FIELDS.deliverable] === "none"
    ? "本任务不需要文件交付（问答类）：把上一轮没有给出的结论与证据补齐。"
    : `只允许改这些文件: ${t[TASK_FIELDS.fileWhitelist].join(", ")}`;
}
