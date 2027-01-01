#!/usr/bin/env node
// ── tide-ci-reader: the unattended reader the closed loop was missing ────────
//
// WHY (2026-12-11, user via b5): "为什么是你来盯着 e2e，这不应该是 tide 自己
// 就能处理的工作吗". Every tide-regate / settle in this workspace had been run BY
// HAND after eyeballing `gh run list`. The probes existed (tide-regate,
// settle-collected, probe-role-dispatch-compliance) but nothing scheduled read
// them — the closed-loop constraint's exact debt shape.
//
// What it does, once per invocation (launchd every 20 min):
//   1. Find the newest public snapshot (`snapshot: paas gitee/main <sha>` in the
//      commit message) via the commits API — one call, no sleeping/polling.
//   2. Read ALL check-runs for that commit in one call. Terminal + every run
//      success → green; anything failing → red; still running → wait (exit 0).
//   3. Green and not yet processed (idempotent state file): re-judge every
//      `ready` ledger task through tide-regate --ci-snapshot, batch summary.
//      Red: write a `task.ci_red` event per blocked task (visible on the board)
//      and print a readable summary.
//
// tide-merge-queue-preview-ci (2026-12-23) split the red face in two:
//   - MAIN snapshot red is a fix-forward incident (`task.main_ci_incident` +
//     `fix-ci-*`), never a per-change verdict. Merge placeholders (`--merge`)
//     are excluded from every CI-shaped write: their done is the merge queue's
//     landed event, so a red main can no longer freeze every change on
//     `skip_ci_pending` (the measured 358.1h + 117.4h collateral wait).
//   - `snapshot: paas preview/<changeId> <sha>` commits are judged per change
//     (`task.preview_ci_red`): a red preview holds only that batch.
// With `mergeQueue.pinGreenBaseline` on, the judge baseline is the newest GREEN
// snapshot; a newer red is reported as an incident without taking the baseline.
//
// Exit codes: 0 = nothing to do / processed fine, 1 = red carried but written,
// 2 = could not judge (no snapshot, gh failure) — never a silent green.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync, mkdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { decideRerun, filterSnapshotRuns, rerunArgsFor } from "./lib/ci-rerun.mjs";
import { cardVerdict, classifySnapshot } from "../lib/ci-tiering.mjs";
import { failingFilesFromLog, planJudgeFixes, renderJudgeFixFiles } from "./lib/judge-fix.mjs";
import { loadMergeQueuePolicy, mergeQueuePolicyOf } from "./tide-merge-queue.mjs";
import { DEFAULT_POLICY } from "../lib/tide-policy.js";
import { configureWaveLedgerDb, getTask, listTaskEvents, recordTaskEvent } from "../lib/wave-ledger.js";
import { isPgBackend, pgSyncDb } from "../lib/tide-sync-db.js";

const require = createRequire(import.meta.url);
// TIDE_CI_READER_REPO keeps the mutable landing checkout (openspec/changes
// commits) separate from the immutable release the code runs from.
const REPO = path.resolve(
  process.env.TIDE_CI_READER_REPO || path.join(path.dirname(fileURLToPath(import.meta.url)), ".."),
);
const REPO_SLUG = "FindDataTechnology/platform";
const STATE = path.join(os.homedir(), ".facet", "ci-reader-state.json");
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");

// ── snapshot tiering (change tide-ci-snapshot-tiering) ──────────────────────
// The card's `ci` check is named "this card's delivered CI is green", but it
// used to be judged as "every workflow on the snapshot is green" — a 38-minute
// iOS build took the whole repo's verdict hostage (user 2026-12-14: 「为什么不同
// 模块的 ci 快照可以卡到所有的模块，这个模式设计我觉得有点问题」). Tiering
// splits the snapshot: the gate suite (ci.yml) still blocks every card; a
// product suite only blocks cards whose delivery touches its build surface.
// Pure so the judge is testable without gh / sqlite; main() feeds it the same
// check-runs the reader already fetches.

const UNRESOLVED_WORKFLOW = "unknown";

const statusOf = (run) => run.status !== "completed" ? "pending"
  : ["success", "skipped", "neutral", "cancelled"].includes(run.conclusion) ? "green" : "red";

/**
 * Which WORKFLOW a check-run belongs to. Check-run names are job-level
 * ("unit (shard 3/8)", "Generate resources"), so a job name is NOT evidence of
 * a workflow — using it as one files a red under a workflow key no card's
 * changed_files can ever match, i.e. a gate red that blocks nobody. Attribution
 * therefore requires the workflow path or workflow name; anything else is
 * UNRESOLVED and snapshotTierOf fails closed into the gate tier.
 */
export function workflowKeyOf(run) {
  const fromPath = run?.path ? path.posix.basename(run.path).replace(/\.ya?ml$/, "") : null;
  const raw = String(fromPath || run?.workflowName || "").trim();
  if (!raw) return UNRESOLVED_WORKFLOW;
  if (/^ci$/i.test(raw) || /^ci\s*[/:]/i.test(raw)) return "ci.yml";
  return raw.toLowerCase();
}

/** Aggregates job-level check-runs into gate-tier / product-tier status. */
export function snapshotTierOf(checks) {
  const byWorkflow = new Map();
  for (const run of checks?.runs ?? []) {
    const key = workflowKeyOf(run);
    const status = statusOf(run);
    const prev = byWorkflow.get(key);
    if (!prev || status === "red" || (status === "pending" && prev !== "red")) byWorkflow.set(key, status);
  }
  return classifySnapshot([...byWorkflow].map(([workflowName, status]) => ({
    // A run we cannot attribute to a workflow lands in the GATE tier: the gate
    // blocks every card, so an unattributable red stays a full block rather
    // than silently clearing cards whose own surface nothing checked. Same
    // fail-closed rule filterSnapshotRuns applies to unknown trigger events.
    workflowName: workflowName === UNRESOLVED_WORKFLOW ? "ci.yml" : workflowName,
    conclusion: status === "green" ? "success" : status === "red" ? "failure" : "pending",
  })));
}

/**
 * The card-level ci verdict: gate tier + only the product suites its delivery
 * touches. `green` is what the reader acts on; `verdict`/`relevanceUnknown`
 * are the words the board and the ci_red detail carry.
 */
export function quickGreenOf(checks, changedFiles) {
  const tier = snapshotTierOf(checks);
  const { verdict, relevanceUnknown } = cardVerdict(tier, { changedFiles });
  return { ...tier, verdict, green: verdict === "green", relevanceUnknown };
}

export function parseChangedFiles(output) {
  return String(output ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}

/**
 * Delivery diff of the collected commit (`git show --name-only`). Empty output
 * means relevance is genuinely unknown → fail-open and COUNTED in ci_red, never
 * silently green.
 */
export function changedFilesOf(sha, { repoRoot = REPO } = {}) {
  if (!sha) return [];
  try {
    return parseChangedFiles(execFileSync("git", ["-C", repoRoot, "show", "--name-only", "--format=", sha], { encoding: "utf8", timeout: 20_000 }));
  } catch { return []; }
}

/**
 * The collected commit is only a proxy: when the newest change-dir commit is a
 * verifier-note / spec-tick commit, its own diff is change-dir-only, and an app
 * card would read as "delivery never touched app/**" → cleared while app-build
 * is red (the exact misread tiering must not introduce). Widen such a read to
 * the card's collected range (base..mergedSha — the range tide-regate's
 * file-whitelist probe reads); a normal delivery diff stays as-is so peers'
 * merged work never leaks into this card's relevance.
 */
export function deliveredFilesOf(task, mergedSha, { repoRoot = REPO } = {}) {
  if (!mergedSha) return [];
  const own = changedFilesOf(mergedSha, { repoRoot });
  const changeId = task?.change_id ?? task?.changeId ?? null;
  const changeDir = changeId ? `openspec/changes/${changeId}/` : null;
  if (own.length > 0 && !(changeDir && own.every((f) => f.startsWith(changeDir)))) return own;
  const base = task?.base_sha ?? task?.baseSha ?? null;
  if (base) {
    try {
      const range = parseChangedFiles(execFileSync("git", ["-C", repoRoot, "diff", "--name-only", base, mergedSha, "--"], { encoding: "utf8", timeout: 20_000 }));
      if (range.length > 0) return range;
    } catch { /* base not in this clone: keep the narrow read (counted as unknown) */ }
  }
  return own;
}

/**
 * The row every relevance read must judge on: the batch row (ids only, from
 * `judgeableTaskIds`) merged with the FULL task.
 *
 * `judgeableTaskIds` selects `t.task_id, t.change_id` — nothing else. A
 * relevance read off that bare row has no `base_sha` and no
 * `card.source.tide.*`, so `deliveredFilesOf` cannot widen a change-dir-only
 * collected commit and the delivery reads as "touched nothing outside
 * openspec/". That is not "irrelevant", it is "unknown": judged on the bare row
 * the ci_red detail said `green` (and counted `relevance_unknown: 0`) for
 * exactly the app cards the loop below then held. Same input, two answers —
 * the detail must be computed on the row the judge uses.
 */
export function mergeCardRow(row, task) {
  if (!task || typeof task !== "object") return row;
  const id = row?.task_id ?? row?.taskId ?? null;
  return {
    ...row,
    ...task,
    task_id: id,
    taskId: id,
    change_id: task.change_id ?? task.changeId ?? row?.change_id ?? null,
  };
}

/**
 * The `task.ci_red` detail. Tiering MUST NOT erase the snapshot-level red
 * event: the raw failing check-run names stay, the per-tier status is spelled
 * out, and the cards whose relevance could not be determined are counted
 * (`relevance_unknown`) instead of silently passing.
 */
export function ciRedDetailOf(snapshot, checks, tier, verdicts = [], { scope = null, mergeWait = null } = {}) {
  return {
    snapshot: snapshot.sha,
    failed: (checks.failed ?? []).map((f) => `${f.name}:${f.conclusion}`),
    gateTier: tier.gateTier,
    productTier: tier.productTier,
    relevance_unknown: verdicts.filter((v) => v.relevanceUnknown).length,
    ...(scope ? { scope } : {}),
    ...(mergeWait === null ? {} : { mergeWait }),
  };
}

export const MAIN_CI_INCIDENT_EVENT = "task.main_ci_incident";

/**
 * Classify a snapshot commit subject. Main snapshots judge the repository's
 * baseline; preview snapshots (`snapshot: paas preview/<changeId> <sha>`) judge
 * one change's rebase candidate and MUST NOT be used as a peer's baseline.
 */
export function snapshotScopeOf(message) {
  const subject = String(message ?? "").replace(/\r\n?/g, "\n").split("\n", 1)[0].trim();
  const preview = /^snapshot:\s*paas\s+preview\/([A-Za-z0-9._-]+)\s+([0-9a-f]{7,40})\b/i.exec(subject);
  if (preview) return { kind: "preview", changeId: preview[1], baseSha: preview[2].toLowerCase() };
  const main = /^snapshot:\s*paas\s+gitee\/main\s+([0-9a-f]{7,40})\b/i.exec(subject)
    ?? /^snapshot:\s*paas\s+([0-9a-f]{7,40})\b/i.exec(subject)
    ?? /\(snapshot of gitee\/main ([0-9a-f]{7,40})\)/i.exec(subject);
  if (main) return { kind: "main", changeId: null, baseSha: main[1].toLowerCase() };
  return null;
}

/**
 * Split a red-main-snapshot round into the two faces that must stay separate:
 *
 *   - `ciRedIds` ordinary cards: the raw red stays visible on them (never as a
 *                per-change verdict);
 *   - `mergeCards` merge placeholders: they are NOT put into a CI wait. Their
 *                done is driven by the merge queue's landed event; a main red
 *                is fix-forwarded (`fix-ci-*`), not propagated as
 *                `skip_ci_pending` across every change.
 *
 * `mergeWait` is the explicit contract: it is always empty. A future caller
 * that re-introduces "main red freezes every merge card" has to violate this
 * named field, not silently re-use the old `recordCiRed(ready, …)` shape.
 */
export function mainRedSplit(tasks, { mergeQueue = null } = {}) {
  const policy = mergeQueuePolicyOf(mergeQueue ?? DEFAULT_POLICY.mergeQueue);
  const idOf = (task) => String(task?.task_id ?? task?.taskId ?? "").trim();
  const ids = (tasks ?? []).map(idOf).filter(Boolean);
  const isMerge = (id) => id.endsWith("--merge");
  // The queue's landed event is the ONLY thing allowed to close a merge card.
  // While a main red is being fixed forward, a merge card's `--merge` state is
  // orthogonal: it is not waiting for CI, it is waiting for the queue. Naming
  // that here keeps any future caller from fusing the two again.
  const mergeDrivenBy = "merge-queue.landed";
  return {
    incident: MAIN_CI_INCIDENT_EVENT,
    mainIncident: true,
    fixForward: true,
    reason: "main_snapshot_red_incident",
    policyMode: policy.mode,
    mergeDrivenBy,
    ciRedIds: ids.filter((id) => !isMerge(id)),
    mergeCards: ids.filter(isMerge),
    mergeWait: [],
  };
}

/**
 * The verdict for one per-change preview snapshot. A preview is scoped to the
 * change in its ref (`preview/<changeId>`): a red preview blocks only that
 * batch, and it can never speak about main or a peer change.
 */
export function previewVerdictOf(snapshot, checks = null) {
  const scope = snapshot?.scope ?? snapshotScopeOf(snapshot?.message ?? snapshot?.subject ?? "");
  if (!scope || scope.kind !== "preview") return null;
  const c = checks ?? snapshot?.checks ?? null;
  // Nothing registered yet is not a red: the reader reports a verdict, it does
  // not accuse a preview of failing while its CI has not started.
  if (!c || c.notReady === true) return null;
  const failed = Array.isArray(c?.failed) ? c.failed : [];
  const pending = Array.isArray(c?.pending) ? c.pending : [];
  const tier = c?.tier ?? (c && Array.isArray(c.runs) ? snapshotTierOf(c) : null);
  const status = c.green === true ? "green"
    : failed.length > 0 || tier?.gateTier === "red" ? "red"
    : pending.length > 0 || tier?.gateTier === "pending" ? "pending"
    : c.green === false ? "red"
    : "unknown";
  return {
    scope: "change",
    changeId: scope.changeId,
    baseSha: scope.baseSha ?? null,
    status,
    blocksBatches: status === "green" ? [] : [scope.changeId],
    blocksMain: false,
  };
}

/** Judge every preview snapshot in a commit list; main snapshots are ignored. */
export function previewVerdictsOf(commits, { probe = checkRunsOf } = {}) {
  return (commits ?? [])
    .map((commit) => {
      const scope = commit?.scope ?? snapshotScopeOf(commit?.message ?? commit?.subject ?? "");
      if (!scope || scope.kind !== "preview") return null;
      let checks = commit?.checks ?? null;
      // A probe that cannot answer is "unknown", NOT "nothing registered yet":
      // previewVerdictOf reads null checks as notReady and returns null, which
      // would make a transient gh failure look like green-ish silence. Return
      // an explicit unknown instead: the writer records reds only, so this
      // holds nothing, writes nothing, and is re-probed next round.
      let probeFailed = false;
      if (!checks && typeof probe === "function") {
        try { checks = probe(commit.sha); } catch { checks = null; probeFailed = true; }
      }
      if (probeFailed) {
        return {
          snapshot: commit.sha,
          scope: "change",
          changeId: scope.changeId,
          baseSha: scope.baseSha ?? null,
          status: "unknown",
          blocksBatches: [scope.changeId],
          blocksMain: false,
          probeFailed: true,
        };
      }
      const verdict = previewVerdictOf({ ...commit, scope }, checks);
      return verdict ? { snapshot: commit.sha, ...verdict } : null;
    })
    .filter(Boolean);
}

/**
 * The change a card belongs to. `change_id` is nullable in the ledger schema
 * (legacy rows predate the column), so a bare row falls back to the card id
 * convention `bl-<change>--<segment>` — the same reader tide-gate and
 * tide-run-backlog use. An id that does not carry the convention answers null:
 * never guess a change from an arbitrary task id.
 */
export function changeOfCard(task) {
  const explicit = task?.change_id ?? task?.changeId ?? null;
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  const id = String(task?.task_id ?? task?.taskId ?? "").trim();
  // Greedy up to the LAST `--`: plan segments can carry hyphens of their own
  // (`bl-x--review-verify`), so "a segment has no dash" would silently stop
  // matching real cards.
  const m = /^bl-(.+)--.+$/.exec(id);
  return m ? m[1] : null;
}

/**
 * Map non-green preview verdicts onto the cards of THAT change only. A peer
 * change (or main) is never in the result: the whole point of per-change
 * previews is that one red batch cannot freeze another.
 */
export function previewHoldsOf(tasks, verdicts) {
  const rank = { red: 3, pending: 2, unknown: 1, green: 0 };
  const worst = new Map();
  for (const verdict of verdicts ?? []) {
    if (!verdict?.changeId || verdict.status === "green") continue;
    const prev = worst.get(verdict.changeId);
    if (!prev || (rank[verdict.status] ?? 0) > (rank[prev.status] ?? 0)) worst.set(verdict.changeId, verdict);
  }
  const groups = [];
  for (const [changeId, verdict] of worst) {
    const taskIds = (tasks ?? [])
      .filter((task) => changeOfCard(task) === changeId)
      .map((task) => String(task?.task_id ?? task?.taskId ?? "").trim())
      // The merge placeholder is driven by the queue's landed event, never by
      // a CI-shaped event. A preview red holds the batch's work cards; the
      // queue's own blocked state names the merge face.
      .filter((id) => id && !id.endsWith("--merge"));
    if (taskIds.length) groups.push({ changeId, taskIds, verdict });
  }
  return groups;
}

/** Write the preview-red red face per batch (visibility on that change only). */
export function recordPreviewHolds(tasks, verdicts, {
  writeCiRed = null,
  record = null,
} = {}) {
  const groups = previewHoldsOf(tasks, verdicts);
  const byId = new Map((tasks ?? []).map((task) => [String(task?.task_id ?? task?.taskId ?? "").trim(), task]));
  for (const group of groups) {
    const detail = {
      scope: "preview",
      changeId: group.changeId,
      snapshot: group.verdict.snapshot ?? null,
      status: group.verdict.status,
      baseSha: group.verdict.baseSha ?? null,
      blocksBatches: group.verdict.blocksBatches ?? [group.changeId],
      blocksMain: false,
      mergeWait: [],
    };
    if (typeof writeCiRed === "function") writeCiRed(group.taskIds.map((id) => byId.get(id)).filter(Boolean), detail);
    if (typeof record === "function") {
      for (const id of group.taskIds) record(id, "task.preview_ci_red", { detail, now: Date.now() });
    }
  }
  return groups;
}

/**
 * Pick the judge baseline under `mergeQueue.pinGreenBaseline`.
 *
 * On: the newest snapshot in the recent window that is fully green (or, when
 * none is fully green, the graded gate-green snapshot tiering already uses).
 * Off: the newest snapshot, even when it is red/pending (the operator asked for
 * the moving head). `pinned: false` is the honest "no green baseline" answer:
 * callers may handle the red, but they must not pretend it is a green pin.
 *
 * One caveat the caller must honour: with pinning ON and no green anywhere,
 * `snap` is still the newest snapshot (chooseJudgeSnapshot's last-resort
 * shape) while `pinned` is false — so the pinned-green claim never rests on a
 * red. `reason === "no_green_snapshot"` names that state.
 */
export function judgeBaselineOf(snaps, { probe = checkRunsOf, pinGreenBaseline = DEFAULT_POLICY.mergeQueue.pinGreenBaseline } = {}) {
  const list = Array.isArray(snaps) ? snaps : [];
  if (!pinGreenBaseline) {
    const first = list[0] ? { ...list[0], checks: probe(list[0].sha) } : null;
    return {
      snap: first,
      greenIdx: first?.checks?.green ? 0 : -1,
      probed: first ? [first] : [],
      partial: false,
      pinned: false,
      pinGreenBaseline: false,
      reason: "newest_snapshot",
    };
  }
  const picked = chooseJudgeSnapshot(list, { probe });
  const fullyGreen = picked.greenIdx >= 0 && !picked.partial;
  return {
    ...picked,
    pinned: fullyGreen || Boolean(picked.partial),
    pinGreenBaseline: true,
    reason: !picked.snap ? "no_snapshot" : fullyGreen ? "newest_green_snapshot" : picked.partial ? "graded_gate_green_snapshot" : "no_green_snapshot",
  };
}

/**
 * judgeTreeOf — pick the right tree for batch re-judge (tide-reader-judge-right-tree)
 *
 * Three mutually exclusive scenarios (per spec):
 * 1. Lane worktree reachable & delivery commit in lane HEAD ancestry → "worktree" mode
 * 2. Lane gone but delivery commit in main HEAD ancestry → "merged" mode (mergedSha = card's delivery commit)
 * 3. Both unreachable → "unknown" (MUST NOT block)
 *
 * Pure read-only: no writes, no process.exit. `repoRoot` is injectable for tests.
 */
export function lanePathOf(task) {
  // NOT task.repo: runCwd is a dispatch record (server/tide-task-card.js), and
  // env-round child cards record `runCwd: child.repo` — the BASE checkout. A
  // base checkout judged as "lane" runs acceptance on the shared tree (real
  // shape on 54 live cards, 2026-12-14). Lane = recorded runCwd only.
  return task?.runCwd ?? task?.card?.runCwd ?? task?.card?.source?.tide?.runCwd ?? null;
}

function sameDir(a, b) {
  if (!a || !b) return false;
  try { return realpathSync(a) === realpathSync(b); } catch { return false; }
}

/** The lane worktree for a card, or null when the recorded cwd is the card's
 * own base checkout (task.repo) — that is never a lane. */
function laneFor(task) {
  const p = lanePathOf(task);
  if (!p || !existsSync(p)) return null;
  if (sameDir(p, task?.repo)) return null;
  return p;
}

export function judgeTreeOf(task, deliverySha, { repoRoot = REPO } = {}) {
  if (!deliverySha) {
    return { mode: "unknown", reason: "no_delivery_sha" };
  }

  // 1. Main tree FIRST when it carries the delivery (2026-12-15, measured:
  // 127 judgeable cards, 8 minutes, only 3 settled — the lane-first order sent
  // every collected card to its live lane branch, whose HEAD has NO CI run, so
  // every rejudge answered ci=unknown forever while the green snapshot covered
  // the same delivery in main). Main-first is strictly better whenever both
  // have it: acceptance anchors at the delivery sha (stable), CI is real.
  //
  // Judge against gitee/main BEFORE local HEAD (2026-12-15 21:15 实测死锁):
  // resolveDeliverySha 的基线锚来自 `git log gitee/main`，而 reader 所在的
  // 检出 HEAD 是 integrate/tide（落后 gitee/main 数十提交）——对着 HEAD 判
  // ancestor 永远 false，整条 change 的卡全部 judge_tree_unreachable，
  // ci 面永远 unknown。快照由 gitee/main 生成，gitee/main 才是覆盖交付的那棵树。
  for (const ref of ["gitee/main", "HEAD"]) {
    try {
      execFileSync("git", ["-C", repoRoot, "merge-base", "--is-ancestor", deliverySha, ref], { stdio: "ignore", timeout: 10_000 });
      return { mode: "merged", mergedSha: deliverySha, reason: ref === "HEAD" ? "delivery_in_main_head" : "delivery_in_main_ref" };
    } catch {
      // deliverySha not in this ref's history — try the next one
    }
  }

  // 2. Lane worktree fallback: delivery exists only on the lane branch (pool
  // 1.5 semantics — judge the tree the work lives in, never the plan commit).
  const wtPath = laneFor(task);
  if (wtPath) {
    try {
      const wtHead = execFileSync("git", ["-C", wtPath, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10_000 }).trim();
      try {
        execFileSync("git", ["-C", wtPath, "merge-base", "--is-ancestor", deliverySha, wtHead], { stdio: "ignore", timeout: 10_000 });
        return { mode: "worktree", worktreePath: wtPath, reason: "delivery_in_lane_head" };
      } catch {
        // deliverySha not in worktree history, fall through
      }
    } catch {
      // worktree not accessible, fall through
    }
  }

  // 3. Neither reachable
  return { mode: "unknown", reason: "judge_tree_unreachable" };
}

/**
 * verdictFromOutput — parse regate's `→ verdict <word>` line (Scenario 3: 真欠账照常红).
 *
 * The batch reader judges the verdict from regate's stdout; a red lane on the
 * right tree must surface as `block` with the failing assertion text intact —
 * never degrade to unknown because the verdict line was missed.
 */
export function verdictFromOutput(out, fallback = "?") {
  return /→ verdict (\w+)/.exec(out)?.[1] ?? fallback;
}

/**
 * resolveDeliverySha — the delivery commit for a ready card.
 *
 * The ledger has no producer for card.source.tide.deliverySha (checked 2026-12-14
 * across lib/ and scripts/), but lib/delivery-push.js records every pushed
 * deliverable as a `task.delivery_pushed` event ({branch, sha, remote} — 35 live
 * rows on 2026-12-15). Consume that record: without it, a lane-reclaimed card
 * that DID merge resolves to null and Scenario 2 (merged mode) can never fire
 * on real data. A live lane HEAD still wins — that is the tree to judge on.
 */
export function resolveDeliverySha(task, { readEvents = listTaskEvents } = {}) {
  const explicit = task?.card?.source?.tide?.deliverySha;
  if (explicit) return explicit;
  const id = task?.taskId ?? task?.task_id;
  // Ledger record first when it exists (a pushed-deliverable sha is the
  // collector's own anchor).
  if (id) {
    try {
      // 2026-12-16 09:00：git message 锚已在 gitee/main 时优先于 delivery_pushed。
      // 实测 bl-platform-data-migration-cheap5--review-verify：pushed sha
      // 9694803fe5 在 lane 分支（前滚失败），而 collect 提交 022e8b662 在 main
      // ——先读 pushed 让这张卡永久 waiting。交付的最终事实=它在 main，
      // 推送记录只是路径之一。
      const mainAnchor = (() => {
        try {
          // 两级 grep：精确 taskId → change 级（legacy 卡/合并卡的交付提交
          // 署名是 tide(bl-<change>) 或 tide(bl-<change>--<n>)，review/verify
          // 段卡自己没有提交）。2026-12-16 09:05 实测 edge-caddy 的 review 卡
          // 就是这种：交付提交 92249eb30 署的是 change 级名。
          const changeId = task?.changeId ?? task?.change_id ?? null;
          const greps = [`tide(${id})`, ...(changeId ? [`tide(bl-${changeId}`] : [])];
          for (const g of greps) {
            const out2 = execFileSync("git", ["-C", scriptRepo(), "log", "gitee/main", "--format=%H", "--grep", g, "-1"], { encoding: "utf8", timeout: 15_000 }).trim();
            if (!out2) continue;
            const first = out2.split("\n")[0];
            try { execFileSync("git", ["-C", scriptRepo(), "merge-base", "--is-ancestor", first, "gitee/main"], { stdio: "ignore", timeout: 10_000 }); return first; } catch { /* keep looking */ }
          }
          return null;
        } catch { return null; }
      })();
      if (mainAnchor) return mainAnchor;
      const pushed = readEvents(id).filter((e) => e.kind === "task.delivery_pushed" && e.detail?.sha);
      if (pushed.length) return pushed[pushed.length - 1].detail.sha;
    } catch {
      // ledger unreadable → fall through to git, never throw
    }
  }
  // Git-message anchor BEFORE the live lane HEAD (2026-12-15, measured: ACP
  // 2.1/3.1 + dashboard 1.1 delivered and collected on main, yet the reader
  // judged their LIVE lane branches — lane HEAD is usually AHEAD of the
  // delivery commit, CI never ran on it, so every rejudge answered ci=unknown
  // forever). Collectors commit as `tide(<taskId>)`; the commit it names is
  // the CI-covered anchor.
  if (id) {
    try {
      const out = execFileSync("git", ["-C", scriptRepo(), "log", "gitee/main", "--format=%H", "--grep", `tide(${id})`, "-1"], { encoding: "utf8", timeout: 15_000 }).trim();
      if (out) return out.split("\n")[0];
    } catch { /* no git reading → next fallback */ }
  }
  // 白名单文件锚（2026-12-16 18:00 六域卡死实测）：交付可能由「change 之外」
  // 的提交（人直接写的判据脚本/link/蓝图 bump，署名不带 tide(...)）落在 main，
  // lane 回合因无事可做空转退出 → 无 delivery_pushed、无 tide(...) 提交 →
  // 前四个锚全空、卡永久 no_delivery_sha。这类交付的事实是「main 上触及该
  // change 白名单文件的最新提交」。白名单为空（review/verify 卡）不适用——
  // 那类卡仍走 change 级锚。
  const files = (task?.card?.source?.tide?.fileWhitelist ?? task?.card?.source?.tide?.files ?? [])
    .filter((f) => typeof f === "string" && f.trim() && !f.endsWith("/"));
  if (files.length) {
    try {
      const out = execFileSync("git", ["-C", scriptRepo(), "log", "gitee/main", "--format=%H", "-1", "--", ...files], { encoding: "utf8", timeout: 20_000 }).trim();
      if (out) return out.split("\n")[0];
    } catch { /* fall through to null */ }
  }

  // Live lane HEAD: last resort for a working lane with no delivery record at
  // all (pre-collect). CI on a lane HEAD is rarely available — callers treat
  // that as unknown, honestly.
  const wtPath = laneFor(task);
  if (wtPath) {
    try {
      const head = execFileSync("git", ["-C", wtPath, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10_000 }).trim();
      if (head) return head;
    } catch {
      // lane unreadable → fall through
    }
  }
  // Change-level fallback for file-less verify/review cards (tasks.yaml files:
  // []): their evidence is the change's implement deliveries, not a commit of
  // their own. Anchor at any commit naming the change (collect commits carry
  // `tide(bl-<changeId>--<n>)`).
  const changeId = task?.changeId ?? task?.change_id ?? null;
  if (changeId) {
    try {
      const out = execFileSync("git", ["-C", scriptRepo(), "log", "gitee/main", "--format=%H", "--grep", `tide(bl-${changeId}`, "-1"], { encoding: "utf8", timeout: 15_000 }).trim();
      if (out) return out.split("\n")[0];
    } catch { /* still unknown — the caller records ci_reader_unknown honestly */ }
  }
  return null; // unknown, never block
}

/** The public-snapshot repo this reader runs from (scripts/ lives at the root). */
function scriptRepo() {
  return new URL("..", import.meta.url).pathname;
}

/**
 * noteUnknown — spec: unknown MUST leave a `task.ci_reader_unknown` ledger event
 * (audit trail) and MUST NOT block. Best effort: an unreadable ledger must never
 * kill the reader.
 */
export function noteUnknown(taskId, tree, snapshot, { record = recordTaskEvent } = {}) {
  try {
    record(taskId, "task.ci_reader_unknown", { detail: { reason: tree.reason, snapshot }, now: Date.now() });
  } catch { /* best effort */ }
}

function defaultRegate(args, env = process.env) {
  return execFileSync(process.execPath, args, { encoding: "utf8", timeout: 180_000, env });
}

/**
 * The per-card CI verdict file (`TIDE_CI_VERDICT_FILE`) — the only channel that
 * carries a TIERED verdict into tide-regate. Its own ci probes are snapshot-wide
 * (a pinned `--ci-snapshot` asks "is that whole commit green"), so passing the
 * pinned sha alone would re-freeze a lib card on an unrelated app-build red —
 * the bug tiering exists to fix, one layer down. regate adopts this file as the
 * ci source exactly when the reader supplies it, and the pin still proves the
 * snapshot covers the judged commit.
 */
export function writeCiVerdictFile(dir, taskId, verdict, { at = Date.now() } = {}) {
  const file = path.join(dir, `ci-verdict-${String(taskId).replace(/[^\w.-]/g, "_")}.json`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({
    status: "pass",
    reason: `tiered: gate tier green; relevant product suites green (verdict=${verdict?.verdict ?? "green"})`,
    at: new Date(at).toISOString(),
  }));
  return file;
}

/**
 * handleReadyCard — one re-judge step: pick the tree, then run regate on it.
 * Worktree mode: no --merged/--ci-snapshot (regate judges the lane's own HEAD;
 * --ci-snapshot without --merged is a hard error in tide-regate). Merged mode:
 * anchor acceptance at the card's delivery commit + the snapshot. A red run's
 * verdict line is surfaced verbatim (Scenario 3). I/O injectable for tests.
 *
 * `deliverySha` lets main() resolve the anchor ONCE and reuse it for both the
 * relevance read and the tree choice. `ciVerdictFile` is the tiered pass the
 * caller already computed; omit it whenever the snapshot is fully green.
 */
export function handleReadyCard(task, snapshot, {
  db = DB,
  repoRoot = REPO,
  runRegate = defaultRegate,
  note = noteUnknown,
  deliverySha = undefined,
  ciVerdictFile = null,
} = {}) {
  const id = task?.taskId ?? task?.task_id;
  const anchor = deliverySha === undefined ? resolveDeliverySha(task) : deliverySha;
  const tree = judgeTreeOf(task, anchor, { repoRoot });
  if (tree.mode === "unknown") {
    note(id, tree, snapshot);
    return { tree, verdict: null, failed: false };
  }
  const regate = path.join(REPO, "scripts", "tide-regate.mjs");
  const args = tree.mode === "worktree"
    ? [regate, id, "--role", "verifier", "--db", db]
    : [regate, id, "--merged", tree.mergedSha, "--ci-snapshot", snapshot, "--role", "verifier", "--db", db];
  const env = ciVerdictFile ? { ...process.env, TIDE_CI_VERDICT_FILE: ciVerdictFile } : process.env;
  try {
    return { tree, verdict: verdictFromOutput(runRegate(args, env)), failed: false };
  } catch (err) {
    return { tree, verdict: verdictFromOutput(`${err?.stdout ?? ""}${err?.stderr ?? ""}`, `exit ${err?.status}`), failed: true };
  }
}

const has = (n) => process.argv.includes(`--${n}`);
const dryRun = has("dry-run");
const asJson = has("json");

function gh(args, timeout = 60_000) {
  return execFileSync("gh", args, { encoding: "utf8", timeout, maxBuffer: 32 << 20 }).trim();
}

/**
 * Snapshot commits on the public mirror, newest first, split by scope.
 *
 * `main` snapshots are the only judge baselines every card shares. A
 * `preview/<changeId>` snapshot judges exactly that change's rebase candidate;
 * letting one into `main` would let a peer's preview cover unrelated cards —
 * the same cross-surface leak tiering exists to stop, one layer up.
 */
export function recentSnapshots(max = 6, { commits = null } = {}) {
  // 50 (not 20): preview snapshots stack on the same history, and a busy
  // preview day must not push every main baseline out of the judge window.
  const out = commits ?? gh(["api", `repos/${REPO_SLUG}/commits?per_page=50`, "--jq", '.[] | "\\(.sha)\\t\\(.commit.message | split("\\n")[0])"']);
  const main = [];
  const previews = [];
  const seenChanges = new Set();
  const previewCap = Math.min(max, 3);
  for (const line of String(out ?? "").split("\n")) {
    const [sha, msg] = line.split("\t");
    if (!sha) continue;
    const scope = snapshotScopeOf(msg ?? "");
    if (!scope) continue;
    const entry = { sha, giteeBase: scope.baseSha, message: msg, scope };
    if (scope.kind === "preview") {
      // Newest preview per change only: an old red preview must not outlive the
      // newer run of the same batch (it would hold a change that already passed).
      if (!seenChanges.has(scope.changeId) && previews.length < previewCap) {
        seenChanges.add(scope.changeId);
        previews.push(entry);
      }
    }
    else if (main.length < max) main.push(entry);
  }
  return { main, previews };
}

/**
 * Pick the judge snapshot: the newest FULLY GREEN snapshot among the recent
 * ones, else the newest snapshot (so red handling / rerun guard still runs on
 * it). 2026-12-15 实测（用户「还是太慢了」）：只认最新快照时，一个 40 分钟
 * 的 iOS 模拟器 lane（product-tier、与大多数交付文件面不相交）会把全部
 * 判词冻结一整轮；而上一轮的绿快照在 gitee 基线里就覆盖了这些交付——
 * 「它的 CI 绿」对基线以下的每个 collection sha 都成立（regate 的
 * --ci-snapshot 语义原文）。取最近绿快照是同一判据的更早锚点，不是放松。
 */
export function chooseJudgeSnapshot(snaps, { probe = checkRunsOf } = {}) {
  if (!snaps.length) return { snap: null, greenIdx: -1, probed: [] };
  const probed = [];
  for (let i = 0; i < snaps.length; i++) {
    const checks = probe(snaps[i].sha);
    probed.push({ ...snaps[i], checks });
    if (checks.green) return { snap: probed[i], greenIdx: i, probed };
  }
  // No fully-green snapshot among the recent ones. Tiering's fallback: a
  // snapshot whose GATE suite is green and whose runs have all finished is a
  // usable judge — its product red only blocks the cards whose delivery
  // touches that surface (51439b6f8: app-build red, gate green). Before this,
  // one red product suite pinned the judge to a stale snapshot for its whole
  // 40-minute run, or left nothing to judge with at all.
  for (let i = 0; i < probed.length; i++) {
    const checks = probed[i].checks;
    const tier = checks.tier ?? snapshotTierOf(checks);
    if (checks.notReady || checks.pending.length > 0) continue;
    if (tier.gateTier !== "green") continue;
    return { snap: probed[i], greenIdx: i, probed, partial: true };
  }
  return { snap: probed[0], greenIdx: -1, probed };
}

function checkRunsOf(sha) {
  // ONE call for every workflow on this commit.
  // Also fetch details_url to extract workflow runId for rerun.
  const out = gh(["api", `repos/${REPO_SLUG}/commits/${sha}/check-runs`, "--jq", '{total: .total_count, runs: [.check_runs[] | {name, status, conclusion, details_url}]}']);
  const d = JSON.parse(out);
  const runs = (d.runs ?? []).map((r) => {
    // Extract workflow runId from details_url: https://github.com/owner/repo/actions/runs/<id>/...
    let runId = null;
    if (r.details_url) {
      const m = /\/actions\/runs\/(\d+)/.exec(r.details_url);
      if (m) runId = m[1];
    }
    return { name: r.name, status: r.status, conclusion: r.conclusion, runId };
  });
  // JUDGE DOMAIN (2026-12-14, second incident of the too-wide-domain family):
  // a commit carries check-runs from EVERY workflow that touched it — including
  // NIGHTLY ones (app-build's iOS simulator lane runs on a cron, restarted
  // daily). A nightly red is not a verdict about the snapshot's code; counting
  // it froze 52 ci-wait cards all evening while the real push-triggered suite
  // (CI/lint/e2e/image) was green. Only runs whose workflow was triggered by
  // the snapshot PUSH itself judge the snapshot. Runs whose event we cannot
  // resolve default to included (fail-closed: never silently narrow the judge).
  const eventByRun = new Map();
  const eventOf = (runId) => {
    if (eventByRun.has(runId)) return eventByRun.get(runId);
    let meta = null;
    try { meta = JSON.parse(gh(["api", `repos/${REPO_SLUG}/actions/runs/${runId}`, "--jq", '{event: .event, name: .name, path: .path}'])); }
    catch { meta = null; }
    eventByRun.set(runId, meta);
    return meta;
  };
  const triggered = runs.map((r) => {
    const meta = r.runId ? eventOf(r.runId) : null;
    // workflowName + path are what let snapshotTierOf attribute a job-level
    // check-run to a workflow. Absent metadata is not a guess: workflowKeyOf
    // answers UNRESOLVED and the gate tier takes it (fail-closed).
    return { ...r, event: meta?.event ?? null, workflowName: meta?.name ?? null, path: meta?.path ?? null };
  });
  const judged = filterSnapshotRuns(triggered);
  // No check-runs registered yet for this commit (snapshot too new).
  // Wait for the next reader round instead of judging "not green" and
  // writing empty task.ci_red events for all ready cards.
  if (judged.length === 0) {
    return { total: 0, runs: [], excluded: triggered, pending: [], failed: [], green: false, notReady: true };
  }
  const pending = judged.filter((r) => r.status !== "completed");
  // cancelled = superseded snapshot (routine lifecycle, 2026-12-11 snapshots
  // 12/13). Counting it as red would write task.ci_red for a snapshot that was
  // simply replaced faster than CI could run it.
  const failed = judged.filter((r) => r.status === "completed" && r.conclusion && !["success", "skipped", "neutral", "cancelled"].includes(r.conclusion));
  const excluded = triggered.filter((r) => !judged.includes(r));
  const tier = snapshotTierOf({ runs: judged });
  return { total: judged.length, runs: judged, excluded, pending, failed, tier, green: pending.length === 0 && failed.length === 0 };
}

function readState() {
  try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return { processed: [] }; }
}
function writeState(s) {
  mkdirSync(path.dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(s, null, 2));
}

// Exported so the heal tests exercise THIS query, never a re-typed copy —
// the re-typed-copy trap is exactly how the queued black hole stayed invisible
// (the old test asserted the blocked-only SQL verbatim and could not see the
// queued face at all).
export function judgeableTaskIds(db) {
    // ready cards are the main face. BLOCKED cards whose ONLY unsatisfied check
    // is `ci` join them (2026-12-14, measured 13 cards): ci is an EXTERNAL fact
    // that heals on its own once a green snapshot covers the commit — a block
    // from a red/flaky/superseded run is not a code verdict and must not need
    // an operator's requeue to lift (the self-heal gap finddata-39 flagged).
    // Cards missing anything besides ci stay out: those need rework, not a
    // re-judge.
    // PG 侧 detail 是 JSONB（->> 取值）；SQLite 侧是 JSON 文本（json_extract）。
    const missingOf = isPgBackend()
      ? "(e.detail ->> 'missing')"
      : "json_extract(e.detail, '$.missing')";
    const ciOnlyBlocked = db.prepare(`
      SELECT t.task_id, t.change_id FROM task_ledger t
      JOIN task_events e ON e.id = (
        SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind = 'task.gate'
      )
      WHERE t.status = 'blocked' AND ${missingOf} = '["ci"]'
    `).all();
    // QUEUED rows whose latest trail is task.skip_ci_pending join the scan
    // (2026-12-14, finddata-39 22:05 实证 6 张): a lane skip leaves the row in
    // its OLD wave; the runner offers queued cards wave-scoped only, and a
    // closed wave is never run again — so a queued row with a ci-only wait is
    // a permanent black hole no reader ever visits. Their wait is the same
    // external fact a green snapshot supplies; re-judging settles them done.
    // A queued row whose LATEST GATE says ci-only-unknown is a ci-wait no matter
    // what other events followed: measured 2026-12-14 22:53 (escalation 1.1) —
    // skip_ci_pending at 22:52 was followed by merge_admission writes, so
    // "latest event = skip_ci_pending" missed it and the black hole reopened in
    // a new shape. The gate is the judge; the trail order is noise.
    const ciWaitQueued = db.prepare(`
      SELECT t.task_id, t.change_id FROM task_ledger t
      JOIN task_events e ON e.id = (
        SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind IN ('task.gate', 'task.gate_unknown')
      )
      WHERE t.status = 'queued' AND ${missingOf} = '["ci"]'
    `).all();
    // STALE-VERDICT blocked rows join with a cap (2026-12-15, measured: 2 of 3
    // sampled blocked cards with "acceptance" in missing re-judged to PASS on
    // the spot — their block verdicts were frozen old judgements, and the
    // exact-match ci face never revisits them; downstream needs chains stay
    // queued behind these zombies). Age past 30min + newest-first, capped at
    // 10 per pass: a bounded self-heal, not a re-judge storm.
    const staleBlocked = db.prepare(`
      SELECT t.task_id, t.change_id FROM task_ledger t
      JOIN task_events e ON e.id = (
        SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind = 'task.gate'
      )
      WHERE t.status = 'blocked'
        AND ${missingOf} != '["ci"]'
        AND e.at < ?
      ORDER BY e.at ASC LIMIT 10
    `).all(Date.now() - 30 * 60 * 1000);
    return [...db.prepare("SELECT task_id, change_id FROM task_ledger WHERE status = 'ready'").all(), ...ciOnlyBlocked, ...ciWaitQueued, ...staleBlocked];
}

/**
 * Known change ids from openspec/changes (+ archive `<date>-<id>` suffix form).
 * Ghost/fixture ready cards (e.g. change_id=demo / op-claim rows whose change
 * dir does not exist) must never eat the reader's batch budget: measured
 * 2026-12-20, 111 of 177 ready cards were `demo` fixtures.
 */
export function knownChangeIds(changesDir = path.join(REPO, "openspec", "changes")) {
  const known = new Set();
  try {
    for (const d of readdirSync(changesDir, { withFileTypes: true })) {
      if (d.isDirectory() && d.name !== "archive") known.add(d.name);
    }
  } catch { return known; }
  try {
    for (const d of readdirSync(path.join(changesDir, "archive"), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      known.add(d.name.replace(/^\d{4}-\d{2}-\d{2}-/, ""));
      known.add(d.name);
    }
  } catch { /* no archive yet */ }
  return known;
}

export function filterKnownChanges(tasks, known = knownChangeIds()) {
  return (tasks ?? []).filter((t) => known.has(t.change_id));
}

/**
 * Pick the next unjudged batch for this snapshot. Previously `ready.slice(0,
 * batchCap)` re-judged the SAME first 40 every 180s tick whenever ready.length
 * > batchCap (measured 2026-12-20: two ticks both 40/177, 1 pass 39 other), so
 * the rest never got judged and the snapshot could never reach `:done`.
 */
export function selectReaderBatch(ready, progress, batchCap = 40) {
  const judged = new Set(progress?.judged ?? []);
  const unjudged = (ready ?? []).filter((t) => !judged.has(t.task_id));
  const cap = Math.max(1, Number(batchCap) || 40);
  return { round: unjudged.slice(0, cap), remaining: unjudged.length };
}

function readyTasks() {
  // PG 优先（2026-12-19 直连面迁移）：PgSyncDatabase 与 better-sqlite3 同接口。
  if (isPgBackend()) return judgeableTaskIds(pgSyncDb());
  if (!existsSync(DB)) return [];
  const Database = require("better-sqlite3");
  const db = new Database(DB, { readonly: true });
  try {
    return judgeableTaskIds(db);
  } finally { db.close(); }
}

/** Writes the ci_red event on every waiting card. `detail` is the ciRedDetailOf
 * shape: raw failing check-run names + per-tier status + relevance_unknown —
 * tiering narrows the VERDICT, never the visibility of a red snapshot. */
function recordCiRed(tasks, detail) {
  if (tasks.length === 0) return;
  const pg = isPgBackend();
  if (!pg && !existsSync(DB)) return;
  const Database = pg ? null : require("better-sqlite3");
  const db = pg ? pgSyncDb() : new Database(DB);
  try {
    const now = Date.now();
    const ins = db.prepare("INSERT INTO task_events(task_id, kind, detail, at) VALUES(?, 'task.ci_red', ?, ?)");
    for (const t of tasks) {
      ins.run(t.task_id, JSON.stringify(detail), now);
    }
  } finally { if (!pg) db.close(); }
}

/**
 * Write the MAIN incident once and keep it off the merge placeholders.
 *
 * A red main snapshot is a `task.main_ci_incident` event (the object a fix-ci
 * change repairs), plus the raw `task.ci_red` visibility tiering already
 * promises for ordinary cards. Merge cards are deliberately absent: under the
 * merge queue their `ci` is the landed event, and a main red must never reach
 * them as a wait. Returns the ids written so a caller can assert the split.
 */
export function recordMainIncident(tasks, detail, {
  record = null,
  writeCiRed = recordCiRed,
  mergeQueue = null,
  mergeQueuePolicy = null,
} = {}) {
  const split = mainRedSplit(tasks, { mergeQueue: mergeQueuePolicy ?? mergeQueue });
  const byId = new Map((tasks ?? []).map((task) => [String(task?.task_id ?? task?.taskId ?? "").trim(), task]));
  const ciRedRows = split.ciRedIds.map((id) => byId.get(id)).filter(Boolean);
  const incident = {
    ...detail,
    scope: "main",
    mergeWait: split.mergeWait,
    mergeCards: split.mergeCards,
    fixForward: split.fixForward,
  };
  // Ordinary cards keep the raw red the older snapshot-red contract promises
  // (`task.ci_red` visibility). Merge cards are excluded even here: their done
  // is the queue's landed event, so no CI-shaped event may land on them.
  if (typeof writeCiRed === "function" && ciRedRows.length) writeCiRed(ciRedRows, incident);
  if (typeof record === "function") {
    // The incident event names the merge cards it did NOT touch, so an audit
    // reader sees the split without any CI-shaped event on the merge cards.
    for (const id of split.ciRedIds) record(id, MAIN_CI_INCIDENT_EVENT, { detail: incident, now: Date.now() });
  }
  return { ...split, detail: incident };
}

/**
 * Report a red main snapshot that is NOT the judge baseline (an older green
 * baseline is judging the cards). This is the decoupled face:
 *
 *   - the red is visible as a main incident;
 *   - fix-ci changes are filed (fix-forward);
 *   - no card — merge or ordinary — receives a CI WAIT from it.
 *
 * Returns the rerun decision when the flake guard took the red (the caller
 * must not claim an incident in that round).
 */
export function reportDetachedMainRed(snap, checks, {
  state = { processed: [] },
  tasks = [],
  dryRun = false,
  asJson = false,
  policy = DEFAULT_POLICY.mergeQueue,
  rerun = null,
  performRerun = null,
  fileFixes = fileJudgeFixes,
  record = recordTaskEvent,
  writeCiRed = recordCiRed,
  writeState = null,
  say = console,
} = {}) {
  const keyBase = `red:${snap.sha}`;
  if (state.processed.includes(keyBase)) {
    const filed = ensureJudgeFixesFiled(checks, snap, state, { fileFixes, dryRun, writeState });
    return { incident: true, already: true, rerun: null, filed };
  }
  const rerunDecision = rerun ?? decideRerun({ runs: checks.runs, seen: state.processed });
  if (rerunDecision.rerun.length > 0) {
    // A rerun request is a real side effect. Without a runner we must not
    // record the markers: the next round would believe the rerun happened and
    // judge the red as final.
    if (typeof performRerun !== "function") return { incident: false, already: false, rerun: rerunDecision, deferred: true };
    if (!dryRun) {
      for (const runId of rerunDecision.rerun) {
        performRerun(runId, rerunDecision);
        state.processed.push(`rerun:${runId}`);
      }
      state.processed = state.processed.slice(-100);
      state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: "rerun-triggered", rerun: rerunDecision.rerun };
      if (typeof writeState === "function") writeState(state);
    }
    return { incident: false, already: false, rerun: rerunDecision };
  }
  const tier = checks.tier ?? snapshotTierOf(checks);
  if (checks.green) return { incident: false, already: false, rerun: null };
  const filed = ensureJudgeFixesFiled(checks, snap, state, { fileFixes, dryRun, writeState });
  if (!asJson) {
    const kind = tier.gateTier === "red" ? "gate" : "product";
    say.error?.(`✗ main snapshot ${snap.sha.slice(0, 9)} is ${kind} red — MAIN incident; fix-forward ${filed.length ? `filed ${filed.map((f) => f.changeId).join(", ")}` : "already filed"}; cards are judged on the pinned green baseline`);
  }
  if (!dryRun) {
    const split = mainRedSplit(tasks, { mergeQueue: policy });
    const detail = ciRedDetailOf(snap, checks, tier, [], { scope: "main", mergeWait: split.mergeWait });
    recordMainIncident(tasks, detail, {
      record,
      writeCiRed,
      mergeQueuePolicy: policy,
    });
    state.processed.push(keyBase);
    state.processed = state.processed.slice(-100);
    state.lastProcessed = {
      sha: snap.sha,
      at: Date.now(),
      conclusion: "red-reported",
      scope: "main",
      fixForward: true,
      mergeCardsHeld: split.mergeCards.length,
      mergeWait: split.mergeWait,
    };
    if (typeof writeState === "function") writeState(state);
  }
  return { incident: true, already: false, rerun: null, filed };
}

/**
 * Record preview-red verdicts once per preview snapshot; green previews are
 * silent. A red preview lands on the change's cards only — never on main and
 * never on a peer batch.
 */
export function recordPreviewVerdicts(tasks, verdicts, {
  state = { processed: [] },
  dryRun = false,
  writeState = null,
  writeCiRed = null,
  record = recordTaskEvent,
} = {}) {
  const written = [];
  for (const verdict of verdicts ?? []) {
    if (!verdict?.snapshot || verdict.status !== "red") continue;
    const key = `preview:${verdict.snapshot}`;
    if (state.processed.includes(key)) continue;
    if (!dryRun) {
      const groups = recordPreviewHolds(tasks, [verdict], { writeCiRed, record });
      written.push(...groups);
      state.processed.push(key);
    } else {
      // dry-run mirrors the write path exactly: the loop above already keeps
      // only RED previews, so pending/unknown never print as held.
      written.push(...previewHoldsOf(tasks, [verdict]));
    }
  }
  if (!dryRun && written.length) {
    state.processed = state.processed.slice(-100);
    if (typeof writeState === "function") writeState(state);
  }
  return written;
}

// The judge must not be an orphan work item (user 2026-12-13: 「CI/CD 可见，所以
// 一直卡住也没人管… 有些情况最好是 ai 自动处理的」). When the newest snapshot is
// red AND its first rerun budget is spent, file one `fix-ci-<workflow>-<date>`
// change per failing workflow. The pump's first-dispatch ignites them like any
// other change; the fix ships through the same implement→review→verify pipeline
// whose `ci` predicate this repair restores.
function refreshReaderRepoForFiling() {
  // 2027-01-02: the reader's landing worktree is detached at an old commit
  // (paas-tide-ci-reader-wt) and the pump reads its OWN worktree refreshed from
  // gitee/main. A commit made here was invisible to every lane. Sync the
  // landing tree to gitee/main first, then push the skeleton to main so the
  // pump (12-min sync) can ignite it.
  try {
    execFileSync("git", ["-C", REPO, "fetch", "gitee", "+refs/heads/main:refs/remotes/gitee/main", "-q"], { timeout: 60_000 });
    execFileSync("git", ["-C", REPO, "checkout", "--detach", "gitee/main", "-q"], { timeout: 30_000 });
  } catch (e) {
    console.error(`tide-ci-reader: could not refresh land checkout to gitee/main (${e?.message ?? e})`);
  }
}

function pushFiledFixToMain(changeId) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      execFileSync("git", ["-C", REPO, "push", "gitee", "HEAD:main", "-q"], { stdio: "ignore", timeout: 90_000 });
      return true;
    } catch (e) {
      lastErr = e;
      try {
        execFileSync("git", ["-C", REPO, "fetch", "gitee", "+refs/heads/main:refs/remotes/gitee/main", "-q"], { stdio: "ignore", timeout: 60_000 });
        execFileSync("git", ["-C", REPO, "rebase", "gitee/main", "-q"], { stdio: "ignore", timeout: 60_000 });
      } catch (re) {
        lastErr = re;
        try { execFileSync("git", ["-C", REPO, "rebase", "--abort"], { stdio: "ignore", timeout: 15_000 }); } catch { /* best effort */ }
        break;
      }
    }
  }
  console.error(`tide-ci-reader: filed ${changeId} locally but could not push it to gitee/main: ${lastErr?.message ?? lastErr}`);
  return false;
}

function fileJudgeFixes(checks, snap) {
  if (!dryRun) refreshReaderRepoForFiling();
  const changesDir = path.join(REPO, "openspec", "changes");
  let existingChangeIds = [];
  let archivedChangeIds = [];
  try {
    existingChangeIds = require("node:fs").readdirSync(changesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "archive").map((d) => d.name);
  } catch { return { filed: [], failed: true }; }
  try {
    archivedChangeIds = require("node:fs").readdirSync(path.join(changesDir, "archive"), { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { /* no archive yet */ }

  // One entry per failing WORKFLOW. Check-run names can be JOB-level ("unit
  // (shard 3/8)"), so collapse by runId and resolve the real workflow name+path
  // from the run object — slugging a job name would file fix-ci-unit-shard-3-8.
  const byRun = new Map();
  for (const f of checks.failed) {
    const key = f.runId ?? f.name;
    const prev = byRun.get(key);
    if (prev) { if (f.name) prev.jobs.push(f.name); }
    else byRun.set(key, { workflow: f.name ?? "unknown", path: null, runId: f.runId ?? null, jobs: f.name ? [f.name] : [] });
  }
  for (const entry of byRun.values()) {
    if (!entry.runId) continue;
    try {
      const meta = JSON.parse(gh(["api", `repos/${REPO_SLUG}/actions/runs/${entry.runId}`, "--jq", '{name: .name, path: .path}']));
      if (meta?.name) entry.workflow = meta.name;
      // Keep the FULL repo-relative path: the plan template uses it as the
      // implement card's file whitelist, and a stripped "ci.yml" can never
      // match ".github/workflows/ci.yml" in a delivery diff — every fix-ci
      // implementer round was judged outside_whitelist and starved (measured
      // 2026-12-14: fix-ci-ci-20261214 filed with files:["ci.yml"]).
      if (meta?.path) entry.path = meta.path;
      entry.jobs = []; // job-level names no longer meaningful once the workflow is known
    } catch { /* fall back to the check-run name */ }
  }
  // Each open twin's recorded runId (its proposal's "- run: <id>" line) lets
  // the planner tell "same red, twin owns it" from "new red, twin is stale".
  const openTwinRunIds = new Map();
  for (const cid of existingChangeIds) {
    if (!/^fix-ci-/.test(cid)) continue;
    try {
      const proposal = require("node:fs").readFileSync(path.join(changesDir, cid, "proposal.md"), "utf8");
      const m = /^- run: (\d+)/m.exec(proposal);
      if (m) openTwinRunIds.set(cid, m[1]);
    } catch { /* no proposal: twin keeps blocking (fail-closed) */ }
  }
  // 12-16：立案证据从「哪个 workflow 红了」下钻到「哪些测试文件红了」。修复卡
  // 此前只有粗面白名单，实施者第一回合全靠探索（实测一晚 4 个红文件、3 张
  // fix-ci 卡 verify blocked 无一命中）。日志在 completed 的 job 上，best-effort：
  // 拉不到就退回原行为，绝不让提取失败挡住立案。
  for (const entry of byRun.values()) {
    if (!entry.runId) continue;
    const files = new Set();
    let jobsMeta = [];
    try {
      jobsMeta = JSON.parse(gh(["api", `repos/${REPO_SLUG}/actions/runs/${entry.runId}/jobs?per_page=40`, "--jq",
        '[.jobs[] | select(.conclusion=="failure") | {id: .databaseId, name: .name}]']));
    } catch { /* jobs list unavailable — fall back to coarse */ }
    for (const job of Array.isArray(jobsMeta) ? jobsMeta : []) {
      try {
        const log = execFileSync("gh", ["api", `repos/${REPO_SLUG}/actions/jobs/${job.id}/logs`], {
          encoding: "utf8", timeout: 120_000, maxBuffer: 64 << 20,
        });
        for (const f of failingFilesFromLog(log)) files.add(f);
      } catch { /* one job's log unavailable — keep what we have */ }
    }
    if (files.size) entry.failingFiles = [...files].sort();
  }
  const planned = planJudgeFixes([...byRun.values()], { existingChangeIds, archivedChangeIds, openTwinRunIds });
  const filed = [];
  let failed = false;
  for (const fix of planned) {
    if (dryRun) { filed.push({ ...fix, dryRun: true }); continue; }
    const dir = path.join(changesDir, fix.changeId);
    try {
      require("node:fs").mkdirSync(dir, { recursive: true });
      const files = renderJudgeFixFiles(fix, { snapshotSha: snap.sha });
      for (const [name, body] of Object.entries(files)) {
        require("node:fs").writeFileSync(path.join(dir, name), body);
      }
      // The skeleton must be COMMITTED: lanes read the repo, and an uncommitted
      // change dir made the openspec gate answer "change directory incomplete:
      // lacks proposal.md/specs/tasks" for the whole card (measured 2026-12-14:
      // fix-ci-ci-20261214 --1.1 blocked on openspec after a clean implement).
      try {
        execFileSync("git", ["-C", REPO, "add", "--", `openspec/changes/${fix.changeId}/`], { stdio: "ignore", timeout: 30_000 });
        execFileSync("git", ["-C", REPO, "-c", "user.name=tide-ci-reader", "-c", "user.email=tide-ci-reader@local", "-c", "commit.gpgsign=false",
          "commit", "-q", "--no-verify", "-m", `change: ${fix.changeId} — CI 判官红自动立案（reader）`, "--", `openspec/changes/${fix.changeId}/`], { stdio: "ignore", timeout: 60_000 });
      } catch (e) {
        failed = true;
        console.error(`tide-ci-reader: filed ${fix.changeId} but commit failed (lanes won't see it): ${e?.message ?? e}`);
        continue;
      }
      if (!dryRun && !pushFiledFixToMain(fix.changeId)) { failed = true; continue; }
      filed.push(fix);
    } catch (e) {
      failed = true;
      console.error(`tide-ci-reader: could not file ${fix.changeId}: ${e?.message ?? e}`);
    }
  }
  return { filed, failed };
}

// Self-healing filing (2027-01-02): `red:<sha>` only gates the incident write,
// never the repair lane. If a round recorded the red but filing failed (stale
// twin, transient gh/network, crashed process), every later red round retries
// filing ONCE until the marker is set. The planner is idempotent: a twin that
// owns the same run makes it return [] instead of minting duplicates.
export function ensureJudgeFixesFiled(checks, snap, state, { fileFixes = fileJudgeFixes, dryRun: dry = false, writeState = null } = {}) {
  const marker = `fix-filed:${snap.sha}`;
  if (state.processed.includes(marker)) return [];
  const res = typeof fileFixes === "function" ? fileFixes(checks, snap) : [];
  const filed = Array.isArray(res) ? res : (res?.filed ?? []);
  const failed = !Array.isArray(res) && Boolean(res?.failed);
  if (!dry && !failed) {
    state.processed.push(marker);
    state.processed = state.processed.slice(-100);
    if (typeof writeState === "function") writeState(state);
  }
  return filed;
}

function main() {
  const recent = recentSnapshots();
  if (!recent.main.length && !recent.previews.length) {
    console.error("tide-ci-reader: no snapshot commit found on the public mirror — cannot judge");
    return 2;
  }
  // This reader is its own ledger host: incident/preview events go through
  // recordTaskEvent, which throws until the backend is configured. The old
  // recordCiRed opened sqlite directly, so a red main written via the new
  // incident path would have died before recording anything.
  configureWaveLedgerDb(DB);
  // `pinGreenBaseline` is a policy knob, not a reader preference: it decides
  // which snapshot is allowed to be the pinned judge baseline. Off = newest
  // (old behaviour), on = newest fully-green (or graded gate-green) baseline.
  const mergeQueuePolicy = loadMergeQueuePolicy({ repoDir: REPO }).policy;
  // ONE probe per snapshot per round: the newest main is asked about twice
  // (detached-red check, then baseline pick). Two answers for the same sha in
  // one round is the drift this reader exists to remove, and each call costs
  // several gh round-trips.
  const probed = new Map();
  const probeMain = (sha) => {
    if (!probed.has(sha)) probed.set(sha, checkRunsOf(sha));
    return probed.get(sha);
  };
  // Pick the judge baseline FIRST, then decide whether the NEWEST snapshot is
  // a detached incident. The order matters: when the newest snapshot IS the
  // picked baseline (no green exists, or it is the graded gate-green fallback),
  // the normal judged path below already reports it WITH per-card relevance.
  // Pre-reporting the same sha here would write task.ci_red/main_ci_incident
  // twice in one round — the incident would read as two reds.
  const picked = judgeBaselineOf(recent.main, { probe: probeMain, pinGreenBaseline: mergeQueuePolicy.pinGreenBaseline });
  if (!picked.snap) {
    console.error("tide-ci-reader: no main snapshot is available to judge against");
    return 2;
  }
  // A newer, terminal-red main snapshot that is NOT the judge baseline is a
  // MAIN incident (fix-forward): report it and file fix-ci-*, judge the cards
  // on the pinned green baseline, and never freeze a merge card on it.
  const newestMain = recent.main[0];
  const detachedRed = Boolean(newestMain) && newestMain.sha !== picked.snap.sha && (() => {
    try { return probeMain(newestMain.sha); } catch { return null; }
  })();
  let detachedRerun = null;
  if (detachedRed && !detachedRed.green && !detachedRed.notReady && detachedRed.pending.length === 0) {
    const state = readState();
    const detached = reportDetachedMainRed({ ...newestMain, scope: newestMain.scope ?? { kind: "main" } }, detachedRed, {
      state,
      tasks: filterKnownChanges(readyTasks()),
      dryRun,
      asJson,
      policy: mergeQueuePolicy,
      performRerun: (runId, decision) => gh(rerunArgsFor(decision, runId, REPO_SLUG)),
      writeState,
    });
    detachedRerun = detached.rerun;
  }
  // Same contract as the old rerun guard: a triggered rerun means the red is
  // not final this round. Judging cards on a green baseline could continue,
  // but the all-red case must not write the incident while the rerun is in
  // flight, and one rule for both shapes is simpler to keep honest.
  if (detachedRerun?.rerun?.length) return 0;
  const snap = picked.snap;
  const checks = picked.snap.checks;
  // Preview snapshots judge their OWN change. A red preview must land on that
  // batch (and nowhere else); a green preview never becomes main's baseline.
  // The reader reports these verdicts even when main is green — that is the
  // independent CI face the merge queue relies on.
  const previewVerdicts = recent.previews.length ? previewVerdictsOf(recent.previews, { probe: probeMain }) : [];
  if (previewVerdicts.length) {
    const state = readState();
    const written = recordPreviewVerdicts(filterKnownChanges(readyTasks()), previewVerdicts, {
      state,
      dryRun,
      writeState,
      // The preview red is a per-change face, not main's: it must NOT reuse
      // recordCiRed's `task.ci_red` write (that is the main-snapshot event the
      // pool reads as a CI wait). recordPreviewHolds writes the named
      // `task.preview_ci_red` event and no ci_red, so a peer batch can never
      // inherit a red main's wait through this path.
      writeCiRed: null,
    });
    for (const group of written) {
      if (!asJson) console.log(`preview ${group.changeId}: ${group.verdict.status} — held batch ${group.changeId} only (${group.taskIds.length} card(s))`);
    }
  }
  if (picked.greenIdx > 0) {
    // Visible on purpose: judging an older green snapshot while newer ones are
    // red/pending is the acceleration — the green one still covers every
    // delivery in its gitee base (regate --ci-snapshot semantics).
    console.log(`judge snapshot ${snap.sha.slice(0, 9)} is ${picked.greenIdx} position(s) behind the newest — newer snapshots are red/pending, their verdicts don't cover these cards`);
  }
  if (picked.partial) {
    // Tiering's fallback judge: no recent snapshot is fully green, but this
    // one's GATE suite is — product red now holds only the cards that deliver
    // into that surface instead of everything.
    const tier = checks.tier ?? snapshotTierOf(checks);
    const reds = Object.entries(tier.productTier).filter(([, s]) => s !== "green").map(([wf, s]) => `${wf}:${s}`);
    console.log(`judge snapshot ${snap.sha.slice(0, 9)} is graded: gate tier ${tier.gateTier}, product red ${reds.join(", ") || "none"} — product red no longer freezes unrelated cards`);
  }
  if (asJson) {
    const tier = checks.tier ?? snapshotTierOf(checks);
    process.stdout.write(JSON.stringify({ snapshot: snap, checks: { total: checks.total, pending: checks.pending.length, failed: checks.failed.length, green: checks.green, gateTier: tier.gateTier, productTier: tier.productTier } }, null, 2) + "\n");
  } else {
    console.log(`snapshot ${snap.sha.slice(0, 9)} (gitee ${snap.giteeBase?.slice(0, 9) ?? "?"}): ${checks.total} check-runs, ${checks.pending.length} pending, ${checks.failed.length} failed`);
  }
  if (checks.pending.length > 0) return 0; // still running: nothing to judge yet
  if (checks.notReady) return 0; // no check-runs registered yet; wait for next round
  const state = readState();
  const allReady = readyTasks();
  const ready = filterKnownChanges(allReady);
  if (!has("json") && ready.length < allReady.length) {
    console.log(`  · skip ${allReady.length - ready.length} ghost/fixture ready card(s) (change dir missing)`);
  }
  let productRed = false;
  if (!checks.green) {
    // Rerun guard: before judging red, check if any failing run qualifies for a first-attempt rerun.
    const rerunDecision = decideRerun({ runs: checks.runs, seen: state.processed });
    if (rerunDecision.rerun.length > 0) {
      if (!has("json")) {
        console.log(`🔁 rerun guard triggered: ${rerunDecision.reason}`);
        for (const runId of rerunDecision.rerun) console.log(`  · would rerun workflow run ${runId} (${rerunDecision.full?.includes(String(runId)) ? "full" : "--failed"})`);
      }
      if (!dryRun) {
        for (const runId of rerunDecision.rerun) {
          // -R is mandatory: launchd runs this from $HOME, where gh cannot infer
          // the repo and the uncaught throw kills the reader before it records
          // state (12-13: 442 crash loops, red snapshots never judged).
          gh(rerunArgsFor(rerunDecision, runId, REPO_SLUG));
          state.processed.push(`rerun:${runId}`);
        }
        state.processed = state.processed.slice(-100);
        state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: "rerun-triggered", rerun: rerunDecision.rerun };
        writeState(state);
      }
      return 0; // snapshot is waiting for rerun; do not judge red this round
    }

    const tier = checks.tier ?? snapshotTierOf(checks);
    // Gate tier red: the common floor for VISIBILITY, not a per-change verdict.
    //
    // The old shape wrote `task.ci_red` on every ready card and the pool then
    // answered `skip_ci_pending` — the 358.1h + 117.4h CI-collateral freeze this
    // change exists to remove. Now the main snapshot red is its own incident
    // (fix-forward files `fix-ci-*`), and the merge placeholders never see it
    // as a CI wait: their done is the merge queue's landed event.
    if (tier.gateTier === "red") {
      const alreadyRed = state.processed.includes(`red:${snap.sha}`);
      if (!alreadyRed && !has("json")) {
        console.error(`✗ snapshot red — gate tier red (${checks.failed.length} failing check-run(s)); this is a MAIN incident (fix-forward), not a per-change verdict:`);
        for (const f of checks.failed) console.error(`  · ${f.name}: ${f.conclusion}`);
        console.error("  (ordinary cards carry task.main_ci_incident; merge cards wait for the queue's landed event, never for a red main snapshot)");
      }
      // The judge's own repair is a work item (12-13): rerun budget is spent and
      // the snapshot still stands red → file fix-ci-<workflow>-<date> changes.
      // Filing is self-healing and runs even when the red was already reported.
      const filedFixes = ensureJudgeFixesFiled(checks, snap, state, { dryRun, writeState });
      if (filedFixes.length && !has("json")) {
        for (const fx of filedFixes) console.log(`  🛠 filed ${fx.changeId}${fx.dryRun ? " (dry-run)" : ""} — the pump will ignite it`);
      }
      if (alreadyRed) {
        if (!has("json")) console.log("✗ snapshot red (already reported) — not writing again");
        return 1;
      }
      if (!dryRun) {
        // failed lives on CHECKS, not the snapshot object (12-13: passing `snap`
        // made every red tick die here before writing any ci_red — 0 events ever).
        const split = mainRedSplit(ready, { mergeQueue: mergeQueuePolicy });
        const detail = ciRedDetailOf(snap, checks, tier, [], { scope: "main", mergeWait: split.mergeWait });
        // Ordinary cards keep the raw `task.ci_red` visibility (the archived
        // snapshot-red contract) plus the incident event. Merge cards get
        // NOTHING CI-shaped: writing `ci_red` there is exactly how the
        // `skip_ci_pending` freeze used to propagate across every change.
        recordMainIncident(ready, detail, { record: recordTaskEvent, mergeQueuePolicy });
        state.processed.push(`red:${snap.sha}`);
        state.processed = state.processed.slice(-100);
        state.lastProcessed = {
          sha: snap.sha,
          at: Date.now(),
          conclusion: "red-reported",
          scope: "main",
          fixForward: true,
          mergeCardsHeld: split.mergeCards.length,
          mergeWait: split.mergeWait,
        };
        writeState(state);
      }
      return 1;
    }
    // Product tier red ONLY: the snapshot stays red and visible (raw failing
    // check-run names + per-tier status in every ci_red detail), but a card
    // whose delivery never touched that surface is judged on the gate tier
    // alone instead of being frozen behind someone else's build.
    productRed = true;
    if (!has("json")) {
      console.error(`✗ snapshot red on the product tier — ${checks.failed.length} failing check-run(s); only cards delivering into those surfaces are held:`);
      for (const f of checks.failed) console.error(`  · ${f.name}: ${f.conclusion}`);
      console.error("  (a MAIN incident still routes to ordinary cards only; merge cards keep waiting for the queue's landed event)");
    }
    const filedFixes = ensureJudgeFixesFiled(checks, snap, state, { dryRun, writeState });
    if (filedFixes.length && !has("json")) {
      for (const fx of filedFixes) console.log(`  🛠 filed ${fx.changeId}${fx.dryRun ? " (dry-run)" : ""} — the pump will ignite it`);
    }
  }
  // 2026-12-16 08:05 修：processed 曾是「快照 sha 已判」——一轮只轮到 17 张就把
  // 整个快照标记完成，剩 74 张 ready 卡永久停在 ["ci"]。判据改为「快照 sha 已
  // 完整判过」：只有当 processed 里带 `<sha>:done` 才跳过。
  // 2026-12-20：仅靠 coveredAll 不够——`ready.slice(0, batchCap)` 在 ready > cap
  // 时每拍都回头重判同一批前 40 张（实测两拍均 40/177、同卡重复 block，后 137
  // 张永不到达、快照永不到 done）。现在按快照记录已判 task_id 集合，游标式续判。
  const batchCap = Math.max(1, Number(process.env.TIDE_READER_BATCH || 40));
  const judgedAll = state.processed.includes(`${snap.sha}:done`);
  if (judgedAll) {
    if (!has("json")) console.log("✓ snapshot fully judged (already processed) — nothing to do");
    return 0;
  }
  const progress = state.progress && state.progress.sha === snap.sha
    ? { sha: snap.sha, judged: [...new Set(Array.isArray(state.progress.judged) ? state.progress.judged : [])] }
    : { sha: snap.sha, judged: [] };
  if (ready.length === 0) {
    if (!dryRun) {
      state.processed.push(`${snap.sha}:done`);
      state.processed.push(snap.sha);
      state.processed = state.processed.slice(-100);
      state.progress = null;
      state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: checks.green ? "green-noready" : "tiered-noready" };
      writeState(state);
    }
    if (!has("json")) console.log(`✓ snapshot ${checks.green ? "green" : "product-red (graded)"}; no ready cards — marked processed`);
    return 0;
  }
  const batch = selectReaderBatch(ready, progress, batchCap);
  if (dryRun) {
    console.log(`(dry-run) would re-judge ${batch.round.length}/${ready.length} ready card(s) (remaining ${batch.remaining}) with --ci-snapshot ${snap.sha.slice(0, 9)}`);
    return 0;
  }
  // Configure wave ledger DB to use getTask
  configureWaveLedgerDb(DB);
  // Snapshot per card: the newest green snapshot whose gitee base contains the
  // card's delivery anchor. An older green snapshot does NOT cover a delivery
  // made after its base — that card keeps waiting for a newer green (the
  // honest side of the acceleration; only base-covered cards ride the older
  // green). Fallback to the picked snapshot when the anchor is not a local
  // commit (regate re-resolves and fails loudly, same as before).
  // 判词钉在已验绿的 snap 上（pickJudgeSnapshot 从新到旧的第一把全绿）：
  // 比它新的刀都是红/在跑，不能拿去判词（曾经的回退是拿「最新」当「绿」，
  // 100+ 张卡被判 unknown("CI: queued")）。
  const baseContains = (_snap, anchor) => {
    if (!snap?.giteeBase || !anchor) return false;
    try {
      execFileSync("git", ["-C", scriptRepo(), "merge-base", "--is-ancestor", anchor, snap.giteeBase], { stdio: "ignore", timeout: 10_000 });
      return true;
    } catch { return false; }
  };
  // 2026-12-16 08:50：锚点不在 main 的祖先链≠交付没进 main。87 张 ready 里
  // 33 张的交付文件其实已通过别的路径进了 main（反复重派/别的会话收编），
  // 但 delivery_pushed 记的那个 sha 永远进不了 main → 永久 waiting。判据：
  // 锚点不在绿快照基线时，再看该卡 files 白名单是否全部已在 gitee/main；
  // 全在 → 用该快照判（文件是事实，sha 只是路径）；有缺 → 才 waiting。
  const filesAllInMain = (task) => {
    const files = (task?.card?.source?.tide?.files ?? []).filter((f) => typeof f === "string" && f.trim());
    if (files.length === 0) return false; // 无白名单：不能拿文件面做证据
    for (const f of files) {
      try { execFileSync("git", ["-C", scriptRepo(), "cat-file", "-e", `gitee/main:${f}`], { stdio: "ignore", timeout: 10_000 }); }
      catch { return false; }
    }
    return true;
  };
  // The anchor being IN gitee/main at all is the real fact — it does not need to
  // belong to a particular green snapshot's BASE. Measured 2026-12-16 08:55:
  // 87 ready cards with 0 anchors covered by the (only) green base, while many
  // anchors were collect commits already on gitee/main (e.g.
  // 022e8b662 tide(bl-platform-data-migration-cheap5--review-verify)); those
  // were waiting forever because the collect commit is NEWER than the green
  // snapshot's base by construction. gitee/main HEAD is what the mirror will
  // snapshot next; a green snapshot's CI covers the tree the collect commit
  // delivered into (gate re-resolves acceptance on the merged tree anyway).
  const inGiteeMain = (sha) => {
    if (!sha) return false;
    try { execFileSync("git", ["-C", scriptRepo(), "merge-base", "--is-ancestor", sha, "gitee/main"], { stdio: "ignore", timeout: 10_000 }); return true; }
    catch { return false; }
  };
  const snapshotForCard = (task, anchor) => {
    // 2026-12-16 15:00 实测：原先回退用 greenSnaps[0]（= 最新快照），最新的刀
    // 往往还在跑 CI，于是 100+ 张卡全判 unknown("CI: queued")。判词必须钉在
    // 被验证过全绿的 snap 上。
    if (baseContains(snap, anchor)) return snap.sha;
    if (inGiteeMain(anchor) || filesAllInMain(task)) return snap.sha;
    return null;
  };
  // Card-level ci verdicts — the tiering judge. resolveDeliverySha is the
  // expensive part (several git calls), so each card's anchor is resolved once
  // and reused by the regate dispatch below.
  const anchors = new Map();
  const anchorOf = (row) => {
    const id = row?.task_id ?? row?.taskId ?? null;
    if (!anchors.has(id)) anchors.set(id, resolveDeliverySha(row));
    return anchors.get(id);
  };
  // Neither resolveDeliverySha nor deliveredFilesOf throws (both swallow git
  // failures into null / []), so an unreadable repo lands in relevanceUnknown,
  // never in an aborted round.
  const cardTierOf = (row) => quickGreenOf(checks, deliveredFilesOf(row, anchorOf(row)));
  let pass = 0; let other = 0; let relevanceUnknown = 0;
  const checkedNote = () => relevanceUnknown
    ? ` · ${relevanceUnknown} card(s) with relevance_unknown (fail-open, counted)`
    : "";
  const round = batch.round;
  // Product-tier red: the snapshot red is recorded ONCE per snapshot (same
  // one-shot rule the gate-red path uses), with the card-level verdicts of the
  // batch so `relevance_unknown` is countable instead of silent. The verdicts
  // are judged on the MERGED row (full task), never the bare ledger row: on the
  // bare row a change-dir-only collected commit cannot be widened, so the card
  // reads green here while the loop below holds it on its real surface.
  const rowOf = (t) => {
    let task = null;
    try { task = getTask(t.task_id); } catch { /* unreadable → bare row: counted as unknown */ }
    return mergeCardRow(t, task);
  };
  if (productRed && !state.processed.includes(`productred:${snap.sha}`)) {
    const verdicts = round.map((t) => cardTierOf(rowOf(t)));
    // Product-tier red is also a MAIN incident with a narrow per-change face:
    // it goes to ordinary cards only (the merge card carries the queue's landed
    // event), and its detail names the merge wait as empty.
    const split = mainRedSplit(ready, { mergeQueue: mergeQueuePolicy });
    const detail = ciRedDetailOf(snap, checks, checks.tier ?? snapshotTierOf(checks), verdicts, { scope: "main", mergeWait: split.mergeWait });
    recordMainIncident(ready, detail, { record: recordTaskEvent, mergeQueuePolicy });
    state.processed.push(`productred:${snap.sha}`);
    state.processed = state.processed.slice(-100);
  }
  for (const t of round) {
    try {
      // Get full task with card to access deliverySha and worktree info
      const task = getTask(t.task_id);
      if (!task) {
        if (!has("json")) console.log(`  · ${t.task_id}: skip (task not found)`);
        other += 1;
        continue;
      }
      // Card-level ci judge: gate tier must be green, and only the product
      // suites this delivery touches may hold it. A relevant red/pending keeps
      // the card blocked — that is the whole point of the tier, not a bypass.
      // Read the relevance off the FULL task (it carries card.source.tide.* and
      // baseSha), not the ledger row: without the base, a change-dir-only
      // collected commit cannot be widened and an app delivery would read as
      // "touched nothing" — cleared while app-build is red. mergeCardRow is the
      // one definition of that merge; the ci_red verdicts above use it too, so
      // the ledger cannot report a verdict the loop did not reach.
      const row = mergeCardRow(t, task);
      const cardTier = cardTierOf(row);
      if (cardTier.relevanceUnknown) relevanceUnknown += 1;
      if (!cardTier.green) {
        if (!has("json")) {
          console.log(`  · ${t.task_id}: hold — ci ${cardTier.verdict}${cardTier.relevanceUnknown ? " (relevance unknown: fail-open would clear it, but a suite is red)" : " on its delivery surface"}`);
        }
        other += 1;
        continue;
      }
      // Tree choice + regate dispatch (tide-reader-judge-right-tree): delivery
      // commit via card field / live lane HEAD / task.delivery_pushed ledger event.
      const cardSnap = snapshotForCard(task, anchorOf(row));
      if (cardSnap === null) {
        if (!has("json")) console.log(`  · ${t.task_id}: waiting — delivery is newer than every green snapshot base`);
        other += 1;
        continue;
      }
      // A product-tier red snapshot is not all-green, so regate's own probe
      // (snapshot-wide) would re-block this card. Hand it the tiered verdict
      // already computed here — the only channel that carries it.
      const ciVerdictFile = checks.green ? null : writeCiVerdictFile(path.dirname(STATE), t.task_id, cardTier);
      const { tree, verdict: v, failed } = handleReadyCard(task, cardSnap, { deliverySha: anchorOf(row), ciVerdictFile });
      if (!has("json")) console.log(`  · ${t.task_id}: tree=${tree.mode} (${tree.reason})`);
      if (v === null) {
        // Per spec: MUST NOT block when judge tree unreachable
        if (!has("json")) console.log(`  · ${t.task_id}: unknown(${tree.reason}) — not blocking`);
        other += 1;
        continue;
      }
      if (!has("json")) console.log(`  · ${t.task_id}: ${v}`);
      if (v === "pass" && !failed) pass += 1; else other += 1;
    } finally {
      // 本轮尝试过的卡都记账（含 waiting/unknown）→ 下一拍不会回头重判同一张。
      // 每张卡后立即落盘：一批 40 卡在慢机上要跑十几分钟，进程中途被重启
      // （launchd 重排 / 手工 kill）时已判的不用重来。
      progress.judged.push(t.task_id);
      state.progress = { sha: snap.sha, judged: [...new Set(progress.judged)] };
      try { writeState(state); } catch { /* best effort */ }
    }
  }
  // 已判集合覆盖当前 ready 全部才打 :done；否则保存游标，下一拍续判剩余。
  const judgedSet = new Set(progress.judged);
  const coveredAll = ready.every((t) => judgedSet.has(t.task_id));
  if (coveredAll) {
    state.processed.push(`${snap.sha}:done`);
    state.progress = null;
  } else {
    state.progress = { sha: snap.sha, judged: [...judgedSet] };
  }
  state.processed.push(snap.sha); // 保留旧标记兼容（旧进程/旧 state 文件）
  state.processed = state.processed.slice(-100); // bounded
  state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: checks.green ? "green-settled" : "tiered-settled", pass, other, relevance_unknown: relevanceUnknown, coveredAll, batch: round.length, total: ready.length, judged: judgedSet.size };
  writeState(state);
  if (!has("json")) {
    console.log(`✓ re-judged ${round.length}/${ready.length} ready card(s): ${pass} pass, ${other} other${checkedNote()}${coveredAll ? "" : ` — next round continues with the rest (batch cap ${batchCap}, ${ready.length - judgedSet.size} left)`}`);
  }
  return 0;
}

// 主模块守卫（2026-12-15，测试作者纪律：模块顶层禁止副作用）：测试 import
// judgeableTaskIds 时，裸 `process.exitCode = main()` 会真跑 reader 主体——
// CI 上 gh 无 GH_TOKEN 直接炸（snapshot 223d538a5 shard 7 实证），本地有登录态
// 所以恒绿。同族第三例（前两例：configure/connect 惰性化）。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  // 单实例锁（2026-12-16 实测 8 个 reader 叠跑）：launchd 每 180s 触发，而一轮
  // 判 40 张卡要 5+ 分钟——上一轮没完下一轮又起，两轮同时 readState/writeState
  // 会互相覆盖 processed（同批卡重复判、done 标记丢失）。用 mkdir 原子占锁；
  // 持锁进程 pid 死了（崩溃）或龄期超 30 分钟视为陈旧，可抢占。
  const LOCK = path.join(path.dirname(STATE), "ci-reader.lock");
  const stale = (() => {
    try {
      const pid = Number(readFileSync(path.join(LOCK, "pid"), "utf8").trim());
      if (!pid) return true;
      process.kill(pid, 0); // throws when gone
      const age = Date.now() - statSync(LOCK).mtimeMs;
      return age > 30 * 60_000;
    } catch { return true; }
  })();
  if (stale) { try { rmSync(LOCK, { recursive: true, force: true }); } catch { /* best effort */ } }
  try {
    mkdirSync(LOCK);
    writeFileSync(path.join(LOCK, "pid"), String(process.pid));
  } catch {
    console.log("tide-ci-reader: another round is running — this tick skips");
    process.exit(0);
  }
  try {
    process.exitCode = main();
  } finally {
    try { rmSync(LOCK, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
