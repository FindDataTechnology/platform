// ── Tide turn convergence (tide-turn-convergence 1.2 / 2.1) ──────────────────
//
// The gap this closes: tide treated "the turn returned non-empty text" as
// done. claude-code-acp routinely ends a turn with an opening line
// ("我先看看仓库…") and `stopReason:"end_turn"` without doing any of the work;
// the dispatcher settled `ok`, the task went back to `ready`, and nothing
// anywhere said "this turn did not deliver". A silent false success.
//
// So convergence is judged on exactly three inputs — and never on the text:
//
//   · the adapter's stopReason   (did the turn end by itself? run out of
//                                 budget? get refused?)
//   · the worktree observation   (did a whitelisted file change, or did the
//                                 branch gain a commit since the base?)
//   · the task's own declaration (does this task need a file deliverable at
//                                 all? a Q&A card does not)
//
// `classifyConvergence` is PURE: no clock, no I/O, no text parameter. The
// observation is produced by `probeDeliverable` (the one git read) and passed
// in by the dispatcher, which is the only side that can see the worktree.
//
// `inconclusive` is a real answer, not a polite failure: a probe that cannot
// run (no cwd, not a git worktree, git missing) must not be folded into
// either verdict — turning "cannot judge" into `incomplete` would fail every
// host without git, which is the discipline every absent capability in this
// repo already gets (degrade open).

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { DELIVERABLE_DECLARATIONS, TASK_FIELDS, DEFAULT_DELIVERABLE } from "./tide-task-fields.js";

export const CONVERGENCE_VERDICTS = Object.freeze(["converged", "not_converged", "inconclusive"]);

/** Default round cap: opening line → continue → continue again, then give up. */
export const DEFAULT_CONVERGENCE_ROUNDS = 3;
export const MAX_CONVERGENCE_ROUNDS = 10;

// Per-turn wall-clock ceiling. A single round can legitimately run minutes (a
// real implementation + tool calls), but it must never be unbounded: a hung
// adapter turn otherwise blocks the whole wave forever. 20min default; 0 /
// negative / invalid falls back to the default (a 0 rollback switch would make
// dispatch await forever, which is the very hang this bounds).
export const DEFAULT_TURN_DEADLINE_MS = 20 * 60 * 1000;

export function turnDeadlineFromEnv(env = process.env) {
  const raw = Number(env?.TIDE_TURN_DEADLINE_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TURN_DEADLINE_MS;
  return Math.floor(raw);
}

/** Env-tunable cap; 0/negative/invalid falls back to the default. */
export function convergenceRoundsFromEnv(env = process.env) {
  const raw = Number(env?.TIDE_CONVERGENCE_ROUNDS);
  if (!Number.isFinite(raw) || raw < 0) return DEFAULT_CONVERGENCE_ROUNDS;
  if (raw === 0) return 0; // explicit rollback: one round, judge nothing
  return Math.min(MAX_CONVERGENCE_ROUNDS, Math.floor(raw));
}

/** The task's declaration, read through the one field vocabulary. */
export function declarationOf(task) {
  const raw = task?.[TASK_FIELDS.deliverable] ?? task?.card?.source?.tide?.[TASK_FIELDS.deliverable];
  return { deliverable: DELIVERABLE_DECLARATIONS.includes(raw) ? raw : DEFAULT_DELIVERABLE };
}

const VERDICT = (verdict, reason, basis) => ({
  verdict,
  reason,
  ...basis,
});

/**
 * The convergence verdict for one turn. See the table in design D1.
 *
 * @param {object} p
 * @param {string|null} p.stopReason   the adapter's stopReason, verbatim
 * @param {object|null} p.deliverable   { observed: true|false|null, ... } from probeDeliverable
 * @param {object|null} p.declaration   { deliverable: "required"|"none" }
 */
export function classifyConvergence({ stopReason = null, deliverable = null, declaration = null } = {}) {
  const raw = declaration?.[TASK_FIELDS.deliverable] ?? DEFAULT_DELIVERABLE;
  const decl = { deliverable: DELIVERABLE_DECLARATIONS.includes(raw) ? raw : DEFAULT_DELIVERABLE };
  const required = decl.deliverable !== "none";
  const observed = typeof deliverable?.observed === "boolean" ? deliverable.observed : null;
  const stop = typeof stopReason === "string" && stopReason.trim() ? stopReason.trim() : null;
  // The observation rides the verdict (2.1). Round N>1's prompt is built from
  // `verdict.deliverable` (buildTideContinuePrompt), so a verdict that carried
  // only the boolean made every continuation announce "白名单命中文件 0 个；
  // 分支相对基线 未知" — the worker was told it had made no progress while its
  // own files sat on disk, and the "带已观测到的进度" half of the requirement
  // was silently absent. Compact on purpose: a prompt line, not a transcript.
  const seen = {
    reason: typeof deliverable?.reason === "string" ? deliverable.reason : null,
    files: Array.isArray(deliverable?.files) ? deliverable.files.slice(0, 20) : [],
    commits: Number.isFinite(deliverable?.commits) ? deliverable.commits : null,
  };
  const basis = { stopReason: stop, observed, required, declaration: decl.deliverable, deliverable: seen };

  // Hard evidence of delivery outranks every stop reason: convergence answers
  // "did anything real land", not "is the work good" (the gate owns quality).
  if (observed === true) return VERDICT("converged", "deliverable_observed", basis);
  // Cancellation is settled before convergence ever asks; never re-dispatch it.
  if (stop === "cancelled") return VERDICT("inconclusive", "cancelled", basis);
  if (stop === null) return VERDICT("inconclusive", "stop_reason_missing", basis);
  if (stop === "end_turn") {
    if (!required) return VERDICT("converged", "declared_no_deliverable", basis);
    if (observed === false) return VERDICT("not_converged", "opening_only_no_deliverable", basis);
    return VERDICT("inconclusive", "deliverable_unobservable", basis);
  }
  if (stop === "max_tokens" || stop === "max_turn_requests" || stop === "refusal") {
    return VERDICT("not_converged", "ended_prematurely", basis);
  }
  return VERDICT("inconclusive", `stop_reason_unknown:${stop}`, basis);
}

// ── The one git read behind the observation ─────────────────────────────────

function parsePorcelain(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    if (line.length < 4) continue; // "XY <path>": two status chars, one space
    let p = line.slice(3);
    const arrow = p.indexOf(" -> ");
    if (arrow >= 0) p = p.slice(arrow + 4); // rename: take the new path
    if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
    if (p) out.push(p);
  }
  return out;
}

const uniq = (xs) => [...new Set(xs)];
const CAP = 200; // evidence is a sample, not a transcript

// ── Whitelist matching: a file, or a SCOPE ──────────────────────────────────
//
// A card's `fileWhitelist` mixes two kinds of entry: single files, and scopes.
// The board writes a scope as `./` ("the repo root is the declared scope",
// facet/board-dispatch.js) and the change cards write `openspec/changes/<id>/`.
// Exact-string matching read BOTH as "matches no path at all", so a task whose
// every edit landed inside its declared scope observed zero deliverables and
// was judged `not_converged` on every round — real work scored as an opening
// line, and because a worker is told not to commit, `commits` stayed 0 too.
// That is a false negative in the one direction that matters here: it never
// lets a fake green through, it buries real delivery in 3 continuation rounds
// and a settle reason of `incomplete` (observed live: a change fully written
// under `openspec/changes/tide-turn-convergence/` reported "命中文件 0 个").
const WHOLE_TREE = Object.freeze([".", "./", "*", "**", "**/*"]);

/** Normalize one entry: git never emits a leading `./`, so neither should we.
 *  Also strip a single leading `.` for dot-directories (e.g., `.github/` → `github/`)
 *  because whitelist entries from cards often omit the leading dot while git status
 *  includes it for dot-directories. Dot-files (e.g., `.env`) are NOT stripped. */
const entryPath = (entry) => String(entry ?? "").trim().replace(/^(?:\.\/)+/, "").replace(/^\.(?=[^\/]+\/)/, "");

/**
 * The scope prefix an entry declares, or null when it names one file.
 * `./` → "" (whole tree); `dir/` and `dir/**` → "dir"; `lib/*` → "lib".
 */
export function whitelistScopeOf(entry) {
  const raw = String(entry ?? "").trim();
  if (!raw) return null;
  if (WHOLE_TREE.includes(raw)) return "";
  const e = entryPath(raw);
  if (WHOLE_TREE.includes(e)) return "";
  if (e.endsWith("/**")) return e.slice(0, -3).replace(/\/+$/, "");
  if (e.endsWith("/*")) return e.slice(0, -2).replace(/\/+$/, "");
  if (e.endsWith("/")) return e.replace(/\/+$/, "");
  return null;
}

/** Does `file` fall inside `entry`? Exact for a file entry, subtree for a scope. */
export function whitelistMatches(entry, file) {
  const f = entryPath(String(file ?? ""));
  if (!f) return false;
  const scope = whitelistScopeOf(entry);
  if (scope === null) return entryPath(entry) === f;
  return scope === "" || f === scope || f.startsWith(`${scope}/`);
}

/** Is any whitelisted path touched? Exported so the gate and probe agree. */
export function fileInWhitelist(file, whitelist = []) {
  if (!Array.isArray(whitelist) || whitelist.length === 0) return false;
  return whitelist.some((entry) => whitelistMatches(entry, file));
}

/**
 * Observe the worktree for one turn: a whitelisted file changed, or the
 * branch is ahead of the base. `observed:null` means "cannot judge" and is
 * never converted into a failure by the caller.
 *
 * @param {object} p
 * @param {string|null} p.cwd
 * @param {string|null} p.baseSha
 * @param {string[]} p.fileWhitelist
 * @param {Function} [p.exec] injectable for tests (defaults to execFileSync)
 */
export function probeDeliverable({
  cwd = null,
  baseSha = null,
  fileWhitelist = [],
  exec = execFileSync,
  timeoutMs = 20_000,
} = {}) {
  const unavailable = (reason, err = null) => ({
    observed: null,
    reason,
    cwd: cwd ?? null,
    baseSha: baseSha ?? null,
    files: [],
    anyFiles: [],
    commits: null,
    error: err ? String(err?.message ?? err) : null,
  });
  if (!cwd || typeof cwd !== "string") return unavailable("no_cwd");
  if (!existsSync(cwd)) return unavailable("cwd_missing");

  const git = (args) => String(exec("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "ignore"],
  }) ?? "");

  let statusText;
  try {
    git(["rev-parse", "--is-inside-work-tree"]);
    statusText = git(["status", "--porcelain=v1", "--untracked-files=all"]);
  } catch (err) {
    return unavailable("not_a_git_worktree", err);
  }

  const anyWorking = parsePorcelain(statusText);
  const whitelist = Array.isArray(fileWhitelist)
    ? fileWhitelist.filter((f) => typeof f === "string" && f.trim())
    : [];

  let committed = [];
  let commits = null;
  let baseReadable = false;
  if (baseSha) {
    try {
      git(["rev-parse", "--verify", "--quiet", `${baseSha}^{commit}`]);
      baseReadable = true;
      // `<base>` vs the working tree covers committed AND uncommitted changes.
      committed = git(["diff", "--name-only", String(baseSha), "--"])
        .split("\n").map((s) => s.trim()).filter(Boolean);
      const n = Number.parseInt(git(["rev-list", "--count", `${baseSha}..HEAD`]).trim(), 10);
      commits = Number.isFinite(n) ? n : null;
    } catch {
      baseReadable = false;
    }
  }

  const anyFiles = uniq([...anyWorking, ...committed]).slice(0, CAP);
  const files = anyFiles.filter((f) => fileInWhitelist(f, whitelist));
  const observed = files.length > 0 || (commits ?? 0) > 0
    ? true
    : baseReadable || !baseSha
      ? false
      // A base we cannot resolve leaves the branch half-judgeable: the working
      // tree says "nothing changed", but a commit-only delivery would be
      // invisible. Say so instead of guessing in either direction.
      : null;
  return {
    observed,
    reason: observed === true
      ? "deliverable_observed"
      : observed === false
        ? "no_deliverable"
        : "base_unreadable",
    cwd,
    baseSha: baseSha ?? null,
    files,
    anyFiles,
    commits,
    baseReadable,
  };
}

/** Read-face label for the terminal reasons that need one (2.2 + acp-turn-watchdog). */
export function settleReasonLabel(reason) {
  if (reason === "incomplete") return "未跑完";
  if (reason === "turn_timeout") return "回合超时（单轮超过期限，已中断）";
  // acp-turn-watchdog D5: same layer as `turn_timeout`, a different fact. The
  // watchdog cancelled a turn that stopped moving — that is evidence about the
  // AGENT, not a deadline we imposed, and not environment noise either (the
  // retry ladder must not re-buy the same silence).
  if (reason === "turn_stalled") return "回合停摆（代理静默超阈值，已取消；不是回合超时，也不重试）";
  return null;
}

// ── The structured turn-failure envelope (acp-turn-watchdog 3.1) ─────────────
//
// `facet chat --json` writes one machine-readable line on a failed turn
// (`{ok:false, error:{code, message, stalled?}}`, 2.1). Before this, the
// backlog runner classified a failed turn from TEXT (`envKillByText`) plus a
// structural "did anything change" probe — and silence satisfies the
// structural probe by construction, so a stalled turn was classified as an
// environment blip and retried twice, buying the same silence twice.
//
// The code is the verdict: `TURN_STALLED` means the adapter's watchdog
// cancelled a turn that made no progress. This module stays pure — the parser
// and the detail shape live here so `node --test server/tide-convergence.test.js`
// can pin them, and the runner only wires them to a settle.

/** The adapter's structured stall code (agent-runner/harness/acp.js). */
export const TURN_STALLED_CODE = "TURN_STALLED";

/** The code `facet chat` stamps on a failed turn that carried no code at all. */
export const TURN_FAILED_CODE = "TURN_FAILED";

/**
 * The last structured failure envelope in `stdout`, or null.
 *
 * Scanned from the END: the envelope is the line `writeTurnFailureEnvelope`
 * flushes right before the rethrow, so it is the last thing on the pipe, and
 * other JSON frames (JSON-RPC traffic, a partial result line) may precede it.
 * A numeric JSON-RPC code (e.g. `-32005`, the dsh harness's failure face) is a
 * REAL code and is kept as-is — it is not "missing".
 */
export function turnFailureOf(stdout) {
  if (typeof stdout !== "string" || !stdout) return null;
  const lines = stdout.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    // Cheap gate before JSON.parse: every candidate line names an error and
    // opens as an object. A 400KB stdout must not be JSON-parsed line by line.
    if (!line.startsWith("{") || !line.includes('"error"')) continue;
    let parsed;
    try { parsed = JSON.parse(line); } catch { continue; }
    if (!parsed || typeof parsed !== "object" || parsed.ok !== false) continue;
    const error = parsed.error && typeof parsed.error === "object" ? parsed.error : {};
    const raw = error.code;
    const code = typeof raw === "string" && raw.trim()
      ? raw.trim()
      : typeof raw === "number" && Number.isFinite(raw) ? raw : TURN_FAILED_CODE;
    return {
      code,
      message: typeof error.message === "string" ? error.message : String(error.message ?? ""),
      stalled: error.stalled && typeof error.stalled === "object" ? error.stalled : null,
    };
  }
  return null;
}

/** Did the turn watchdog cancel this turn? (exact code — never a text match) */
export function isTurnStalled(failure) {
  return Boolean(failure) && failure.code === TURN_STALLED_CODE;
}

/**
 * The detail tide files with `task.turn_stalled`.
 *
 * The spec names three facts — `reason` / `silentMs` / `lastUpdate` — and the
 * adapter's `stalled` payload carries them; the threshold and pulse count ride
 * along when present because they are what an operator checks against the env
 * they set. Absent fields stay null: this is an evidence shape, and an invented
 * number reads exactly like a measured one.
 */
export function turnStallDetailOf(failure) {
  const stalled = failure?.stalled && typeof failure.stalled === "object" ? failure.stalled : {};
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    reason: str(stalled.reason) ?? "stall",
    silentMs: num(stalled.silentMs),
    lastUpdate: str(stalled.lastUpdate),
    thresholdMs: num(stalled.thresholdMs),
    pulses: num(stalled.pulses),
    cancelled: typeof stalled.cancelled === "boolean" ? stalled.cancelled : null,
    message: str(failure?.message),
  };
}
