// Tide task card bridge (tide-v2-task-lease-acp-workers ②).
// Reuses the canonical run-card/1 transport (`server/run-card-bridge.js`).
// The task identity + repo/base/branch/whitelist ride in `source.tide`; the
// card carries no session id and no agent handle. The ONE execution-side fact
// it records is `runCwd` (tide-chat-session-continuity): where this card was
// dispatched, written once at dispatch time so `tide ask` can reattach the
// worker's session instead of guessing a directory. It is a record, not a
// routing instruction — a re-dispatch resolves its own cwd.
import path from "node:path";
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

// ── Task classification + cross-repo declaration (tide-dispatch-gaps D1/D2/D3)
//
// A change card used to be one undifferentiated block, so a worker could not
// tell "code I can write and verify here" from "must run on a real device". The
// card now carries the classification the classifier produced, and the gate
// reads it from THIS definition — one vocabulary, so `codeableTaskIds` on the
// card and the env-gated set the gate excludes cannot drift apart.
export const TASK_CLASS_FIELD = "taskClass";
export const TASK_CLASS_KEYS = Object.freeze({
  codeable: "codeableTaskIds",
  envGated: "envGatedTaskIds",
  unclassified: "unclassifiedTaskIds",
});
// A change that spans repos declares them on the card (D3). `pairId` ties the
// per-repo child cards of the same change together, so an unpaired landing is
// recognisable instead of looking like two unrelated half-done tasks.
export const REPOS_FIELD = "repos";
export const PAIR_ID_FIELD = "pairId";
// The dispatch-recorded working directory (tide-chat-session-continuity). It
// is deliberately NOT in TASK_FIELDS: that vocabulary is the card→ledger
// column map ("every field has one snake_case column"), and runCwd has no
// column — it rides the card JSON that `task_ledger.card` already stores.
// Provenance for a re-dispatch (tide-env-gated-round D2): an env-round card is a
// CHILD of the task whose tail it exists to verify. Without the link the ledger
// shows two unrelated tasks for one change and nobody can tell which tail the
// second one was picking up.
export const PARENT_TASK_ID_FIELD = "parentTaskId";

export const RUN_CWD_FIELD = "runCwd";

/**
 * The runCwd recorded for a ledger task (its `card`) or for a card itself.
 * Missing/blank → null: a task dispatched before this field existed has no
 * answer, and callers must say so rather than default to a directory.
 */
export function runCwdOf(taskOrCard) {
  // Accept both shapes: a card (`source.tide`) and a ledger task (its `card`
  // projection), so the same reader serves `tide ask`, `tide show` and a test.
  const fromCard =
    taskOrCard?.card?.source?.tide?.[RUN_CWD_FIELD] ??
    taskOrCard?.source?.tide?.[RUN_CWD_FIELD];
  const flat = taskOrCard?.[RUN_CWD_FIELD];
  const raw = fromCard ?? flat ?? null;
  return typeof raw === "string" && raw.trim() ? raw : null;
}

function idList(value) {
  const src = Array.isArray(value) ? value : [];
  const out = [];
  for (const item of src) {
    const id = typeof item === "string" ? item : item?.id;
    if (typeof id !== "string") continue;
    const trimmed = id.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/**
 * Normalize a classification. Accepts both the classifier's shape
 * (`{codeable:[{id,text}], envGated:[...], unclassified:[...]}`) and the card's
 * wire shape (`{codeableTaskIds:[], envGatedTaskIds:[]}`), so the dispatcher can
 * hand the classifier's output straight in without a second translation layer.
 */
export function normalizeTaskClass(raw) {
  if (raw == null) return null;
  if (typeof raw !== "object") throw new Error("TIDE_CARD_TASK_CLASS_INVALID: expected an object");
  const codeable = idList(raw[TASK_CLASS_KEYS.codeable] ?? raw.codeable);
  const envGated = idList(raw[TASK_CLASS_KEYS.envGated] ?? raw.envGated);
  const unclassified = idList(raw[TASK_CLASS_KEYS.unclassified] ?? raw.unclassified);
  if (codeable.length === 0 && envGated.length === 0 && unclassified.length === 0) return null;
  return {
    [TASK_CLASS_KEYS.codeable]: codeable,
    [TASK_CLASS_KEYS.envGated]: envGated,
    ...(unclassified.length ? { [TASK_CLASS_KEYS.unclassified]: unclassified } : {}),
  };
}

/** Read the classification off a card or a ledger task row (card rides on it). */
export function taskClassOf(taskOrCard) {
  const fromCard = taskOrCard?.card?.source?.tide?.[TASK_CLASS_FIELD];
  const fromTask = taskOrCard?.[TASK_CLASS_FIELD];
  return normalizeTaskClass(fromCard ?? fromTask ?? null);
}

/**
 * Normalize a `repos` declaration: `[{id, path, fileWhitelist?, branch?}]`.
 * One malformed entry is a card that lies about its scope, so it is refused
 * instead of silently narrowed to the primary repo.
 */
export function normalizeRepos(raw) {
  if (raw == null) return null;
  if (!Array.isArray(raw)) throw new Error("TIDE_CARD_REPOS_INVALID: repos must be an array");
  const out = [];
  for (const r of raw) {
    const id = typeof r?.id === "string" ? r.id.trim() : "";
    const repoPath = typeof r?.path === "string" ? r.path.trim() : "";
    if (!id || !repoPath) throw new Error("TIDE_CARD_REPOS_INVALID: every repo needs a non-empty id and path");
    if (out.some((x) => x.id === id)) throw new Error(`TIDE_CARD_REPOS_INVALID: duplicate repo id '${id}'`);
    out.push({
      id,
      path: repoPath,
      fileWhitelist: Array.isArray(r.fileWhitelist) ? r.fileWhitelist.filter((f) => typeof f === "string" && f.trim()) : [],
      branch: typeof r.branch === "string" && r.branch.trim() ? r.branch.trim() : null,
    });
  }
  return out.length ? out : null;
}

/** Read the cross-repo declaration off a card or a ledger task row. */
export function reposOf(taskOrCard) {
  return normalizeRepos(taskOrCard?.card?.source?.tide?.[REPOS_FIELD] ?? taskOrCard?.[REPOS_FIELD] ?? null);
}

/**
 * Parse a `--repos` spec into a repos declaration:
 *
 *   "paas-tide:/Users/me/paas-tide,fleet-packs:/Users/me/fleet-packs:tide/pack"
 *
 * Entries are `id:path[:branch]`, comma-separated. Pure: the caller resolves
 * per-repo HEAD/branch itself. A path containing a colon (a URL scheme) is
 * rejected rather than mis-split — a cross-repo card with a bogus path is worse
 * than a card with no repos.
 */
export function parseReposSpec(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const entries = text.split(",").map((s) => s.trim()).filter(Boolean);
  if (entries.length === 0) return null;
  const repos = [];
  for (const entry of entries) {
    const first = entry.indexOf(":");
    if (first <= 0) throw new Error(`TIDE_CARD_REPOS_INVALID: '${entry}' is not id:path[:branch]`);
    const id = entry.slice(0, first).trim();
    const rest = entry.slice(first + 1);
    // A branch is the LAST colon-separated segment, and only when it does not
    // start with a path separator — otherwise ":a/:b" style paths would be cut.
    const last = rest.lastIndexOf(":");
    const hasBranch = last > 0 && !rest.slice(last + 1).startsWith("/");
    const repoPath = hasBranch ? rest.slice(0, last) : rest;
    const branch = hasBranch ? rest.slice(last + 1).trim() : null;
    if (repoPath.includes("://")) throw new Error(`TIDE_CARD_REPOS_INVALID: '${entry}' points at a URL, not a local path`);
    repos.push({ id, path: repoPath, branch: branch || null });
  }
  return normalizeRepos(repos);
}

/**
 * D3(a): one cross-repo change fans out to one child card per repo, all sharing
 * a `pairId`. Pure identity planning — the caller supplies each repo's base sha.
 *
 *   planCrossRepoChildren({ changeId, repos, taskIdPrefix, pairId })
 *     -> { pairId, children: [{ taskId, repo, repoId, branch }] }
 */
export function planCrossRepoChildren({ changeId, repos, taskIdPrefix = "bl", pairId = null } = {}) {
  const normalized = normalizeRepos(repos);
  if (!normalized) throw new Error("TIDE_CARD_REPOS_REQUIRED");
  const prefix = String(taskIdPrefix || "bl");
  const change = String(changeId ?? "").trim();
  if (!change) throw new Error("TIDE_PAIR_CHANGE_ID_REQUIRED");
  const pair = pairId ? String(pairId) : `${prefix}:${change}`;
  return {
    pairId: pair,
    // A single repo is not a cross-repo change: no fan-out, no pairId semantics.
    children: normalized.map((r) => ({
      taskId: `${prefix}-${change}--${r.id}`,
      repoId: r.id,
      repo: r.path,
      branch: r.branch,
    })),
  };
}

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
  parentTaskId = null,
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
  taskClass = null,
  repos = null,
  pairId = null,
  runCwd = null,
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
  const normalizedClass = normalizeTaskClass(taskClass);
  const normalizedRepos = normalizeRepos(repos);
  const tide = {
    [TASK_FIELDS.waveId]: waveId,
    [TASK_FIELDS.clusterId]: clusterId,
    [TASK_FIELDS.changeId]: changeId,
    [TASK_FIELDS.repo]: repo,
    [TASK_FIELDS.baseSha]: baseSha,
    [TASK_FIELDS.branch]: branch,
    [TASK_FIELDS.fileWhitelist]: fileWhitelist,
    [TASK_FIELDS.deliverable]: deliverable,
    // Additive: a card with neither stays byte-identical to the old shape
    // (no classification = single repo = today's dispatch semantics).
    ...(normalizedClass ? { [TASK_CLASS_FIELD]: normalizedClass } : {}),
    ...(normalizedRepos ? { [REPOS_FIELD]: normalizedRepos } : {}),
    ...(pairId ? { [PAIR_ID_FIELD]: String(pairId) } : {}),
    // Additive: a caller that does not know the run cwd (a portable card) omits
    // it, and the card stays byte-identical to the pre-change shape.
    ...(typeof runCwd === "string" && runCwd.trim() ? { [RUN_CWD_FIELD]: path.resolve(runCwd) } : {}),
    ...(typeof parentTaskId === "string" && parentTaskId.trim()
      ? { [PARENT_TASK_ID_FIELD]: parentTaskId.trim() }
      : {}),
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
    [TASK_CLASS_FIELD]: normalizeTaskClass(tide[TASK_CLASS_FIELD] ?? null),
    [REPOS_FIELD]: normalizeRepos(tide[REPOS_FIELD] ?? null),
    [PAIR_ID_FIELD]: tide[PAIR_ID_FIELD] ?? null,
    [RUN_CWD_FIELD]: tide[RUN_CWD_FIELD] ?? null,
    [PARENT_TASK_ID_FIELD]: tide[PARENT_TASK_ID_FIELD] ?? null,
    card,
  };
}

/**
 * The env-gated tail of a card, named as "not yours to verify". This block is
 * the prompt half of D1/D2: the worker's acceptance only covers the codeable
 * tasks, and the tail is an explicit list to report BLOCKED(needs-environment)
 * instead of fake-ticking.
 */
function envGatedLines(cls) {
  if (!cls) return [];
  const env = cls[TASK_CLASS_KEYS.envGated] ?? [];
  const unclassified = cls[TASK_CLASS_KEYS.unclassified] ?? [];
  if (env.length === 0 && unclassified.length === 0) return [];
  const lines = [
    "环境门 task（本轮不验：需要真机 / GitHub CI / 模拟器 / 独立仓 / 真事件，你在本机验不了）:",
    ...env.map((id) => `  · ${id}`),
    `这些 task 在 tasks.md 里保持未勾【不要假勾、不要写「已验证」】：做不了就如实写 BLOCKED(needs-environment) + 解除条件（哪台机器/哪条 CI/哪个仓），由真机轮去勾。`,
  ];
  if (unclassified.length > 0) {
    lines.push(
      `需环境自证（可能不需要环境，但证据要给足）: ${unclassified.join(", ")} —— 能本机验的给 path:line + 复跑命令；验不了照上面写 BLOCKED。`,
    );
  }
  return lines;
}

/** Cross-repo cards: the pairing rule is stated on the card, not left to memory. */
function crossRepoLines(repos, pairId) {
  if (!Array.isArray(repos) || repos.length <= 1) return [];
  return [
    `跨仓（成对，不单边落${pairId ? `；pairId=${pairId}` : ""}）:`,
    ...repos.map((r) => `  · ${r.id}  ${r.path}${r.branch ? `  分支 ${r.branch}` : ""}${r.fileWhitelist?.length ? `  可改 ${r.fileWhitelist.join(", ")}` : ""}`),
    "只落其中一个仓 = blocked(unpaired_cross_repo)，不算完成；两个仓都要落，缺一个就如实报 BLOCKED。",
  ];
}

/** Deterministic task prompt: identity, whitelist, acceptance, evidence rules. */
export function buildTidePrompt(card) {
  const t = readTideTaskCard(card);
  const cluster = t[TASK_FIELDS.clusterId];
  const deliverable = t[TASK_FIELDS.deliverable];
  const cls = t[TASK_CLASS_FIELD];
  const repos = t[REPOS_FIELD];
  const workLines = deliverable === "none"
    ? ["本任务不需要文件交付（问答类）：直接在回复里交付结论与证据。"]
    : ["只允许改这些文件:", ...t[TASK_FIELDS.fileWhitelist].map((f) => `- ${f}`)];
  const lines = [
    `任务: ${t.id}`,
    // An env-round card says whose tail it is picking up. Absent on the parent
    // card, so the plain prompt stays byte-identical.
    ...(t[PARENT_TASK_ID_FIELD]
      ? [`尾巴重派: 这是 ${t[PARENT_TASK_ID_FIELD]} 的环境门尾巴（只补尾巴，已验的 codeable 不重跑）`]
      : []),
    `波次: ${t[TASK_FIELDS.waveId]}${cluster ? ` / 簇: ${cluster}` : ""}`,
    `仓库: ${t[TASK_FIELDS.repo]}`,
    `基线: ${t[TASK_FIELDS.baseSha]}`,
    `分支: ${t[TASK_FIELDS.branch]}`,
    "",
    ...(t.prompt ? ["任务说明:", t.prompt, ""] : []),
    ...workLines,
    "",
    ...(repos && repos.length > 1 ? [...crossRepoLines(repos, t[PAIR_ID_FIELD]), ""] : []),
    ...(cls && (cls[TASK_CLASS_KEYS.envGated]?.length || cls[TASK_CLASS_KEYS.unclassified]?.length)
      ? [...envGatedLines(cls), ""]
      : []),
    "验收判据:",
    ...t[TASK_FIELDS.acceptance].map((a, i) => `${i + 1}. ${a.target ?? a.rubric ?? a.kind}`),
    "",
    // [advisory] — NOT enforced by the gate (wire-tide-gate-verdict-into-settle
    // 5.3). These are working conventions a worker SHOULD follow; the gate never
    // fails a turn for ignoring them, and this paragraph is never evidence. The
    // enforced contract lives in server/tide-gate.js: four machine checks
    // (file-whitelist / ci / acceptance / openspec), and `done` requires all of
    // them to pass. Rule of thumb: if a sentence here must bind the worker, it
    // belongs in a gate check; if it only guides, it belongs here.
    "交付纪律 [advisory]: 每项给 path:line + 复跑命令 + 真实输出；做不动写 BLOCKED + 解除条件；不要提交、不要合并、不要动生产 tag。",
  ];
  return lines.join("\n");
}

// ── Corrective addendum for an opening-only round (F4) ──────────────────────
//
// Measured 2026-12-14: doubao answered the first round with a plan and no file
// deliverable, and the plain continuation ("上一轮没有完成交付，请继续") did not
// name the pattern, so the next round repeated it. When the classifier returns
// `opening_only_no_deliverable`, the continuation prompt must say WHAT was
// missing (an opening line, no file deliverable) and what the minimum
// deliverable for this round is. Every other `not_converged` reason
// (`ended_prematurely`) keeps the old prompt: those rounds produced output and
// ran out of room, so the opening-only correction would misname them.
export const OPENING_ONLY_REASON = "opening_only_no_deliverable";

/**
 * Is this verdict the opening-only one? Label first, facts second.
 *
 * The label lives in `server/tide-convergence.js` (`classifyConvergence`, the
 * `stop === "end_turn"` branch) as a bare literal — this module cannot import it
 * without editing that file, so a rename there would silently switch the
 * corrective off while every test that hand-builds the label stayed green. The
 * FACT half covers exactly one cell of that classifier's table (`end_turn` +
 * `required` + `observed === false` ⇒ `not_converged/opening_only_no_deliverable`),
 * so a renamed label cannot kill the mechanism; and no other verdict has those
 * three facts (a timeout verdict carries `stopReason:"timeout"` with no
 * `observed`/`required`, and a Q&A card is `required:false`).
 */
function isOpeningOnlyVerdict(verdict) {
  if (!verdict || typeof verdict !== "object") return false;
  // The spec names BOTH halves: `verdict === "not_converged"` AND reason
  // `opening_only_no_deliverable`. A settled verdict that reuses the reason
  // string (or a replayed record built from a converged round) must never get
  // the opener correction prepended. Verdicts that omit the `verdict` field
  // keep the label/fact checks below.
  if (verdict.verdict && verdict.verdict !== "not_converged") return false;
  if (verdict.reason === OPENING_ONLY_REASON) return true;
  return verdict.stopReason === "end_turn"
    && verdict.required === true
    && verdict.observed === false;
}

function correctiveAddendumLines(t, { seen = null } = {}) {
  const files = Array.isArray(seen?.files) ? seen.files : [];
  const commits = Number.isFinite(seen?.commits) ? seen.commits : null;
  const commitsText = commits == null ? "提交数未知" : `${commits} 个新提交`;
  // Unknown is not zero. A verdict that carries the reason but not the probe's
  // observation (a replay/rebuilt verdict, or one whose `deliverable` lost its
  // `files` list) must not be rendered as "白名单命中 0 个文件" — that is the
  // same lie this change exists to remove on the other line (2.1: the prompt
  // announced no progress while the files sat on disk).
  const observedText = Array.isArray(seen?.files)
    ? `白名单命中 ${files.length} 个文件，${commitsText}`
    : `交付观察缺失：判定未携带文件清单，${commitsText}`;
  // A Q&A card (`deliverable:"none"`) has no whitelist and was never asked for a
  // file; telling it "白名单命中 0 个文件" would name a deliverable the card
  // itself declares does not exist. Its missing half is the conclusion, so only
  // the commit observation (which never mentions the whitelist) is reported.
  if (t[TASK_FIELDS.deliverable] === "none") {
    return [
      `⚠ 上一轮只输出了开场白，没有给出结论与证据（分支相对基线 ${commitsText}）。`,
      "本轮要求：至少给出一个实质结论与证据（引用文件/行号/命令输出；「没有文件交付」不等于「没有结论」），或明确写 BLOCKED + 解除条件。",
    ];
  }
  return [
    `⚠ 上一轮只输出了开场白，没有文件交付（${observedText}）。`,
    `本轮要求：至少修改一个白名单文件（${t[TASK_FIELDS.fileWhitelist].join(", ")}），把改动落到工作区；做不动就写 BLOCKED + 解除条件，不要只复述计划。`,
  ];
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
  const corrective = isOpeningOnlyVerdict(verdict)
    ? correctiveAddendumLines(t, { seen: obs })
    : [];
  const lines = [
    // Prepend, not append: the correction is the first thing the next round
    // must read; the original task below stays byte-identical.
    ...(corrective.length ? [...corrective, ""] : []),
    `续跑第 ${round} 轮：上一轮没有完成交付（进度不完整，请继续）。`,
    `上一轮结束状态: ${verdict?.stopReason ?? "unknown"}`,
    `交付观察: 白名单命中文件 ${files.length} 个${files.length ? `（${files.slice(0, 5).join(", ")}）` : ""}；分支相对基线 ${commits == null ? "未知" : `${commits} 个新提交`}。`,
    deliverableLine(t),
    t[TASK_FIELDS.deliverable] === "none"
      ? "不要重述计划，直接落台账判词 + 写 notes/ 证据；若确实做不动，写 BLOCKED + 解除条件。"
      : "不要重述计划，直接动手把交付物落到工作区；若确实做不动，写 BLOCKED + 解除条件。",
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
    ? "本任务不需要文件交付（问答类）：把上一轮没有给出的结论与证据补齐；交付=先落台账判词（review-state / tide-regate），再写 notes/。"
    : `只允许改这些文件: ${t[TASK_FIELDS.fileWhitelist].join(", ")}`;
}
