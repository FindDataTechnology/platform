// ── tide env-round: 只补环境门尾巴，不重跑 codeable ──────────────────────────
//
// gate 的第四态 `env_gated_pending`（tide-gate.js 四态闭集）本来是张单程票：
// driver 以 exit 4 报告「codeable 已验证、环境门尾巴没跑」，wave 随即关闭，而
// 下一步没有任何入口 —— 想补尾巴只能把整个 change 重派一遍，codeable 部分跟
// 着白跑；wave 关掉之后「哪些尾巴还欠着」也随之丢在日志里。
//
// 这个文件是那个缺失的消费面：
//
//   node scripts/tide-env-round.mjs <taskId> [--wave <id>] [--json] [--dry-run]
//   node scripts/tide-env-round.mjs --tails [--wave <id>] [--change <id>] [--json]
//
// 语义（design D1/D2/D4）：
//   · 输入是「已存在的任务」，不是 backlog 规划 → 独立动词，不加 dispatch flag。
//   · 重派原料 = 台账（原任务的 change/pending 尾巴）+ 分类器（尾巴文本）。
//     不重新分类 —— 分类是幂等的事实，重跑它只会把同样的结论再算一遍。
//   · 派出去的是一张只含尾巴的窄卡：prompt 里没有任何 codeable 验收项（有就是
//     bug，planEnvRound 会 fail-closed 拒绝出卡）。
//   · 尾巴「验过了」的判据不是 worker 的自述，而是它写进证据文件的逐条行：
//     `- <id> VERIFIED <证据>`。gate 的 file-contains 读的是文件，不是回复文本。
//   · 整 change 重评是**并集**而不是重跑：原任务已是 env_gated_pending，那本身
//     就证明四项判据全过；env-round 只把每个尾巴的 new evidence 并进去 →
//     全绿升 pass，仍缺则如实保持 env_gated_pending 并点名缺哪条。
//
// 台账面：尾巴清单（taskId + 尾巴文本 + 重派链）落在 `<db>.env-gated-tails.json`
// —— 与 wave 台账同一个路径前缀、同一份耐久存储，wave 关闭不丢。之所以不是
// `wave_env_gated_tails` 表：schema 归 lib/wave-ledger.js（本轮写面不含它），
// 而且本机没装 better-sqlite3，新表一行都跑不到。清单走的是一个接口
// （createEnvTailsStore），将来并进 schema 只需换实现。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { classifyOpenTasks } from "./tide-task-classify.mjs";
import { ENV_GATED_PENDING, TIDE_GATE_CHECKS } from "../server/tide-gate.js";

/** Round-task id prefix: `er-<origin>-r<N>` (deterministic, never reused). */
export const ENV_ROUND_PREFIX = "er";
// Re-exported so a caller has ONE import site for the fourth verdict and the
// verb that consumes it (the caller that audits tails should not also have to
// reach into the gate to spell the verdict).
export { ENV_GATED_PENDING };
/** Sibling of the wave db: same durability story, no schema change. */
export const TAILS_STORE_SUFFIX = ".env-gated-tails.json";
/** One evidence file per round — a shared file would let an old round's line read as this round's pass. */
export const EVIDENCE_DIR_NAME = "env-round";
export const VERIFIED_MARK = "VERIFIED";
export const BLOCKED_MARK = "BLOCKED";

const nowIso = (now) => new Date(typeof now === "number" ? now : Date.now()).toISOString();

// ── Pure selectors ──────────────────────────────────────────────────────────

/**
 * The tail ids the gate left unverified on this task. Empty = "this task is not
 * an env-gated round" — every entry point refuses on it instead of guessing.
 */
export function tailIdsOfTask(task) {
  const ev = task?.evidenceRef ?? {};
  if (ev.gateVerdict !== ENV_GATED_PENDING) return [];
  // Older regate writes refreshed gateVerdict without envGatedPending, so the
  // tail ids were lost even though the card itself names its env-gated tasks.
  // Fall back to the card's taskClass; the verdict proof is still env_gated_pending.
  const fromEvidence = ev.envGatedPending?.taskIds;
  const ids = Array.isArray(fromEvidence) && fromEvidence.length > 0
    ? fromEvidence
    : (task?.card?.source?.tide?.taskClass?.envGatedTaskIds ?? []);
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.map((id) => String(id)).filter((id) => id.trim() !== ""))];
}

/** True when the task's recorded verdict is the fourth state (not pass, not fail). */
export function isEnvGatedPending(task) {
  return task?.evidenceRef?.gateVerdict === ENV_GATED_PENDING;
}

/**
 * One ledger entry for a task's tails: `{ taskId, waveId, changeId, parentTaskId,
 * tails:[{id,text}] }`. `text` comes from the change's own tasks.md (the
 * classifier's env-gated bucket); when the line was already edited away the tail
 * keeps its id and an empty text rather than disappearing from the list.
 */
export function tailEntryOfTask({ task, tasksMd = "", now = Date.now() } = {}) {
  const tailIds = tailIdsOfTask(task);
  if (tailIds.length === 0) return null;
  const textById = new Map(
    classifyOpenTasks(tasksMd).envGated.map((t) => [String(t.id), String(t.text ?? "")]),
  );
  return {
    taskId: task.taskId,
    waveId: task.waveId ?? null,
    changeId: task.changeId ?? null,
    parentTaskId: parentTaskIdOf(task),
    status: task.status ?? null,
    gateVerdict: ENV_GATED_PENDING,
    tails: tailIds.map((id) => ({ id, text: textById.get(id) ?? "" })),
    exportedAt: nowIso(now),
  };
}

/** Upsert by taskId, preserving first-seen order (a re-export replaces, never duplicates). */
export function mergeTailEntries(prev = [], next = []) {
  const out = [];
  const index = new Map();
  for (const entry of [...(Array.isArray(prev) ? prev : []), ...(Array.isArray(next) ? next : [])]) {
    const id = entry?.taskId;
    if (typeof id !== "string" || !id) continue;
    if (index.has(id)) out[index.get(id)] = entry;
    else {
      index.set(id, out.length);
      out.push(entry);
    }
  }
  return out;
}

/**
 * `er-<origin>-r1`, `r2`, … — a used id is never handed out twice (the backlog
 * driver got poisoned by exactly that on 2026-12-10: TASK_DUPLICATE forever).
 */
export function nextEnvRoundTaskId(originTaskId, existingIds = []) {
  const origin = String(originTaskId ?? "").trim();
  if (!origin) throw new Error("ENV_ROUND_ORIGIN_TASK_ID_REQUIRED");
  const taken = new Set((Array.isArray(existingIds) ? existingIds : []).map(String));
  const prefix = `${ENV_ROUND_PREFIX}-${origin}-r`;
  let n = 1;
  while (taken.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}

/** Round number encoded in a round-task id, or null when the id is not one. */
export function roundOfTaskId(taskId) {
  const m = new RegExp(`^${ENV_ROUND_PREFIX}-.+-r([0-9]+)$`).exec(String(taskId ?? ""));
  return m ? Number(m[1]) : null;
}

/** Where a round writes its per-tail verdicts (repo-relative → readable by the acceptance probe). */
export function evidenceRelPath({ changeId, roundTaskId }) {
  const change = String(changeId ?? "").trim();
  const round = String(roundTaskId ?? "").trim();
  if (!change) throw new Error("ENV_ROUND_CHANGE_ID_REQUIRED");
  if (!round) throw new Error("ENV_ROUND_ROUND_TASK_ID_REQUIRED");
  return `openspec/changes/${change}/${EVIDENCE_DIR_NAME}/${round}.md`;
}

/**
 * Acceptance for one round card: one `file-contains` per tail, all against the
 * SAME evidence file. A tail whose line is absent simply stays pending upstream
 * (the gate excludes env ids from this round's judgement) — it never becomes a
 * false `fail` for the codeable half of the change.
 */
export function envRoundAcceptance({ tails = [], target }) {
  if (!target) throw new Error("ENV_ROUND_EVIDENCE_TARGET_REQUIRED");
  return tails.map((t) => ({
    id: String(t.id),
    kind: "file-contains",
    target,
    expect: `- ${t.id} ${VERIFIED_MARK}`,
  }));
}

/** The prompt a round worker gets: the tails and nothing else. */
export function envRoundPrompt({
  changeId,
  originTaskId,
  roundTaskId,
  tails = [],
  evidenceTarget,
  openspecRoot = "openspec",
}) {
  const lines = [
    `只补 OpenSpec change \`${changeId}\` 的环境门尾巴（env-round ${roundTaskId}，原任务 ${originTaskId}）。`,
    `先读 ${openspecRoot}/changes/${changeId}/{proposal,design,tasks,specs} 了解判据。`,
    ``,
    `环境门 task（本轮只做这些）:`,
    ...tails.map((t) => `  · ${t.id}${t.text ? ` ${t.text}` : ""}`),
    ``,
    `规则:`,
    `- 只补环境门：codeable 部分的代码与验收上一轮已经跑过并通过，不要重做、不要重跑、不要顺手改实现。`,
    `- 每条尾巴用真环境跑一遍（真机 / GitHub CI / 独立仓 / 真事件）。`,
    `- 结果逐条写进 \`${evidenceTarget}\`，每行一条，格式原样：`,
    `    - <id> ${VERIFIED_MARK} <证据：CI run url / 设备型号 / commit sha / 命令与输出摘要>`,
    `    - <id> ${BLOCKED_MARK} <缺什么 + 解除条件（哪台机器 / 哪条 CI / 哪个仓）>`,
    `- 没写进这个文件 = 没验证：gate 读的是文件，不是你的自述。`,
    `- 不要提交、不要合并、不要动生产 tag。`,
  ];
  return lines.join("\n");
}

/**
 * Fail-closed guard for "只重派尾巴": if any codeable task id (or its text)
 * leaked into the round prompt, the card would ask the worker to redo work the
 * change has already verified. Returns the offending fragments instead of
 * shipping the card.
 */
export function tailsOnlyViolations(prompt, { codeableIds = [], codeableTexts = [] } = {}) {
  const text = String(prompt ?? "");
  const violations = [];
  for (const id of codeableIds) {
    const needle = String(id ?? "").trim();
    if (!needle) continue;
    // Ids are short (`1.1`); require a boundary so `1.1` does not match `1.10`.
    if (new RegExp(`(^|[^0-9.])${escapeRe(needle)}([^0-9.]|$)`).test(text)) {
      violations.push({ kind: "codeable-id", value: needle });
    }
  }
  for (const raw of codeableTexts) {
    const needle = String(raw ?? "").trim();
    // Short fragments are common prose; only a substantial sentence proves a leak.
    if (needle.length < 12) continue;
    if (text.includes(needle)) violations.push({ kind: "codeable-text", value: needle });
  }
  return violations;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Plan one round without touching the ledger: what to dispatch, and whether it
 * is legal at all. Pure — the caller supplies the task row, the change's
 * tasks.md text and the ids already used in this wave.
 */
export function planEnvRound({ originTask, existingTaskIds = [], tasksMd = "", now = Date.now(), openspecRoot = "openspec" } = {}) {
  const changeId = String(originTask?.changeId ?? "").trim();
  const originTaskId = String(originTask?.taskId ?? "").trim();
  if (!originTaskId) return { ok: false, code: "ENV_ROUND_ORIGIN_TASK_REQUIRED" };
  if (!changeId) return { ok: false, code: "ENV_ROUND_NO_CHANGE", taskId: originTaskId, detail: "任务没有绑定 change，无法定位尾巴" };

  const originVerdict = originTask?.evidenceRef?.gateVerdict ?? null;
  const tailIds = tailIdsOfTask(originTask);
  if (originVerdict !== ENV_GATED_PENDING || tailIds.length === 0) {
    return {
      ok: false,
      code: "ENV_ROUND_NOT_ENV_GATED",
      taskId: originTaskId,
      changeId,
      originVerdict,
      detail: originVerdict === ENV_GATED_PENDING
        ? "gate 判 env_gated_pending 但没有点名任何尾巴（证据里 envGatedPending.taskIds 为空）"
        : `只有 gate=env_gated_pending 的任务才有环境门尾巴可补（当前 gate=${originVerdict ?? "未评"}）`,
    };
  }

  const { codeable, envGated } = classifyOpenTasks(tasksMd);
  const textById = new Map(envGated.map((t) => [String(t.id), String(t.text ?? "")]));
  const tails = tailIds.map((id) => ({ id, text: textById.get(id) ?? "" }));
  const roundTaskId = nextEnvRoundTaskId(originTaskId, existingTaskIds);
  const evidenceTarget = evidenceRelPath({ changeId, roundTaskId });
  const prompt = envRoundPrompt({ changeId, originTaskId, roundTaskId, tails, evidenceTarget, openspecRoot });
  const acceptance = envRoundAcceptance({ tails, target: evidenceTarget });
  // The gate's pending list is the authority on what a tail IS (D2: 不重分类).
  // The classifier only supplies text, so a tasks.md edited between dispatch and
  // now can make a tail read "codeable" — that is drift, not a leak, and must
  // not block the round. Ids already named as tails are therefore excluded from
  // the codeable set before the leak check.
  const codeableOutsideTails = codeable.filter((t) => !tailIds.includes(String(t.id)));
  const violations = tailsOnlyViolations(prompt, {
    codeableIds: codeableOutsideTails.map((t) => t.id),
    codeableTexts: codeableOutsideTails.map((t) => t.text),
  });
  const base = {
    taskId: originTaskId,
    changeId,
    roundTaskId,
    round: roundOfTaskId(roundTaskId),
    tails,
    codeableTaskIds: codeableOutsideTails.map((t) => t.id),
    evidenceTarget,
    prompt,
    acceptance,
    checkedAt: nowIso(now),
  };
  if (violations.length > 0) {
    return { ok: false, code: "ENV_ROUND_PROMPT_LEAKS_CODEABLE", ...base, violations };
  }
  return { ok: true, code: "ENV_ROUND_PLANNED", ...base };
}

/**
 * The union verdict after a round: the origin's four checks are carried as pass
 * (env_gated_pending is only ever emitted when they all passed — see
 * tide-gate.js), and each tail is settled by its own evidence line. No codeable
 * check is re-judged, because none of them was re-run.
 */
export function remergeEnvRoundGate({ originTask, roundGate = null, roundTaskId = null, evidenceTarget = null } = {}) {
  const tails = tailIdsOfTask(originTask);
  const originVerdict = originTask?.evidenceRef?.gateVerdict ?? null;
  if (originVerdict !== ENV_GATED_PENDING || tails.length === 0) {
    return { ok: false, code: "ENV_ROUND_NOT_ENV_GATED", originVerdict, tails, verdict: originVerdict, verified: [], missing: tails };
  }
  const acceptance = (roundGate?.checks ?? []).find((c) => c?.id === "acceptance");
  const items = Array.isArray(acceptance?.evidence?.items) ? acceptance.evidence.items : [];
  const byId = new Map(items.map((i) => [String(i?.id ?? ""), i]));
  const verified = tails.filter((id) => byId.get(id)?.status === "pass");
  const missing = tails.filter((id) => !verified.includes(id));
  // A tail with no line in the evidence file is "still owed", not "the round
  // failed": every such tail is named, the task stays env_gated_pending, and the
  // next round picks it up. This holds even when the round's gate went red for
  // the same reason (a missing `file-contains` is a `fail` acceptance item).
  if (missing.length > 0) {
    return {
      ok: false,
      code: "ENV_ROUND_STILL_PENDING",
      verdict: ENV_GATED_PENDING,
      upgraded: false,
      verified,
      missing,
      // Named per tail so "还缺哪条" is answered without reading the round's log.
      detail: missing.map((id) => {
        const item = byId.get(id);
        return `${id}: ${item?.status ?? "no-verdict"}${item?.evidence ? ` (${item.evidence})` : ""}`;
      }),
    };
  }
  // Every tail is verified — but if the round's own gate went red on something
  // else, upgrading on top of it would launder a red run into a pass. `unknown`
  // is not a block: an unwired CI probe judges nothing, and the tail lines were
  // still read by the real evaluator.
  if (roundGate?.verdict === "block") {
    return {
      ok: false,
      code: "ENV_ROUND_BLOCKED",
      verdict: "block",
      upgraded: false,
      verified,
      missing: [],
      detail: (roundGate?.checks ?? [])
        .filter((c) => c.status === "fail")
        .map((c) => `${c.id}: ${c.reason ?? "fail"}`),
    };
  }
  return {
    ok: true,
    code: "ENV_ROUND_UPGRADED",
    verdict: "pass",
    upgraded: true,
    verified,
    missing: [],
    gate: upgradeGateFor({ originTask, verified, roundTaskId, evidenceTarget }),
  };
}

/** The gate object a full upgrade hands to completeTask (ready → done). */
export function upgradeGateFor({ originTask, verified = [], roundTaskId = null, evidenceTarget = null } = {}) {
  const carried = TIDE_GATE_CHECKS.map((id) => ({
    id,
    status: "pass",
    reason: null,
    evidence: {
      carriedFrom: originTask?.taskId ?? null,
      // Not re-run, deliberately: env_gated_pending is emitted only when every
      // check passed, so re-judging them would re-run codeable work.
      note: "gate=env_gated_pending on the origin proves these passed; env-round does not re-run them",
    },
  }));
  return {
    ok: true,
    verdict: "pass",
    checks: [
      ...carried,
      { id: "env-round", status: "pass", reason: null, evidence: { roundTaskId, verified, evidenceTarget } },
    ],
    missing: [],
    envGatedPending: { taskIds: [], count: 0, verified },
    codeableVerified: true,
    taskId: originTask?.taskId ?? null,
    upgradedBy: roundTaskId,
  };
}

// ── Evidence file (real FS; the acceptance probe reads the same bytes) ──────

/** Parse `- <id> VERIFIED|BLOCKED <text>` lines. Real read; missing file = no lines. */
export function readTailEvidence(filePath) {
  let text = "";
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch {
    return { exists: false, lines: [], verified: [], blocked: [] };
  }
  const lines = [];
  for (const raw of text.split("\n")) {
    const m = /^\s*[-*]\s+([0-9]+(?:\.[0-9]+)?|[A-Za-z][0-9.]*)\s+(VERIFIED|BLOCKED)\b(.*)$/.exec(raw);
    if (!m) continue;
    lines.push({ id: m[1], status: m[2], detail: m[3].trim() });
  }
  return {
    exists: true,
    lines,
    verified: lines.filter((l) => l.status === VERIFIED_MARK).map((l) => l.id),
    blocked: lines.filter((l) => l.status === BLOCKED_MARK).map((l) => l.id),
  };
}

// ── Tails ledger (durable, wave-close independent) ──────────────────────────

/** `<db>.env-gated-tails.json` — sits beside the wave ledger it describes. */
export function envTailsStorePath(dbPath) {
  const p = String(dbPath ?? "").trim();
  if (!p) throw new Error("ENV_TAILS_DB_PATH_REQUIRED");
  return `${p}${TAILS_STORE_SUFFIX}`;
}

/**
 * The store interface. One implementation today (JSON beside the db); folding it
 * into a `wave_env_gated_tails` table later swaps this object, not its callers.
 */
export function createEnvTailsStore(storePath) {
  if (!storePath) throw new Error("ENV_TAILS_STORE_PATH_REQUIRED");
  return {
    storePath,
    read() {
      let raw;
      try {
        raw = fs.readFileSync(storePath, "utf8");
      } catch (e) {
        if (e?.code === "ENOENT") return [];
        throw e;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // A corrupt tails ledger must not read as "no tails": that would silently
        // hide owed work. Refuse and make a human look at the file.
        throw new Error(`ENV_TAILS_LEDGER_CORRUPT: ${storePath}`);
      }
      return Array.isArray(parsed?.entries) ? parsed.entries : [];
    },
    write(entries) {
      const payload = { version: 1, updatedAt: nowIso(), entries: Array.isArray(entries) ? entries : [] };
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      const tmp = `${storePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, storePath); // atomic replace
      return payload;
    },
    upsert(next) {
      const merged = mergeTailEntries(this.read(), next);
      this.write(merged);
      return merged;
    },
  };
}

/**
 * Export the wave's env-gated tail list into the ledger face. Called at
 * closeWave time by every driver, so the list outlives the wave itself.
 */
export function exportEnvGatedTails({ storePath, tasks = [], tasksMdOf = () => "", now = Date.now(), store = null } = {}) {
  const s = store ?? createEnvTailsStore(storePath);
  const entries = [];
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const entry = tailEntryOfTask({ task, tasksMd: tasksMdOf(task?.changeId ?? null), now });
    if (entry) entries.push(entry);
  }
  if (entries.length === 0) return { ok: true, written: 0, entries: s.read(), storePath: s.storePath };
  const merged = s.upsert(entries);
  return { ok: true, written: entries.length, entries: merged, storePath: s.storePath };
}

/** Query the tail list, optionally narrowed by wave/change — works after waves close. */
export function queryEnvGatedTails({ storePath, waveId = null, changeId = null, includeClosed = true, store = null } = {}) {
  const s = store ?? createEnvTailsStore(storePath);
  return s.read().filter((e) => {
    if (!includeClosed && e.status === "done") return false;
    if (waveId && e.waveId !== waveId) return false;
    if (changeId && e.changeId !== changeId) return false;
    return true;
  });
}

/** Parent link read off a card or a ledger row (provenance for a re-dispatch). */
export function parentTaskIdOf(taskOrCard) {
  const fromCard = taskOrCard?.card?.source?.tide?.parentTaskId;
  const fromRow = taskOrCard?.parentTaskId;
  const v = fromCard ?? fromRow ?? null;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

// ── CLI ────────────────────────────────────────────────────────────────────

function arg(argv, name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
}
const has = (argv, name) => argv.includes(`--${name}`);

const USAGE = [
  "用法: tide env-round <taskId> [options]",
  "      tide env-round --tails [--wave <id>] [--change <id>] [--json]",
  "",
  "  <taskId>         gate=env_gated_pending 的任务 id（tide list 里 status=ready 且 remark 带尾巴的）",
  "  --wave <id>      在其中开本轮（缺省 env-round-<ts>）",
  "  --db <path>      台账库（默认 TIDE_DB 或 ~/.facet/tide.db）",
  "  --repo/--cwd     仓库根 / worker 工作区（默认 = 脚本所在仓）",
  "  --harness <n>    facet chat 的 harness（默认 acp）",
  "  --model <m>      透传 facet chat",
  "  --dry-run        只出计划：派哪张卡、尾巴几条、证据文件在哪",
  "  --json           结构化输出",
  "  --tails          列出已落台账的环境门尾巴清单（跨已关闭 wave 可查）",
  "",
  "退出码: 0 升 pass / 4 仍 env_gated_pending（如实仍缺）/ 2 入参错 / 1 失败或被拒",
].join("\n");

/**
 * Run one env-round pass. `argv` is the CLI vector without the node/script
 * prefix; the exit code is RETURNED so facet's bundled `tide env-round` can
 * call it in process (facet-cli-tide-script-selfsufficiency 2.2).
 */
export async function main(argv = process.argv.slice(2)) {
  const json = has(argv, "json");
  const repoRoot = path.resolve(arg(argv, "repo", path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")));
  const dbPath = path.resolve(arg(argv, "db", process.env.TIDE_DB || path.join(process.env.HOME || ".", ".facet", "tide.db")));
  const storePath = envTailsStorePath(dbPath);

  if (argv.length === 0 || has(argv, "help") || argv[0] === "--help") {
    console.log(USAGE);
    return 0;
  }

  // Read-only face: the tail list survives wave closure.
  if (has(argv, "tails")) {
    const entries = queryEnvGatedTails({
      storePath,
      waveId: arg(argv, "wave", null),
      changeId: arg(argv, "change", null),
    });
    if (json) {
      console.log(JSON.stringify({ db: dbPath, store: storePath, envGatedTails: entries }, null, 2));
      return 0;
    }
    if (entries.length === 0) {
      console.log(`tide env-round: 台账里没有环境门尾巴（${storePath}）`);
      return 0;
    }
    for (const e of entries) {
      console.log(`${e.taskId}  change=${e.changeId ?? "-"}  wave=${e.waveId ?? "-"}  status=${e.status ?? "-"}  tails=${e.tails.length}`);
      for (const t of e.tails) console.log(`  · ${t.id}${t.text ? ` ${t.text}` : ""}`);
    }
    return 0;
  }

  const originTaskId = argv[0];
  if (!originTaskId || String(originTaskId).startsWith("--")) {
    console.error("tide env-round: 需要 <taskId>（或 --tails 查已落台账的尾巴清单）");
    return 2;
  }

  // The ledger is the only part that needs native deps (better-sqlite3 through
  // lib/wave-ledger.js). Loaded here, not at module scope, so the pure selectors
  // and the `--tails` read face work on a tree without node_modules.
  let ledger;
  try {
    ledger = await import("../lib/wave-ledger.js");
  } catch (e) {
    console.error(`tide env-round: 台账模块不可用（${e?.message ?? e}）——先 npm install（better-sqlite3），或用 --tails 只读尾巴清单`);
    return 1;
  }
  ledger.configureWaveLedgerDb(dbPath);
  const originTask = ledger.getTask(originTaskId);
  if (!originTask) {
    console.error(`tide env-round: 台账里没有任务 ${originTaskId}（tide list 看 id）`);
    return 2;
  }
  const changeId = String(originTask.changeId ?? "").trim();
  const tasksMdPath = changeId ? path.join(repoRoot, "openspec", "changes", changeId, "tasks.md") : null;
  let tasksMd = "";
  try {
    tasksMd = tasksMdPath && fs.existsSync(tasksMdPath) ? fs.readFileSync(tasksMdPath, "utf8") : "";
  } catch { /* unreadable tasks.md → tails keep ids with empty text */ }

  // Round ids are per-origin and monotonic. Every round opens its OWN wave, so
  // "ids used" has to be probed from the ledger itself — an origin's wave holds
  // at most one of them.
  const existingIds = [];
  for (let n = 1; n <= 200; n += 1) {
    const candidate = `${ENV_ROUND_PREFIX}-${originTaskId}-r${n}`;
    if (!ledger.getTask(candidate)) break;
    existingIds.push(candidate);
  }
  const plan = planEnvRound({ originTask, existingTaskIds: existingIds, tasksMd, openspecRoot: "openspec" });
  if (!plan.ok) {
    console.error(`tide env-round: ${plan.code} —— ${plan.detail ?? "拒绝出卡"}`);
    if (plan.violations?.length) for (const v of plan.violations) console.error(`  · 泄漏 ${v.kind}: ${v.value}`);
    if (json) console.log(JSON.stringify(plan, null, 2));
    return 1;
  }

  const summary = {
    taskId: plan.taskId,
    changeId: plan.changeId,
    roundTaskId: plan.roundTaskId,
    roundIndex: plan.round,
    tails: plan.tails,
    codeableTaskIds: plan.codeableTaskIds,
    evidenceTarget: plan.evidenceTarget,
  };

  if (has(argv, "dry-run")) {
    summary.dryRun = true;
    if (json) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`tide env-round: 计划派 ${plan.roundTaskId}（原任务 ${plan.taskId}，change ${plan.changeId}）`);
      console.log(`  尾巴 ${plan.tails.length} 条: ${plan.tails.map((t) => t.id).join(", ")}`);
      console.log(`  codeable 零重跑（${plan.codeableTaskIds.length} 条进黑名单）→ 证据文件 ${plan.evidenceTarget}`);
      console.log("--dry-run: 未派发、未写台账");
    }
    return 0;
  }

  const runCwd = path.resolve(arg(argv, "cwd", repoRoot));
  const { buildTideTaskCard } = await import("../server/tide-task-card.js");
  const { registerTideCard, dispatchOffered } = await import("../server/tide-dispatch.js");
  const { offerTask, closeWave, createWave, completeTask, recordTaskEvent } = ledger;

  // A round is its own lane: it must not depend on (or be blocked by) the wave
  // that produced the tail — that wave is already closed. A crashed earlier
  // round can leave this lane open, so clear it instead of failing the dispatch.
  let wave = null;
  try {
    for (const stale of ledger.listWaves({ fleetId: "tide-env-round" })) {
      if (ledger.getWaveLedger(stale)?.status === "open") closeWave(stale);
    }
    wave = createWave({
      customId: `env-round-${Date.now()}`,
      fleetId: "tide-env-round",
      capacity: 1,
    });
    const whitelist = [...new Set([...(originTask.fileWhitelist ?? []), plan.evidenceTarget])];
    const card = buildTideTaskCard({
      taskId: plan.roundTaskId,
      title: `${plan.changeId} [env-round r${plan.round}]`,
      prompt: plan.prompt,
      waveId: wave.waveId,
      changeId: plan.changeId,
      repo: originTask.repo ?? repoRoot,
      baseSha: originTask.baseSha ?? (await gitHead(runCwd)),
      branch: originTask.branch ?? (await gitBranch(runCwd)),
      fileWhitelist: whitelist.length > 0 ? whitelist : [plan.evidenceTarget],
      acceptance: plan.acceptance,
      deliverable: "required",
      deadlineSeconds: Number(arg(argv, "turn-deadline-ms", String(30 * 60 * 1000))) / 1000,
      parentTaskId: plan.taskId,
      // The tails ARE this card's codeable work: the round exists to judge them,
      // so they must not be excluded from its own gate.
      taskClass: { codeableTaskIds: plan.tails.map((t) => t.id) },
    });
    registerTideCard(card);
    offerTask(plan.roundTaskId);
  } catch (e) {
    // An abandoned attempt must not leave an open lane behind: the next round
    // into the same fleet would be refused by createWave's one-open-wave guard.
    if (wave) closeWave(wave.waveId);
    console.error(`tide env-round: 出卡/开波失败 —— ${e?.message ?? e}`);
    return 1;
  }

  // Convergence probe: the evidence file is this round's deliverable. The
  // backlog driver's probe deliberately ignores `openspec/` paths, and a round
  // writes nothing else — without this the turn would read "no deliverable" and
  // never reach the gate.
  const evidenceAbs = path.join(runCwd, plan.evidenceTarget);
  const evidenceProbe = async () => {
    const ev = readTailEvidence(evidenceAbs);
    return ev.exists && ev.lines.length > 0
      ? { observed: true, reason: "env_round_evidence", files: [plan.evidenceTarget] }
      : { observed: false, reason: "no_deliverable", files: [] };
  };

  const harness = arg(argv, "harness", process.env.FACET_HARNESS || "acp");
  const model = arg(argv, "model", null);
  const runner = await buildFacetRunner({ repoRoot, runCwd, harness, model });

  let roundResult = null;
  try {
    const dispatched = await dispatchOffered({
      waveId: wave.waveId,
      agent: `env-round-${harness}`,
      runner,
      limit: 1,
      heartbeatMs: 5000,
      turnDeadlineMs: Number(arg(argv, "turn-deadline-ms", String(30 * 60 * 1000))),
      openspecRoot: path.join(repoRoot, "openspec"),
      probe: evidenceProbe,
      cwdForTask: () => runCwd,
    });
    roundResult = dispatched.results?.[0] ?? null;
  } finally {
    closeWave(wave.waveId);
  }

  const roundGate = roundResult?.gate ?? null;
  const merged = remergeEnvRoundGate({
    originTask,
    roundGate,
    roundTaskId: plan.roundTaskId,
    evidenceTarget: plan.evidenceTarget,
  });
  const evidence = readTailEvidence(evidenceAbs);

  summary.round = {
    taskId: plan.roundTaskId,
    status: ledger.getTask(plan.roundTaskId)?.status ?? null,
    verdict: roundGate?.verdict ?? null,
    gateStatus: roundResult?.stage ?? null,
  };
  summary.evidence = { path: plan.evidenceTarget, exists: evidence.exists, verified: evidence.verified, blocked: evidence.blocked };
  summary.verdict = merged.verdict;
  summary.verified = merged.verified;
  summary.missing = merged.missing;
  summary.codeableRerun = false;

  // Ledger trail on the ORIGIN: "a tail round ran, here is what it changed".
  recordTaskEvent(plan.taskId, "task.env_round", {
    detail: {
      roundTaskId: plan.roundTaskId,
      round: plan.round,
      tails: plan.tails.map((t) => t.id),
      verdict: merged.verdict,
      verified: merged.verified,
      missing: merged.missing,
      evidence: plan.evidenceTarget,
      codeableRerun: false,
    },
    now: Date.now(),
  });

  let upgraded = false;
  if (merged.upgraded && merged.gate) {
    const done = completeTask(plan.taskId, { gate: merged.gate, now: Date.now() });
    summary.settlement = { ok: done.ok, code: done.code ?? "DONE", status: done.task?.status ?? null };
    upgraded = done.ok === true;
    if (!upgraded) {
      // The gate said pass but the ledger refused the edge (e.g. the task is no
      // longer `ready`). Never report this as an upgrade.
      console.error(`tide env-round: 尾巴全验但台账拒绝写完成 —— ${done.code ?? "?"}（task ${plan.taskId} status=${done.status ?? "?"}）`);
    }
  } else {
    summary.settlement = { ok: false, code: merged.code, status: ledger.getTask(plan.taskId)?.status ?? null };
  }

  // The tails list stays accurate. Fully verified → the entry goes away (there is
  // nothing left to dispatch; a stale one would keep advertising owed work).
  // Still pending → re-export, so the next round sees the same tails.
  const store = createEnvTailsStore(storePath);
  if (upgraded) {
    store.write(store.read().filter((e) => e.taskId !== plan.taskId));
  } else {
    exportEnvGatedTails({
      storePath,
      tasks: [ledger.getTask(plan.taskId)].filter(Boolean),
      tasksMdOf: () => tasksMd,
      now: Date.now(),
      store,
    });
  }

  if (json) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`tide env-round: ${plan.taskId} → ${plan.roundTaskId}（change ${plan.changeId}）`);
    console.log(`  尾巴 ${plan.tails.length} 条: ${plan.tails.map((t) => t.id).join(", ")}`);
    console.log(`  证据 ${plan.evidenceTarget}: ${evidence.exists ? `已写（VERIFIED ${evidence.verified.join(",") || "-"} / BLOCKED ${evidence.blocked.join(",") || "-"}）` : "未写"}`);
    console.log(`  重评: ${merged.verdict}${merged.missing.length ? `（仍缺 ${merged.missing.join(",")}）` : ""}  codeable 零重跑`);
  }
  if (upgraded) {
    if (!json) console.log(`  ✓ gate 升 pass，${plan.taskId} 记完成`);
    return 0;
  }
  if (merged.verdict === ENV_GATED_PENDING) {
    if (!json) {
      console.error(`  … 仍 env_gated_pending（不记 pass）：${merged.missing.join(", ")}`);
      if (merged.detail?.length) for (const d of merged.detail) console.error(`      ${d}`);
    }
    return 4;
  }
  if (!json) console.error(`  ✗ ${merged.code}${merged.detail ? `: ${JSON.stringify(merged.detail)}` : ""}`);
  return 1;
}

/** The facet-backed runner, same seam the backlog driver uses (tide → facet chat). */
async function buildFacetRunner({ repoRoot, runCwd, harness, model }) {
  const { execFileSync } = await import("node:child_process");
  const { facetChatArgs } = await import("./tide.mjs");
  return {
    name: "facet-chat",
    async runTask(_task, { prompt, cwd = null } = {}) {
      const work = cwd || runCwd;
      const { command, args } = facetChatArgs({ prompt, work, harness, model, json: true });
      const out = execFileSync(command, args, {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, FACET_HOME: path.join(work, ".facet-home") },
      });
      const line = out.split("\n").reverse().find((l) => l.trim().startsWith("{") && l.includes('"stopReason"'));
      if (!line) throw new Error(`facet chat produced no JSON result line:\n${out.slice(0, 400)}`);
      const j = JSON.parse(line);
      if (!j.ok) throw new Error(`facet chat not ok: ${JSON.stringify(j).slice(0, 200)}`);
      return { text: j.text ?? "", stopReason: j.stopReason ?? "unknown", usage: null, facetSessionId: j.sessionId ?? null };
    },
  };
}

async function gitHead(cwd) {
  const { execFileSync } = await import("node:child_process");
  try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim(); } catch { return null; }
}
async function gitBranch(cwd) {
  const { execFileSync } = await import("node:child_process");
  try { return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8" }).trim(); } catch { return null; }
}

// Bundled into facet's dist/facet.js, import.meta.url ALSO equals argv[1] — the
// entry-name guard keeps an import from self-running an env round.
const isOwnEntry = /[\\/]tide-env-round\.mjs$/.test(fileURLToPath(import.meta.url));
const isMain = isOwnEntry && isEntrypoint(import.meta.url);

if (isMain) {
  try {
    const code = await main(process.argv.slice(2));
    if (code) process.exit(code);
  } catch (err) {
    console.error(`tide env-round: ${err?.message ?? err}`);
    process.exit(1);
  }
}

export { main as mainEnvRound, USAGE as envRoundUsage };
