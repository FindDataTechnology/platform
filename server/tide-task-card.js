// Tide task card bridge (tide-v2-task-lease-acp-workers ②).
// Reuses the canonical run-card/1 transport (`server/run-card-bridge.js`).
// The task identity + repo/base/branch/whitelist ride in `source.tide`; the
// card never carries an executor address (no session/agent/worktree path).
import { toRunCard, fromRunCard } from "./run-card-bridge.js";
// Field names come from the one vocabulary module; this file must not restate
// them (a restated name can drift from the gate/ledger and still pass locally).
import { TASK_FIELDS } from "./tide-task-fields.js";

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
  const whitelist = source[TASK_FIELDS.fileWhitelist];
  if (!Array.isArray(whitelist) || whitelist.length === 0) missing.push(TASK_FIELDS.fileWhitelist);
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
}) {
  if (!taskId || typeof taskId !== "string") throw new Error("TIDE_CARD_TASK_ID_REQUIRED");
  if (!Array.isArray(acceptance) || acceptance.length === 0) {
    throw new Error("TIDE_CARD_ACCEPTANCE_REQUIRED: acceptance must be a non-empty array");
  }
  if (!baseSha || typeof baseSha !== "string" || !baseSha.trim()) {
    throw new Error("TIDE_CARD_BASE_SHA_REQUIRED: base_sha must name the commit the card was cut from");
  }
  if (!Array.isArray(fileWhitelist) || fileWhitelist.length === 0) {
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
    [TASK_FIELDS.acceptance]: task.flow?.[TASK_FIELDS.acceptance] ?? task[TASK_FIELDS.acceptance] ?? [],
    card,
  };
}

/** Deterministic task prompt: identity, whitelist, acceptance, evidence rules. */
export function buildTidePrompt(card) {
  const t = readTideTaskCard(card);
  const cluster = t[TASK_FIELDS.clusterId];
  const lines = [
    `任务: ${t.id}`,
    `波次: ${t[TASK_FIELDS.waveId]}${cluster ? ` / 簇: ${cluster}` : ""}`,
    `仓库: ${t[TASK_FIELDS.repo]}`,
    `基线: ${t[TASK_FIELDS.baseSha]}`,
    `分支: ${t[TASK_FIELDS.branch]}`,
    "",
    ...(t.prompt ? ["任务说明:", t.prompt, ""] : []),
    "只允许改这些文件:",
    ...t[TASK_FIELDS.fileWhitelist].map((f) => `- ${f}`),
    "",
    "验收判据:",
    ...t[TASK_FIELDS.acceptance].map((a, i) => `${i + 1}. ${a.target ?? a.rubric ?? a.kind}`),
    "",
    "交付纪律: 每项给 path:line + 复跑命令 + 真实输出；做不动写 BLOCKED + 解除条件；不要提交、不要合并、不要动生产 tag。",
  ];
  return lines.join("\n");
}
