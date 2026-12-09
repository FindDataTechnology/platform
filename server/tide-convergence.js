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
  const basis = { stopReason: stop, observed, required, declaration: decl.deliverable };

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
  const files = anyFiles.filter((f) => whitelist.includes(f));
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

/** Read-face label for the one terminal reason that needs one (2.2). */
export function settleReasonLabel(reason) {
  if (reason === "incomplete") return "未跑完";
  if (reason === "turn_timeout") return "回合超时（单轮超过期限，已中断）";
  return null;
}
