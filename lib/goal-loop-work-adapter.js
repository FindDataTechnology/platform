// ── Goal Loop work adapter (goal-loop-work/1) ────────────────────────────────
//
// Bridges a goal round to the Facet work kernel (generic — no Tide imports):
//
//   goal round ──buildGoalRoundCard──▶ facet work run-card/1
//        ▲                                      │
//        │                                      ▼
//   round events ◀── driveGoal (one pass) ── work task state + independent
//                                              local/CI verification commands
//
// Honesty rules baked in here:
//   · a work task `committed` only means the executor session ended normally;
//     it is NOT a green test run. The loop advances to ci_pending only after
//     the independent `verification.localCommand` exits 0.
//   · `not_executed/no_executor` never consumes a local attempt: nothing ran.
//   · predicate_failed / abandoned / other not_executed reasons do consume a
//     local attempt (local_attempt_failed). CI red consumes a CI retry.
//   · without a configured command the loop stops at awaiting_verification /
//     awaiting_ci instead of inventing a green.
//   · the capability set snapshot is assembled from the repo's packs catalog
//     around the goal + candidate text, so the executor's context stays focused
//     on the current gap (and carries the snapshot digest for attribution).

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  GoalLoopError,
  openRoundOf,
  openRoundsOf,
} from "./goal-loop.js";
import {
  addGoalCandidates,
  getGoalView,
  patchRoundExecution,
  recordGoalEvent,
  tickGoal,
} from "./goal-loop-controller.js";

// Hard ceiling for one goal's concurrent rounds (mirrors the contract cap).
const MAX_PARALLEL_CAP = 8;
// How long a node that failed at the harness (could not open a session) is
// skipped by scheduling. Overridable with FACET_GOAL_NODE_QUARANTINE_MS.
const DEFAULT_NODE_QUARANTINE_MS = 600_000;
import { scanRepoGaps } from "./goal-loop-scanner.js";
import { integrateGitDelivery } from "./facet-work-git-delivery.js";
import { runGoalDeployment } from "./goal-loop-deploy.js";
import { loadArtifactGate, registerGoalArtifactsFromRound } from "./goal-loop-artifacts.js";
import { catalogFromPacksDir } from "./capability-catalog.js";
import {
  resolveAssembly,
  recordRuleDecisionForTask,
  summarizeAdmDecision,
  archiveCatalogSnapshot,
  appendTaskPlanEvent,
  summarizeTaskPlanEvent,
} from "./capability-assembly-service.js";
import { buildRuleCandidatesForTask } from "./task-plan-candidates.js";
import { buildRuntimeAssembly } from "./capability-runtime.js";
import { validateRunCard } from "../packages/facet-kernel/src/work.js";
import {
  buildGoalRoundContext,
  contextPackRef,
  DEFAULT_CONTEXT_TOKEN_BUDGET,
} from "./work-narrative-context.js";

export const GOAL_WORK_ADAPTER_SCHEMA = "goal-loop-work/1";
export const GOAL_DRIVE_SCHEMA = "goal-loop-drive/1";
export const DEFAULT_GOAL_COMMAND_TIMEOUT_MS = 600000;
export const DEFAULT_GOAL_CAPABILITY_TOKENS = 8000;
export const DEFAULT_GOAL_HARNESS_COOLDOWN_MS = 30_000;
export const DEFAULT_GOAL_HARNESS_MAX_WAITS = 8;
// A quota reset farther out than this is treated as a node-level outage (the
// account is out for a while), not a per-round cooldown worth retrying.
export const QUOTA_NODE_PARK_MIN_MS = 10 * 60 * 1000;

function nonEmpty(v) {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function stringArray(v) {
  return Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : [];
}

function nowMsOf(clock) {
  const value = typeof clock === "function" ? clock() : clock;
  const ms = Number(value);
  return Number.isFinite(ms) ? ms : Date.now();
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function truncate(text, max = 4000) {
  const s = String(text ?? "");
  return s.length > max ? s.slice(-max) : s;
}

/** Exact commit SHA currently checked out in the goal repo, or null if unavailable. */
export function readRepoHeadSha(dir) {
  try {
    const res = spawnSync("git", ["-C", String(dir), "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000 });
    if (res.status !== 0) return null;
    const sha = String(res.stdout ?? "").trim();
    return /^[0-9a-f]{7,64}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/**
 * Effective execution/verification config: explicit CLI flags > goal contract
 * (`execution` / `verification`) > environment / repo defaults.
 */
export function resolveGoalWorkConfig({ goal, repoRoot = process.cwd(), flags = {}, env = process.env } = {}) {
  const contract = goal?.contract ?? {};
  const ex = contract.execution ?? {};
  const ver = contract.verification ?? {};
  const deployment = contract.deployment ?? null;
  const base = path.resolve(String(repoRoot || process.cwd()));
  const repoFlag = nonEmpty(flags.repo);
  const repoContract = nonEmpty(ex.repo);
  const repoRaw = repoFlag ?? repoContract;
  const repo = repoRaw ? (path.isAbsolute(repoRaw) ? path.resolve(repoRaw) : path.resolve(base, repoRaw)) : base;
  const packsRaw = nonEmpty(flags.packsDir) ?? nonEmpty(env.FACET_PACKS_DIR) ?? path.join(repo, "packs");
  const packsDir = path.resolve(packsRaw);
  const space = nonEmpty(flags.space) ?? nonEmpty(ex.space) ?? nonEmpty(goal?.space) ?? nonEmpty(env.FACET_WORK_SPACE) ?? "local";
  const project = nonEmpty(flags.project) ?? nonEmpty(ex.project);
  const node = nonEmpty(flags.node) ?? nonEmpty(ex.node);
  const nodes = stringArray(ex.nodes);
  // Virtual domain seat for this goal. The card carries only `requires.domain`;
  // the machine assignment is resolved from the shared work ledger at claim
  // time (see packages/facet-kernel/src/work.js `domainPlacementVerdict`).
  const domain = nonEmpty(flags.domain) ?? nonEmpty(ex.domain) ?? nonEmpty(contract.domain) ?? nonEmpty(env.FACET_GOAL_DOMAIN);
  const rawParallel = Number(ex.maxParallel ?? flags.maxParallel ?? 1);
  const maxParallel = Number.isFinite(rawParallel) && rawParallel >= 1 ? Math.min(MAX_PARALLEL_CAP, Math.floor(rawParallel)) : 1;
  const role = nonEmpty(flags.role) ?? nonEmpty(ex.role);

  const localCommand = flags.localCommand !== undefined ? nonEmpty(flags.localCommand) : nonEmpty(ver.localCommand);
  const ciCommand = flags.ciCommand !== undefined ? nonEmpty(flags.ciCommand) : nonEmpty(ver.ciCommand);
  const rawTimeout = flags.timeoutMs !== undefined && flags.timeoutMs !== null && flags.timeoutMs !== ""
    ? Number(flags.timeoutMs)
    : Number(ver.timeoutMs ?? DEFAULT_GOAL_COMMAND_TIMEOUT_MS);
  if (!Number.isFinite(rawTimeout) || rawTimeout < 1 || rawTimeout > 3600000) {
    throw new GoalLoopError("GOAL_VERIFY_INVALID", "verification.timeoutMs 必须在 1..3600000 之间", { timeoutMs: rawTimeout });
  }
  const maxTokensRaw = Number(ex.maxTokens ?? DEFAULT_GOAL_CAPABILITY_TOKENS);
  const maxTokens = Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? Math.floor(maxTokensRaw) : DEFAULT_GOAL_CAPABILITY_TOKENS;
  const contextTokensRaw = Number(ex.contextTokenBudget ?? DEFAULT_CONTEXT_TOKEN_BUDGET);
  const contextTokenBudget = Number.isFinite(contextTokensRaw) && contextTokensRaw > 0 ? Math.floor(contextTokensRaw) : DEFAULT_CONTEXT_TOKEN_BUDGET;
  const deadlineRaw = Number(ex.deadlineSeconds ?? 1800);
  const deadlineSeconds = Number.isFinite(deadlineRaw) && deadlineRaw > 0 ? deadlineRaw : 1800;
  const artifactTenant = nonEmpty(flags.artifactTenant) ?? nonEmpty(env.FACET_ARTIFACT_TENANT_ID) ?? "default";
  const rawHarnessCooldown = flags.harnessCooldownMs !== undefined && flags.harnessCooldownMs !== null && flags.harnessCooldownMs !== ""
    ? Number(flags.harnessCooldownMs)
    : Number(env.FACET_GOAL_HARNESS_COOLDOWN_MS ?? DEFAULT_GOAL_HARNESS_COOLDOWN_MS);
  if (!Number.isFinite(rawHarnessCooldown) || rawHarnessCooldown < 0 || rawHarnessCooldown > 3_600_000) {
    throw new GoalLoopError("GOAL_VERIFY_INVALID", "harnessCooldownMs 必须在 0..3600000 之间", { harnessCooldownMs: rawHarnessCooldown });
  }
  const rawHarnessMaxWaits = flags.harnessMaxWaits !== undefined && flags.harnessMaxWaits !== null && flags.harnessMaxWaits !== ""
    ? Number(flags.harnessMaxWaits)
    : Number(env.FACET_GOAL_HARNESS_MAX_WAITS ?? DEFAULT_GOAL_HARNESS_MAX_WAITS);
  if (!Number.isFinite(rawHarnessMaxWaits) || rawHarnessMaxWaits < 0 || rawHarnessMaxWaits > 100) {
    throw new GoalLoopError("GOAL_VERIFY_INVALID", "harnessMaxWaits 必须在 0..100 之间", { harnessMaxWaits: rawHarnessMaxWaits });
  }
  const rawQuarantine = flags.nodeQuarantineMs !== undefined && flags.nodeQuarantineMs !== null && flags.nodeQuarantineMs !== ""
    ? Number(flags.nodeQuarantineMs)
    : Number(env.FACET_GOAL_NODE_QUARANTINE_MS ?? DEFAULT_NODE_QUARANTINE_MS);
  if (!Number.isFinite(rawQuarantine) || rawQuarantine < 0 || rawQuarantine > 3_600_000) {
    throw new GoalLoopError("GOAL_VERIFY_INVALID", "nodeQuarantineMs 必须在 0..3600000 之间", { nodeQuarantineMs: rawQuarantine });
  }
  const retryMaxRaw = flags.harnessRetryMaxAttempts !== undefined && flags.harnessRetryMaxAttempts !== null && flags.harnessRetryMaxAttempts !== ""
    ? Number(flags.harnessRetryMaxAttempts)
    : Number(env.FACET_GOAL_HARNESS_RETRY_MAX_ATTEMPTS ?? 7);
  if (!Number.isFinite(retryMaxRaw) || retryMaxRaw < 1 || retryMaxRaw > 20) {
    throw new GoalLoopError("GOAL_VERIFY_INVALID", "harnessRetryMaxAttempts 必须在 1..20 之间", { harnessRetryMaxAttempts: retryMaxRaw });
  }
  const retryBaseRaw = flags.harnessRetryBaseMs !== undefined && flags.harnessRetryBaseMs !== null && flags.harnessRetryBaseMs !== ""
    ? Number(flags.harnessRetryBaseMs)
    : Number(env.FACET_GOAL_HARNESS_RETRY_BASE_MS ?? 1000);
  if (!Number.isFinite(retryBaseRaw) || retryBaseRaw < 0 || retryBaseRaw > 60_000) {
    throw new GoalLoopError("GOAL_VERIFY_INVALID", "harnessRetryBaseMs 必须在 0..60000 之间", { harnessRetryBaseMs: retryBaseRaw });
  }
  const retryMaxDelayRaw = flags.harnessRetryMaxDelayMs !== undefined && flags.harnessRetryMaxDelayMs !== null && flags.harnessRetryMaxDelayMs !== ""
    ? Number(flags.harnessRetryMaxDelayMs)
    : Number(env.FACET_GOAL_HARNESS_RETRY_MAX_DELAY_MS ?? 30_000);
  if (!Number.isFinite(retryMaxDelayRaw) || retryMaxDelayRaw < Math.floor(retryBaseRaw) || retryMaxDelayRaw > 300_000) {
    throw new GoalLoopError("GOAL_VERIFY_INVALID", "harnessRetryMaxDelayMs 必须在 baseDelayMs..300000 之间", { harnessRetryMaxDelayMs: retryMaxDelayRaw });
  }
  const harnessRetry = {
    maxAttempts: Math.floor(retryMaxRaw),
    baseDelayMs: Math.floor(retryBaseRaw),
    maxDelayMs: Math.floor(retryMaxDelayRaw),
  };
  return {
    space,
    project,
    node,
    nodes,
    domain,
    maxParallel,
    role,
    repo,
    packsDir,
    packsDirExists: fs.existsSync(packsDir),
    workerCapabilities: stringArray(ex.workerCapabilities),
    allowedHarnesses: stringArray(ex.allowedHarnesses),
    maxTokens,
    contextTokenBudget,
    deadlineSeconds,
    artifactTenant,
    harnessCooldownMs: Math.floor(rawHarnessCooldown),
    harnessMaxWaits: Math.floor(rawHarnessMaxWaits),
    nodeQuarantineMs: Math.floor(rawQuarantine),
    harnessRetry,
    verification: { localCommand, ciCommand, timeoutMs: Math.floor(rawTimeout) },
    deployment,
  };
}

/** Deterministic work task id for one (round, localAttempt, ciRetry) tuple. */
export function goalRoundWorkTaskId(goalId, round) {
  const safeGoal = String(goalId ?? "")
    .trim()
    .replace(/[^A-Za-z0-9._:-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "goal";
  const harnessRetries = Number(round.harnessRetries ?? round.execution?.harnessRetries) || 0;
  const suffix = harnessRetries > 0 ? `-h${harnessRetries}` : "";
  return `goal-${safeGoal}-r${round.roundNumber}-a${round.localAttempts}-c${round.ciRetries}${suffix}`;
}

/**
 * Machine that should run this round. Precedence: an explicit single `node`
 * (contract `execution.node` or `--node`) pins every round; otherwise a
 * multi-node pool (`execution.nodes`) rotates by round number, so one goal's
 * rounds/candidates are shared across several Windows nodes:
 *   round 1 → nodes[0], round 2 → nodes[1], …, round N → nodes[(N-1) % len].
 */
export function goalRoundNode(config, round, quarantined = null) {
  const pinned = nonEmpty(config?.node);
  if (pinned) return pinned;
  // A domain-routed goal has a virtual seat, not a fixed machine: no node pin
  // is chosen here. The work kernel resolves the domain's current owner /
  // members on each claim, and the round's actual node is recorded once the
  // task has a holder.
  if (nonEmpty(config?.domain)) return null;
  const nodes = Array.isArray(config?.nodes) ? config.nodes.filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim()) : [];
  // The round's own recorded node wins over the round-number rotation: after a
  // failover the round must stay on its new machine, and a retried card must
  // not slide back onto the one that just failed.
  const assigned = nonEmpty(round?.execution?.node) ? round.execution.node.trim() : "";
  if (assigned && (nodes.length === 0 || nodes.includes(assigned))) return assigned;
  if (nodes.length === 0) return null;
  const isQuarantined = (n) => Boolean(quarantined && (typeof quarantined.has === "function" ? quarantined.has(n) : Array.isArray(quarantined) && quarantined.includes(n)));
  const healthy = nodes.filter((n) => !isQuarantined(n));
  // A quarantined host is skipped so a new round does not start on a machine
  // that just failed at the harness. If everything is quarantined, prefer the
  // host that heals first: a 10-minute infra park beats a six-day quota park,
  // and pool order alone would pick whichever happens to be listed first.
  const healsAt = (n) => {
    if (quarantined && typeof quarantined.get === "function") {
      const until = Number(quarantined.get(n));
      return Number.isFinite(until) ? until : Infinity;
    }
    return Infinity;
  };
  const pool = healthy.length > 0
    ? healthy
    : [...nodes].sort((a, b) => healsAt(a) - healsAt(b));
  const n = Number(round?.roundNumber);
  const idx = Number.isInteger(n) && n > 0 ? (n - 1) % pool.length : 0;
  return pool[idx];
}

/**
 * Decide whether a round that just failed at the harness level should move to
 * another machine. Only infrastructure failures (the machine could not open a
 * session at all) are node faults; quota stops follow the account, not the
 * host, so they keep waiting on the same node.
 * Returns { from, node, nodeTried, failures } or null.
 */
export function planNodeFailover(config, round, failureClass, detail = null, quarantined = null) {
  // infra_failed: the host could not even open a session. quota_exhausted: the
  // ACCOUNT on that host is out for days - same conclusion for this round as
  // long as another machine can do the work. A pinned goal never moves.
  if (failureClass !== "infra_failed" && failureClass !== "quota_exhausted" && failureClass !== "node_offline") return null;
  if (nonEmpty(config?.node)) return null; // pinned to one machine on purpose
  if (nonEmpty(config?.domain)) return null; // domain policy decides the next seat (owner/member/overflow), not round-robin failover
  const nodes = Array.isArray(config?.nodes) ? config.nodes.filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim()) : [];
  if (nodes.length < 2) return null;
  const current = nonEmpty(round?.execution?.node) ? round.execution.node.trim() : (goalRoundNode(config, round) ?? "");
  if (!current) return null;
  const tried = Array.isArray(round?.execution?.nodeTried) ? round.execution.nodeTried.map((n) => String(n).trim()).filter(Boolean) : [];
  const seen = new Set([...tried, current]);
  // A host that is parked (quota/health) is not a candidate: moving a round
  // onto it is exactly the waste the parking is meant to stop.
  const parked = quarantined && typeof quarantined.has === "function" ? quarantined : new Set();
  const next = nodes.find((n) => !seen.has(n) && !parked.has(n));
  if (!next) return null;
  const failures = detail ? [{ node: current, failureClass, detail: String(detail).slice(0, 400), at: new Date().toISOString() }] : [];
  return { from: current, node: next, nodeTried: [...tried, current], failures };
}

export const ROUND_TASK_ID_MAX_SHIFTS = 5;

/**
 * Whether an existing work task may be adopted as *this round's* card.
 *
 * The work store never overwrites a task id, so the deterministic
 * `goal-<goalId>-r<N>-a<A>-c<C>[-h<H>]` id can already be held by a task from
 * an earlier run of the same goal name (a leftover failed card, or a card
 * another goal declared). Adopting it would bind the round to a stranger's
 * terminal state — the round then inherits e.g. `predicate_failed /
 * worker_lost: lease expired` and is charged an infra failure it never caused.
 * A task is adoptable only when it is ours: same goal, same round, and
 * declared no earlier than the round itself.
 */
/**
 * Timestamps reach this module in three shapes: ISO strings (work cards),
 * Date objects (some stores), and bigint millisecond strings (the goal store
 * keeps `created_at` as bigint ms). `Date.parse("1798664367944")` is NaN, which
 * silently disabled the staleness check and let a leftover card be adopted —
 * so normalise first instead of trusting one shape.
 */
export function toEpochMs(value) {
  if (value == null || value === "") return NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const raw = String(value).trim();
  if (!raw) return NaN;
  if (/^\d+$/.test(raw)) return Number(raw);
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function roundTaskAdoption(task, { goalId, round, toleranceMs = 1000 } = {}) {
  if (!task) return { adopt: true, reason: "missing" };
  const bus = task.input?.goalLoop ?? null;
  if (bus?.goalId && String(bus.goalId) !== String(goalId)) return { adopt: false, reason: "foreign_goal", taskGoalId: bus.goalId };
  if (bus?.roundId && round?.roundId && String(bus.roundId) !== String(round.roundId)) {
    return { adopt: false, reason: "foreign_round", taskRoundId: bus.roundId };
  }
  const roundCreatedMs = toEpochMs(round?.createdAt);
  const taskCreatedMs = toEpochMs(task.createdAt);
  if (Number.isFinite(roundCreatedMs) && Number.isFinite(taskCreatedMs) && taskCreatedMs < roundCreatedMs - toleranceMs) {
    return { adopt: false, reason: "stale_before_round", taskCreatedAt: task.createdAt };
  }
  return { adopt: true, reason: "own" };
}

/**
 * Resolve the work task id this round should own, shifting to `-x<N>` when the
 * base id is held by a task that is not ours. Deterministic and idempotent: once
 * the shifted id is declared with this round's `goalLoop` block, later ticks
 * adopt it (and `execution.workTaskId` pins it across restarts).
 */
export function resolveGoalRoundWorkTaskId(workEngine, goalId, round) {
  const base = goalRoundWorkTaskId(goalId, round);
  const get = workEngine && typeof workEngine.get === "function" ? (id) => workEngine.get(id) : () => null;
  const bound = round?.execution?.workTaskId;
  if (bound && typeof bound === "string" && (bound === base || bound.startsWith(`${base}-x`))) {
    const shifted = Number(bound.slice(base.length + 2)) || 0;
    return { taskId: bound, task: get(bound), baseTaskId: base, shifted, reason: "bound" };
  }
  let firstReject = null;
  for (let n = 0; n <= ROUND_TASK_ID_MAX_SHIFTS; n += 1) {
    const id = n === 0 ? base : `${base}-x${n}`;
    const task = get(id);
    const verdict = roundTaskAdoption(task, { goalId, round });
    if (verdict.adopt) {
      return { taskId: id, task, baseTaskId: base, shifted: n, reason: n === 0 ? verdict.reason : `shifted:${firstReject ?? verdict.reason}` };
    }
    if (firstReject == null) firstReject = verdict.reason;
  }
  return { taskId: base, task: get(base), baseTaskId: base, shifted: 0, reason: "shift_exhausted", exhausted: true };
}

export function goalRoundExecutionKey(round) {
  const harnessRetries = Number(round.harnessRetries ?? round.execution?.harnessRetries) || 0;
  const suffix = harnessRetries > 0 ? `-h${harnessRetries}` : "";
  return `r${round.roundNumber}-a${round.localAttempts}-c${round.ciRetries}${suffix}`;
}

/**
 * Describe whether a goal is parked in `harness_blocked` (quota / rate limit /
 * infrastructure interruption) and when the next attempt is due. Pure: callers
 * pass the already-loaded goal + rounds. `waiting` is true only for an active
 * goal whose open round carries a harnessBlocked record; paused/completed goals
 * report the reason instead so `goal continue` never bypasses a pause.
 */
export function harnessWaitInfo(goal, rounds = [], { now = Date.now() } = {}) {
  if (!goal) return null;
  const ms = typeof now === "function" ? Number(now()) : Number(now);
  const open = openRoundOf(Array.isArray(rounds) ? rounds : []);
  if (!open) {
    // A paused goal has no open round (the paused round is not open), so the
    // bare `no_open_round` reason used to send `goal continue` callers to
    // `goal drive`, which is a no-op on a paused goal. Name the real state.
    const goalStatus = goal.status ?? null;
    return {
      waiting: false,
      goalStatus,
      pauseReason: goal.pauseReason ?? null,
      reason: goalStatus === "paused" ? "goal_paused" : goalStatus === "completed" ? "goal_completed" : "no_open_round",
      roundId: null,
    };
  }
  const blocked = open.harnessBlocked ?? open.execution?.harnessBlocked ?? null;
  if (!blocked) {
    return { waiting: false, goalStatus: goal.status ?? null, reason: "no_harness_block", roundId: open.roundId };
  }
  const atMs = Date.parse(blocked.at ?? "");
  const retryAfterRaw = Number(blocked.retryAfterMs);
  const retryAfterMs = Number.isFinite(retryAfterRaw) && retryAfterRaw >= 0 ? Math.floor(retryAfterRaw) : null;
  const retryAtMs = Number.isFinite(atMs) ? atMs + (retryAfterMs ?? 0) : null;
  const retryable = blocked.retryable !== false;
  const active = goal.status === "active";
  return {
    waiting: active,
    goalStatus: goal.status ?? null,
    pauseReason: goal.pauseReason ?? null,
    reason: active ? "waiting_harness" : `goal_${goal.status ?? "unknown"}`,
    roundId: open.roundId,
    roundNumber: open.roundNumber,
    failureClass: blocked.failureClass ?? null,
    failureReason: blocked.reason ?? null,
    retryable,
    retryAfterMs,
    retryAtMs,
    retryAt: retryAtMs != null ? new Date(retryAtMs).toISOString() : null,
    remainingMs: retryAtMs != null ? Math.max(0, retryAtMs - ms) : 0,
    harnessRetries: Number(open.harnessRetries ?? open.execution?.harnessRetries) || 0,
    nextTaskId: goalRoundWorkTaskId(goal.goalId, open),
  };
}

/** Prompt for one work round: focused on the current candidate + real history. */
export function buildGoalRoundPrompt({ goal, round, narrativeContext = null }) {
  const contract = goal.contract ?? {};
  const candidate = round.candidate ?? (contract.candidates ?? []).find((c) => c.id === round.candidateId) ?? {};
  const lines = [];
  lines.push(`你是 FACET Goal Loop 第 ${round.roundNumber} 轮的执行者。只推进下面这个候选缺口，不要扩展目标范围。`);
  lines.push("");
  lines.push(`目标：${contract.title}`);
  lines.push(`目标说明：${contract.objective}`);
  if (Array.isArray(contract.definitionOfDone) && contract.definitionOfDone.length) {
    lines.push("完成定义：");
    for (const item of contract.definitionOfDone) lines.push(`- ${item}`);
  }
  if (Array.isArray(contract.nonGoals) && contract.nonGoals.length) {
    lines.push("非目标（禁止顺手做）：");
    for (const item of contract.nonGoals) lines.push(`- ${item}`);
  }
  const artifactReqs = Array.isArray(contract.artifacts) ? contract.artifacts : [];
  if (artifactReqs.length) {
    lines.push("");
    lines.push("本轮产出物要求（Artifact Ledger，一等成果）：");
    for (const req of artifactReqs) {
      const statusLabel = req.requiredStatus === "published" ? "published（必须通过评审并发布）" : req.requiredStatus;
      lines.push(`- [ ] ${req.id}${req.title ? ` · ${req.title}` : ""}：要求状态 ${statusLabel}${req.requireFresh ? "，文件必须新鲜一致" : ""}${req.minRevision > 1 ? `，revision >= ${req.minRevision}` : ""}`);
      if (req.description) lines.push(`      说明：${req.description}`);
      if (req.path) lines.push(`      文件：${req.path}（相对仓库根目录；必须真实写入/更新）`);
    }
    lines.push("产出物规则：");
    lines.push("- 产出物必须写到要求的文件并由控制面自动登记；没有声明 path 的产出物用 `facet artifact register` 登记。");
    lines.push("- 登记只表示提交评审（in_review），不要伪造评审、通过、发布或新鲜度；评审意见必须逐条修复并形成新的 revision。");
  }
  lines.push("");
  lines.push(`候选：${candidate.title ?? round.candidateId}（${candidate.id ?? round.candidateId}）`);
  if (Array.isArray(candidate.evidence) && candidate.evidence.length) {
    lines.push("证据：");
    for (const item of candidate.evidence) lines.push(`- ${item}`);
  }
  if (Array.isArray(candidate.scope) && candidate.scope.length) {
    lines.push(`允许改动范围（建议）：${candidate.scope.join(", ")}`);
  }
  lines.push("");
  lines.push(`本轮进度：round ${round.roundNumber}，本地尝试 ${round.localAttempts}/${contract.budget?.maxLocalAttemptsPerRound ?? "?"}，CI 重试 ${round.ciRetries}/${contract.budget?.maxCiRetriesPerRound ?? "?"}。`);
  const history = Array.isArray(round.events) ? round.events.slice(-8) : [];
  if (history.length) {
    lines.push("此前事件：");
    for (const ev of history) lines.push(`- [${ev.type}] ${ev.note ?? ev.reason ?? ""}`.trim());
  }
  const ciRedSeen = history.some((ev) => ev?.type === "ci_red");
  if (ciRedSeen) lines.push("注意：上一轮 CI 已红，请先修复 CI 暴露的根因再验证。");
  const harnessBlockedSeen = history.some((ev) => ev?.type === "harness_blocked");
  if (harnessBlockedSeen) {
    lines.push("注意：上一轮因额度/限流/基础设施中断（不是任务失败），请基于同一会话上下文继续未完成的改动，不要从头重做。");
  }
  lines.push("");
  lines.push("要求：");
  lines.push("- 在本地完成当前候选的改动，并运行必要的本地验证；可以在本地多迭代几轮，直到你自己确认通过。");
  lines.push("- 禁止通过删除/跳过/放宽测试或验收条件来变绿；报告真实命令与真实输出。");
  lines.push("- 不要自行推进 Goal Loop 状态、CI 状态或归档；控制面会根据独立验证结果决定下一步。");
  lines.push("- 如果受环境阻塞，请明确写出缺什么、解除条件是什么，不要假装完成。");
  lines.push("- 结构化收尾约定（仅自评辅助，最终仍由独立验证/CI/产出物门禁判定）：在最终回复最后单独输出两行：");
  lines.push("  RESULT: done | blocked | incomplete | failed");
  lines.push("  REASON: <一句话原因；blocked/incomplete/failed 必须填写>");
  lines.push("  done=你确认当前候选已完成；incomplete/failed=还没做好需要下一轮继续；blocked=缺少外部条件或需要人工决策（控制面会暂停 goal）。");
  const ctxPack = narrativeContext?.schema === "work-narrative-context/1"
    ? narrativeContext
    : buildGoalRoundContext({ goal, round, role: "worker" });
  const ref = contextPackRef(ctxPack);
  if (ref) {
    lines.push("");
    lines.push("## 叙事上下文包引用");
    lines.push(`- narrativeId：${ref.narrativeId}`);
    lines.push(`- contextPackVersion：${ref.contextPackVersion}`);
    lines.push(`- sourceWatermark：${ref.sourceWatermark}`);
    if (ref.objective) lines.push(`- 目标：${ref.objective}`);
    if (ref.stage) lines.push(`- 阶段：${ref.stage}`);
    if (ref.nextActions?.length) lines.push(`- 下一步：${ref.nextActions.join("；")}`);
    if (ref.decisions?.length) lines.push(`- 已决事项：${ref.decisions.join("；")}`);
    if (ref.evidenceEventIds?.length) lines.push(`- 证据事件：${ref.evidenceEventIds.slice(0, 12).map((id) => `[ev:${id}]`).join(" ")}`);
    lines.push(`- 完整上下文：\`facet narrative context --id ${ref.narrativeId} --role worker --token-budget ${ref.tokenBudget} --format md\``);
    lines.push("- 写回要求：把本轮进展与验证证据写回同一叙事与工作账本，不要另起叙事；不要向用户重复询问上下文中已有答案的背景。");
  }
  return lines.join("\n");
}

/** Assemble a capability-set/1 snapshot focused on the goal + current candidate. */
export function buildGoalCapabilitySet({ goal, round, config, env = process.env }) {
  if (!config?.packsDir || !config.packsDirExists) {
    return { capabilitySet: null, note: "packs_dir_missing" };
  }
  const contract = goal.contract ?? {};
  const candidate = round.candidate ?? (contract.candidates ?? []).find((c) => c.id === round.candidateId) ?? {};
  const goalText = [
    contract.title,
    contract.objective,
    candidate.title,
    ...(Array.isArray(candidate.evidence) ? candidate.evidence : []),
  ].filter(Boolean).join(" ");
  try {
    const catalog = catalogFromPacksDir(config.packsDir);
    if (!Array.isArray(catalog.atoms) || catalog.atoms.length === 0) {
      return { capabilitySet: null, note: "packs_catalog_empty" };
    }
    const { capabilitySet, registry, adm } = resolveAssembly({
      goal: goalText,
      role: config.role ?? null,
      catalog: catalog.atoms,
      permissions: [],
      budget: { maxTokens: config.maxTokens ?? DEFAULT_GOAL_CAPABILITY_TOKENS },
      env,
    });
    return { capabilitySet, registry, adm, catalogAtoms: catalog.atoms, note: null };
  } catch (err) {
    return { capabilitySet: null, note: `capability_set_error: ${err?.message ?? String(err)}` };
  }
}

/** Build (and validate) the run-card/1 for one goal round. */
export function buildGoalRoundWorkCard({ goal, round, config, now: _now = Date.now(), capabilitySet = undefined }) {
  const contract = goal.contract ?? {};
  const taskId = goalRoundWorkTaskId(goal.goalId, round);
  const executionKey = goalRoundExecutionKey(round);
  const candidate = round.candidate ?? (goal.contract?.candidates ?? []).find((c) => c.id === round.candidateId) ?? {};
  const domain = nonEmpty(round?.execution?.domain) ?? nonEmpty(round?.domain) ?? nonEmpty(candidate.domain) ?? nonEmpty(config.domain);
  let cap = capabilitySet;
  let capNote = null;
  if (cap === undefined) {
    const built = buildGoalCapabilitySet({ goal, round, config });
    cap = built.capabilitySet;
    capNote = built.note;
  }
  const narrativePack = buildGoalRoundContext({
    goal,
    round,
    role: config.role ?? "worker",
    tokenBudget: config.contextTokenBudget ?? DEFAULT_CONTEXT_TOKEN_BUDGET,
  });
  const narrativeRef = contextPackRef(narrativePack);
  const prompt = buildGoalRoundPrompt({ goal, round, narrativeContext: narrativePack });
  const requires = { kinds: ["harness"] };
  if (config.workerCapabilities.length) requires.capabilities = [...config.workerCapabilities];
  if (config.project) requires.project = config.project;
  if (domain) {
    // Virtual seat: card carries the domain only. No round-robin node pin, so
    // changing the domain owner in the shared ledger affects this card on its
    // next claim. An explicit single-node pin (--node / execution.node) still
    // rides along as the hard override.
    requires.domain = domain;
    if (config.node) requires.node = config.node;
  } else {
    const roundNode = goalRoundNode(config, round);
    if (roundNode) requires.node = roundNode;
  }
  const sessionKey = `goal:${goal.goalId}`;
  // Persistent capability layer + (memory resolved at session open) → one
  // ephemeral runtime assembly carried on the card. The card snapshot is
  // deterministic for a given round; the work session rebuilds it with the
  // live memory pack and records the assembly digest with the evidence.
  const runtimeAssembly = cap
    ? buildRuntimeAssembly({
        goal: cap.goal,
        role: cap.role ?? config.role ?? null,
        capabilitySet: cap,
        session: { key: sessionKey, maxAttempts: 7 },
        taskId,
        changeId: round.changeId ?? candidate.changeId ?? null,
        sandbox: {},
      })
    : null;
  const card = {
    schema: "run-card/1",
    id: taskId,
    title: `Goal ${goal.goalId} · r${round.roundNumber} · ${candidate.title ?? candidate.id ?? round.candidateId}`.slice(0, 180),
    input: {
      prompt,
      // A project-routed card runs in the node's own project workspace
      // (FACET_WORK_PROJECTS); embedding the central Mac repo path would
      // override that mapping and point the remote harness at a nonexistent
      // POSIX path. Local (non-project) goals keep the explicit repo cwd.
      ...(config.project ? {} : { cwd: config.repo }),
      // One goal = one continuing ACP conversation. A new work task in a later
      // round (or after a restart) reattaches to the same agent-side session
      // via the stable session key instead of re-explaining everything.
      sessionKey,
      harnessRetry: config.harnessRetry ?? { maxAttempts: 7, baseDelayMs: 1000, maxDelayMs: 30000 },
      ...(narrativeRef ? { narrativeContext: { ...narrativeRef, pack: narrativePack } } : {}),
      ...(runtimeAssembly ? { runtimeAssembly } : {}),
      goalLoop: {
        schema: GOAL_WORK_ADAPTER_SCHEMA,
        goalId: goal.goalId,
        roundId: round.roundId,
        roundNumber: round.roundNumber,
        candidateId: candidate.id ?? round.candidateId,
        executionKey,
        taskId,
        ...(domain ? { domain } : {}),
        repo: config.repo,
        localAttempts: round.localAttempts,
        ciRetries: round.ciRetries,
        ...(Array.isArray(contract.artifacts) && contract.artifacts.length
          ? {
              artifactRequirements: contract.artifacts.map((req) => ({
                id: req.id,
                requiredStatus: req.requiredStatus,
                requireFresh: req.requireFresh,
                ...(req.path ? { path: req.path } : {}),
              })),
            }
          : {}),
        ...(capNote ? { capabilitySetNote: capNote } : {}),
      },
    },
    requires,
    acceptance: [{ id: "session-normal-end", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: config.deadlineSeconds },
    allowed_harnesses: [...config.allowedHarnesses],
    space: config.space,
    // One-shot with NO cadence: a card without a cadence is due the moment it is
    // accepted and "owns exactly one window", so it can never be *missed*. Do not
    // schedule it with `at: now + N` — the declaration itself takes ~1-2s
    // (validation + PG writes), so a 1s-ahead instant is already in the past when
    // the store stamps `createdAt`, and the kernel honestly settles the newborn
    // card `not_executed / expired`. The round then reads that as a failed
    // attempt, burns a logical attempt and can park the goal without anything
    // ever having run (observed: cadenceAt 21:31:18.078Z < createdAt 21:31:18.754Z).
    ...(cap ? { capabilitySet: cap } : {}),
  };
  return validateRunCard(card);
}

/** Run one shell verification command in the repo; never throws on non-zero exit. */
export function runShellCommand(command, { cwd = process.cwd(), timeoutMs = DEFAULT_GOAL_COMMAND_TIMEOUT_MS, env = process.env } = {}) {
  const started = Date.now();
  const res = spawnSync(String(command), {
    shell: true,
    cwd,
    env,
    timeout: timeoutMs,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    killSignal: "SIGKILL",
  });
  const exitCode = typeof res.status === "number" ? res.status : null;
  const timedOut = res.error?.code === "ETIMEDOUT";
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  return {
    ok: !res.error && exitCode === 0,
    exitCode,
    signal: res.signal ?? null,
    timedOut,
    error: res.error ? String(res.error.message ?? res.error) : null,
    outputTail: truncate(output, 2000),
    durationMs: Date.now() - started,
  };
}

async function loadQuarantineDetails(store, nowMs) {
  // Node id -> the moment it is allowed back (a Map, not a Set: when every host
  // in a pool is parked the scheduler has to choose the one that heals first),
  // plus why it was parked, so a deferred pass can say which wall it waits on.
  const until = new Map();
  const reason = new Map();
  if (!store || typeof store.listNodeQuarantines !== "function") return { until, reason };
  try {
    const rows = await store.listNodeQuarantines({ now: nowMs });
    for (const row of rows ?? []) {
      if (!row?.nodeId) continue;
      until.set(String(row.nodeId), Number(row.quarantinedUntil ?? Infinity));
      if (row.reason) reason.set(String(row.nodeId), String(row.reason));
    }
  } catch {
    // A ledger hiccup must not block scheduling; an empty map just means the
    // rotation behaves as if every node were healthy.
  }
  return { until, reason };
}

/**
 * Node liveness straight from the work ledger's registry (the same rows
 * `facet work nodes` prints). A host whose heartbeat is stale is offline: a
 * card armed for it sits pending until it comes back, so the scheduler has to
 * say so instead of arming. Returns null when the engine cannot tell (no
 * `nodes()` or no rows at all) — a host we cannot judge is never called down.
 */
function loadNodeLiveness(workEngine, nowMs) {
  try {
    if (!workEngine || typeof workEngine.nodes !== "function") return null;
    const list = workEngine.nodes({ now: nowMs });
    if (!Array.isArray(list) || list.length === 0) return null;
    const live = new Map();
    for (const entry of list) {
      const id = nonEmpty(entry?.nodeId) ? entry.nodeId.trim() : "";
      if (!id) continue;
      live.set(id, entry.status === "online" ? "online" : "stale");
    }
    return live.size > 0 ? live : null;
  } catch {
    return null;
  }
}

/**
 * Drive a goal forward as far as durable state + independent verification
 * allow in one pass. The process is resumable/idempotent: every step derives
 * from stored round/execution/work state, and verification results are
 * persisted before their round event so a crash in between replays the event
 * instead of re-running the command.
 */
export async function driveGoal({
  store,
  goalId,
  workEngine = null,
  repoRoot = process.cwd(),
  flags = {},
  scan = false,
  scanOptions = {},
  dispatch = true,
  runCi = true,
  env = process.env,
  now = Date.now,
  maxSteps = 12,
  runCommand = runShellCommand,
  fetchImpl = globalThis.fetch,
  deployWait = undefined,
  deployPollMs = 1000,
  artifactStore = null,
  artifactTenant = null,
  autoExecute = false,
  driveContext = null,
  // An explicit operator `--force` is the only thing that may jump a scheduled
  // harness wait: the wait is a plan, and only a human override breaks a plan.
  ignoreHarnessWait = false,
} = {}) {
  const clock = typeof now === "function" ? now : () => now;
  const nowIso = () => iso(nowMsOf(clock));
  const actions = [];
  const record = (entry) => { actions.push(entry); return entry; };

  let goal = await store.getGoal(goalId);
  if (!goal) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${goalId}`, { goalId });
  const config = resolveGoalWorkConfig({ goal, repoRoot, flags, env });
  const effectiveArtifactTenant = nonEmpty(artifactTenant) ?? config.artifactTenant;
  const hasDeclaredArtifacts = () => (goal?.contract?.artifacts?.length ?? 0) > 0;
  const loadGateFor = (targetGoal) => loadArtifactGate({
    goal: targetGoal,
    artifactStore,
    tenantId: effectiveArtifactTenant,
    baseDir: config.repo,
    now: nowMsOf(clock),
  });
  async function refreshArtifactGaps(reason) {
    if (!artifactStore || !hasDeclaredArtifacts()) return { added: 0 };
    const gate = await loadGateFor(goal);
    const existingIds = new Set((goal.contract?.candidates ?? []).map((c) => c.id));
    const fresh = (gate?.gaps ?? []).filter((c) => c && !existingIds.has(c.id));
    if (fresh.length === 0) return { added: 0, gate };
    const updated = await addGoalCandidates({
      store,
      goalId,
      candidates: fresh,
      now: nowMsOf(clock),
      artifactStore,
      artifactTenant: effectiveArtifactTenant,
      baseDir: config.repo,
    });
    goal = await store.getGoal(goalId);
    record({
      action: "artifact_scan",
      reason,
      added: fresh.length,
      candidateIds: fresh.map((c) => c.id),
      gate: { ok: Boolean(gate.ok), declared: gate.declared, satisfied: gate.satisfied, actionable: gate.actionable },
    });
    return { added: fresh.length, gate: updated?.artifactGate ?? gate };
  }

  if (scan) {
    const existing = new Set((goal.contract?.candidates ?? []).map((c) => c.id));
    const gaps = scanRepoGaps({
      repoRoot: config.repo,
      blueprint: scanOptions.blueprint ?? null,
      domain: scanOptions.domain ?? null,
      includeChanges: scanOptions.changes ?? null,
      scanBlueprints: scanOptions.scanBlueprints ?? true,
      scanChanges: scanOptions.scanChanges ?? true,
      excludeIds: [...existing],
      limit: scanOptions.limit ?? 20,
    });
    let added = 0;
    if (gaps.candidates.length > 0) {
      await addGoalCandidates({ store, goalId, candidates: gaps.candidates, now: nowMsOf(clock) });
      added = gaps.candidates.length;
      goal = await store.getGoal(goalId);
    }
    record({ action: "scan", added, stats: gaps.stats, candidateIds: gaps.candidates.map((c) => c.id) });
  }
  await refreshArtifactGaps("startup");

  async function mergeExecution(round, patch) {
    const current = round.execution ?? {};
    let changed = false;
    const merged = { ...current };
    for (const [key, value] of Object.entries(patch)) {
      if (JSON.stringify(current[key]) !== JSON.stringify(value)) {
        merged[key] = value;
        changed = true;
      }
    }
    if (!changed) return round;
    const saved = await patchRoundExecution({ store, goalId, roundId: round.roundId, execution: merged, now: nowMsOf(clock) });
    return saved.round;
  }

  let open = null;
  let steps = 0;
  // Rounds that have already parked in this pass (task still running). They are
  // skipped so the pass can push other parallel rounds forward; the pass ends
  // when every open round has parked.
  const waitedRounds = new Set();
  // Node health ledger: hosts quarantined after a harness-level failure are
  // skipped when picking a machine for a new round. Loaded once per pass; a
  // failover during this pass adds to the set immediately.
  const quarantineInfo = await loadQuarantineDetails(store, nowMsOf(clock));
  const quarantinedNodes = quarantineInfo.until;
  // Node liveness: a host whose work-ledger heartbeat is stale is offline. It
  // is not "healthy" for slot capacity and arming a card for it only parks the
  // round in `waiting_work` until the machine comes back (or never does).
  const nodeLiveness = loadNodeLiveness(workEngine, nowMsOf(clock));
  const isHostOffline = (node) => Boolean(node) && nodeLiveness != null && nodeLiveness.get(node) === "stale";
  // Every pool host we cannot currently put a round on: parked OR offline.
  const offlineNodes = new Set();
  if (nodeLiveness) for (const [n, status] of nodeLiveness) if (status !== "online") offlineNodes.add(n);
  const unplaceableNodes = new Set([...quarantinedNodes.keys(), ...offlineNodes]);
  // A pool of N machines can carry at most N concurrent rounds; each round must
  // land on a distinct machine or the "parallel" slot buys nothing. A
  // quarantined or offline host does not count toward capacity.
  const healthyNodes = config.nodes.length > 0 ? config.nodes.filter((n) => !quarantinedNodes.has(n) && !isHostOffline(n)) : [];
  const capacityNodes = config.nodes.length > 0 ? (healthyNodes.length > 0 ? healthyNodes.length : config.nodes.length) : (config.node ? 1 : config.maxParallel);
  const maxParallelRounds = Math.max(1, Math.min(config.maxParallel, capacityNodes));
  const PROGRESS_ACTIONS = new Set(["round_event", "start_round", "declare_work", "verify_local", "verify_ci", "scan"]);
  while (steps < maxSteps) {
    steps += 1;
    let view = await getGoalView({
      store,
      goalId,
      now: nowMsOf(clock),
      artifactStore,
      artifactTenant: effectiveArtifactTenant,
      baseDir: config.repo,
    });
    goal = view.goal;
    if (goal.status !== "active") break;
    // A parallel goal can have several rounds in flight; each pass advances the
    // first one that has not already parked in this pass, so all of them make
    // progress instead of the oldest round starving the rest.
    let openRounds = openRoundsOf(view.rounds);
    open = openRounds.find((r) => !waitedRounds.has(r.roundId)) ?? null;
    // Which machine owns this round is a first-class fact of the round, not just
    // of the work card: without it `goal status` cannot say "r2 ran on
    // win-xinru2-acp". Backfill legacy rounds that opened before this field.
    if (open && !nonEmpty(open.execution?.node)) {
      const roundNode = goalRoundNode(config, open, quarantinedNodes);
      if (roundNode) open = await mergeExecution(open, { node: roundNode });
    }

    // Every open round has parked: fill the remaining parallel slots (a free
    // machine should not sit idle while another candidate is still unclaimed).
    if (!open && openRounds.length < maxParallelRounds) {
      if (openRounds.length === 0) {
        await refreshArtifactGaps("pre_tick");
        view = await getGoalView({
          store,
          goalId,
          now: nowMsOf(clock),
          artifactStore,
          artifactTenant: effectiveArtifactTenant,
          baseDir: config.repo,
        });
        goal = view.goal;
        if (goal.status !== "active") break;
        openRounds = openRoundsOf(view.rounds);
        open = openRounds.find((r) => !waitedRounds.has(r.roundId)) ?? null;
      }
    }

    if (!open && openRounds.length >= maxParallelRounds) break;

    // A pool whose hosts are ALL parked has nowhere to put a round. Starting
    // one anyway would either sit pending for days or - worse - be claimed by
    // the online-but-parked node on its next tick and burn another ACP attempt
    // against the very account the park exists to protect. Wait for the host
    // that heals first instead, and say so with the exact instant.
    if (!open && config.nodes.length > 0) {
      const healthyNow = config.nodes.filter((n) => !quarantinedNodes.has(n) && !isHostOffline(n));
      if (healthyNow.length === 0) {
        const healsAtMs = (n) => {
          const v = Number(quarantinedNodes.get(n));
          return Number.isFinite(v) ? v : Infinity;
        };
        const earliest = [...config.nodes].sort((a, b) => healsAtMs(a) - healsAtMs(b))[0];
        const untilMs = healsAtMs(earliest);
        const nodeRows = config.nodes.map((n) => ({
          node: n,
          nodeStatus: nodeLiveness?.get(n) ?? "unknown",
          quarantinedUntil: Number.isFinite(healsAtMs(n)) ? new Date(healsAtMs(n)).toISOString() : null,
          reason: quarantineInfo.reason.get(n) ?? null,
        }));
        if (config.nodes.some((n) => isHostOffline(n))) {
          // At least one host is simply not there (heartbeat stale): a park has
          // a date, an offline machine has none. Say which wall we wait on.
          record({
            action: "waiting_all_hosts_offline",
            deferred: true,
            nodes: nodeRows,
            nextNode: Number.isFinite(untilMs) ? earliest ?? null : null,
            retryAt: Number.isFinite(untilMs) ? new Date(untilMs).toISOString() : null,
            retryAfterMs: Number.isFinite(untilMs) ? Math.max(0, Math.floor(untilMs - nowMsOf(clock))) : null,
            note: "every host in the pool is parked or offline (heartbeat stale); not starting a round until one is back",
          });
        } else {
          record({
            action: "waiting_all_hosts_parked",
            deferred: true,
            nodes: nodeRows,
            nextNode: earliest ?? null,
            retryAt: Number.isFinite(untilMs) ? new Date(untilMs).toISOString() : null,
            retryAfterMs: Number.isFinite(untilMs) ? Math.max(0, Math.floor(untilMs - nowMsOf(clock))) : null,
            note: "every host in the pool is parked; not starting a round until the earliest park heals",
          });
        }
        break;
      }
    }

    if (!open) {
      const tick = await tickGoal({
        store,
        goalId,
        now: nowMsOf(clock),
        artifactStore,
        artifactTenant: effectiveArtifactTenant,
        baseDir: config.repo,
      });
      if (tick.action === "start_round") {
        record({
          action: "start_round",
          roundId: tick.round.roundId,
          roundNumber: tick.round.roundNumber,
          candidateId: tick.round.candidate.id,
          score: tick.score,
        });
        open = tick.round;
        goal = tick.goal;
        const startedNode = goalRoundNode(config, open, quarantinedNodes);
        if (startedNode) open = await mergeExecution(open, { node: startedNode });
      } else if (tick.action === "wait_round" && tick.round) {
        goal = tick.goal;
        if (waitedRounds.has(tick.round.roundId)) {
          record({
            action: "waiting_parallel_slots",
            reason: tick.reason === "scope_conflict" ? "scope_conflict" : "all_open_rounds_waiting",
            ...(Array.isArray(tick.scopeBlocked) && tick.scopeBlocked.length > 0 ? { scopeBlocked: tick.scopeBlocked } : {}),
            openRounds: openRoundsOf(view.rounds).map((r) => ({ roundId: r.roundId, roundNumber: r.roundNumber, node: r.execution?.node ?? null })),
          });
          break;
        }
        open = tick.round;
      } else if (tick.action === "wait_artifacts") {
        record({
          action: "awaiting_artifacts",
          reason: tick.reason ?? "awaiting_artifacts_review",
          artifactGate: tick.artifactGate ? { ok: tick.artifactGate.ok, declared: tick.artifactGate.declared, satisfied: tick.artifactGate.satisfied, waiting: tick.artifactGate.waiting, waitingReason: tick.artifactGate.waitingReason } : null,
        });
        break;
      } else {
        record({
          action: tick.action,
          reason: tick.reason ?? tick.goal?.pauseReason ?? null,
          ...(tick.decision ? { decision: tick.decision } : {}),
        });
        break;
      }
    }
    if (!open) break;

    // A harness block is a *scheduled* wait, not a hint. The next attempt id is
    // derived from harnessRetries, so a pass that ignores the block immediately
    // declares a fresh card and reboots the harness — on a host that just said
    // "quota resets on 2027-01-06" that is one empty ACP boot per poll, dozens of
    // them before anyone notices. Honour retryAfterMs here: park this round for
    // the wait (visible as `waiting_harness` with `deferred:true`) and let the
    // rest of the pass move other rounds; the block is cleared by the next real
    // attempt (local_green / local_attempt_failed drop it) so nothing sticks.
    const waitOnBlock = open.harnessBlocked ?? open.execution?.harnessBlocked ?? null;
    // A round that already failed over to another machine is no longer waiting
    // on the blocked host: the stamp lets the wait apply only where it belongs.
    const blockedHost = nonEmpty(waitOnBlock?.node) ? waitOnBlock.node.trim() : null;
    const roundHost = nonEmpty(open.execution?.node) ? open.execution.node.trim() : null;
    const waitStillOurs = !blockedHost || !roundHost || blockedHost === roundHost;
    if (waitOnBlock && waitOnBlock.retryable !== false && waitStillOurs && !ignoreHarnessWait) {
      const blockedAtMs = Date.parse(waitOnBlock.at ?? "");
      const blockedWaitMs = Number(waitOnBlock.retryAfterMs);
      const blockedDueAt = Number.isFinite(blockedAtMs) && Number.isFinite(blockedWaitMs)
        ? blockedAtMs + Math.max(0, blockedWaitMs)
        : null;
      if (blockedDueAt != null && blockedDueAt > nowMsOf(clock)) {
        waitedRounds.add(open.roundId);
        record({
          action: "waiting_harness",
          roundId: open.roundId,
          roundNumber: open.roundNumber,
          failureClass: waitOnBlock.failureClass ?? null,
          failureReason: waitOnBlock.reason ?? null,
          retryable: true,
          retryAfterMs: Math.max(0, Math.floor(blockedWaitMs)),
          retryAt: new Date(blockedDueAt).toISOString(),
          harnessRetries: Number(open.harnessRetries ?? open.execution?.harnessRetries) || 0,
          deferred: true,
          note: "harness wait not yet due; not re-arming this round",
        });
        continue;
      }
    }

    // Persist the invocation context (repo / harness lane / packs dir / flag
    // overrides) on the round so a later `goal continue` or scheduler sweep can
    // reconstruct the same execution environment after the original process
    // exited. Values already recorded are kept; newer non-empty values win.
    if (driveContext && typeof driveContext === "object" && Object.keys(driveContext).length > 0) {
      const prevContext = open.execution?.driveContext ?? {};
      const cleaned = {};
      for (const [key, value] of Object.entries(driveContext)) {
        if (value !== undefined && value !== null && value !== "") cleaned[key] = value;
      }
      const nextContext = { ...prevContext, ...cleaned };
      if (JSON.stringify(nextContext) !== JSON.stringify(prevContext)) {
        open = await mergeExecution(open, { driveContext: nextContext });
      }
    }

    // The deterministic round task id can be squatted by a leftover card from an
    // earlier run of the same goal name (the work store never overwrites ids).
    // Resolve the id this round actually owns, and say so in the drive record.
    const resolvedTask = workEngine ? resolveGoalRoundWorkTaskId(workEngine, goalId, open) : { taskId: goalRoundWorkTaskId(goalId, open), task: null, baseTaskId: goalRoundWorkTaskId(goalId, open), shifted: 0, reason: "no_engine" };
    const taskId = resolvedTask.taskId;
    const executionKey = goalRoundExecutionKey(open);
    const execution = open.execution ?? {};
    if (resolvedTask.shifted > 0 || resolvedTask.exhausted) {
      record({
        action: "round_task_id_resolved",
        taskId,
        baseTaskId: resolvedTask.baseTaskId,
        roundId: open.roundId,
        shifted: resolvedTask.shifted,
        reason: resolvedTask.reason,
        ...(resolvedTask.exhausted ? { exhausted: true } : {}),
      });
    }

    // ── CI pending: the work task ended and local verification passed ──────
    if (open.status === "ci_pending") {
      const task = resolvedTask.task ?? (workEngine ? workEngine.get(taskId, { now: nowMsOf(clock) }) : null);
      open = await mergeExecution(open, {
        workTaskId: taskId,
        executionKey,
        workSpace: config.space,
        ...(task ? { workState: task.state, workStateReason: task.stateReason ?? null } : {}),
      });
      if (!runCi) {
        record({ action: "awaiting_ci", taskId, roundId: open.roundId, reason: "ci_disabled" });
        break;
      }
      if (!config.verification.ciCommand) {
        record({ action: "awaiting_ci", taskId, roundId: open.roundId, reason: "no_ci_command" });
        break;
      }
      let ciResult = execution.ciVerify;
      const reusable = ciResult && ciResult.taskId === taskId && (ciResult.status === "green" || ciResult.status === "failed");
      if (!reusable) {
        const headSha = readRepoHeadSha(config.repo);
        const raw = await runCommand(config.verification.ciCommand, {
          cwd: config.repo,
          timeoutMs: config.verification.timeoutMs,
        });
        ciResult = {
          taskId,
          ...(headSha ? { headSha } : {}),
          command: config.verification.ciCommand,
          status: raw?.ok ? "green" : "failed",
          ok: Boolean(raw?.ok),
          exitCode: Number.isFinite(Number(raw?.exitCode)) ? Number(raw.exitCode) : null,
          signal: raw?.signal ?? null,
          timedOut: Boolean(raw?.timedOut),
          error: raw?.error ?? null,
          outputTail: truncate(raw?.outputTail ?? "", 2000),
          ranAt: nowIso(),
        };
        open = await mergeExecution(open, { ciVerify: ciResult });
        record({
          action: "verify_ci",
          taskId,
          roundId: open.roundId,
          command: config.verification.ciCommand,
          ok: ciResult.ok,
          exitCode: ciResult.exitCode,
          timedOut: ciResult.timedOut,
        });
      }
      const eventType = ciResult.ok ? "ci_green" : "ci_red";
      const note = ciResult.ok
        ? `CI verification passed: ${config.verification.ciCommand}`
        : `CI verification failed (exit ${ciResult.exitCode ?? "?"}${ciResult.timedOut ? ", timeout" : ""}): ${config.verification.ciCommand}`;
      const res = await recordGoalEvent({
        store,
        goalId,
        roundId: open.roundId,
        event: { type: eventType, note, data: { taskId, command: config.verification.ciCommand, exitCode: ciResult.exitCode, timedOut: ciResult.timedOut } },
        now: nowMsOf(clock),
        artifactStore,
        artifactTenant: effectiveArtifactTenant,
        baseDir: config.repo,
      });
      open = res.round;
      goal = res.goal;
      if (eventType === "ci_green") {
        const deliveredNode = nonEmpty(res.round?.execution?.node) ? res.round.execution.node.trim() : "";
        if (deliveredNode && quarantinedNodes.has(deliveredNode) && typeof store.clearNodeQuarantine === "function") {
          await store.clearNodeQuarantine(deliveredNode);
          quarantinedNodes.delete(deliveredNode);
          record({ action: "node_quarantine_cleared", node: deliveredNode, reason: "delivered_green" });
        }
      }
      record({
        action: "round_event",
        eventType,
        roundId: res.round.roundId,
        roundStatus: res.round.status,
        pauseReason: res.round.pauseReason ?? null,
        goalStatus: res.goal.status,
        goalPauseReason: res.goal.pauseReason ?? null,
        ...(res.decision ? { decision: res.decision } : {}),
      });
      continue;
    }

    // ── deploy_pending: CI is green; prove an exact-SHA staging/canary rollout
    if (open.status === "deploy_pending") {
      const deployConfig = goal.contract?.autonomy?.allowDeploy === true ? (config.deployment ?? goal.contract?.deployment ?? null) : null;
      const deployTaskId = nonEmpty(open.execution?.workTaskId) ?? taskId;
      const ciResult = open.execution?.ciVerify ?? null;
      const sha = nonEmpty(ciResult?.headSha) ?? readRepoHeadSha(config.repo);
      let deployResult = open.execution?.deploymentVerify ?? null;
      const reusableDeploy =
        deployResult &&
        deployResult.taskId === deployTaskId &&
        (deployResult.status !== "green" || deployResult.sha === sha);
      if (!deployConfig || !sha) {
        deployResult = {
          schema: "goal-loop-deployment/1",
          environment: deployConfig?.environment ?? null,
          sha: sha ?? null,
          taskId: deployTaskId,
          status: "failed",
          reason: !deployConfig ? "deployment_config_missing" : "head_sha_unavailable",
          error: !deployConfig ? "autonomy.allowDeploy/deployment config missing" : "cannot resolve exact HEAD sha",
          phases: [],
          canary: null,
          rollback: null,
        };
        open = await mergeExecution(open, { deploymentVerify: deployResult });
      } else if (!reusableDeploy) {
        deployResult = await runGoalDeployment({
          deployment: deployConfig,
          sha,
          taskId: deployTaskId,
          goalId,
          roundId: open.roundId,
          candidateId: open.candidateId,
          runCommand,
          fetchImpl,
          env,
          cwd: config.repo,
          wait: deployWait,
          pollMs: deployPollMs,
        });
        open = await mergeExecution(open, { deploymentVerify: deployResult });
        record({
          action: "deploy",
          taskId: deployTaskId,
          roundId: open.roundId,
          sha,
          environment: deployResult.environment,
          status: deployResult.status,
          reason: deployResult.reason ?? null,
          canaryPercent: deployResult.canary?.percent ?? null,
          canaryActive: deployResult.canary?.active ?? false,
          canaryPromoted: deployResult.canary?.promoted ?? false,
          phases: deployResult.phases.map((p) => ({ name: p.name, ok: p.ok, exitCode: p.exitCode, timedOut: p.timedOut })),
          rollback: deployResult.rollback,
          error: deployResult.error ?? null,
        });
      }
      const eventType = deployResult.status === "green" ? "deploy_green" : "deploy_red";
      const canaryText = deployResult.canary?.active
        ? ` + canary ${deployResult.canary.percent}%${deployResult.canary.promoted ? " promoted" : ""}`
        : "";
      const note = deployResult.status === "green"
        ? `L4 deployment green: ${deployResult.environment}${canaryText} sha=${sha}`
        : `L4 deployment failed (${deployResult.reason ?? "unknown"}): ${deployResult.error ?? "no detail"}`;
      const res = await recordGoalEvent({
        store,
        goalId,
        roundId: open.roundId,
        event: {
          type: eventType,
          note,
          data: {
            taskId: deployTaskId,
            sha: sha ?? null,
            environment: deployResult.environment ?? deployConfig?.environment ?? null,
            status: deployResult.status,
            reason: deployResult.reason ?? null,
            canaryPercent: deployResult.canary?.percent ?? null,
            canaryActive: deployResult.canary?.active ?? false,
            canaryPromoted: deployResult.canary?.promoted ?? false,
          },
        },
        now: nowMsOf(clock),
        artifactStore,
        artifactTenant: effectiveArtifactTenant,
        baseDir: config.repo,
      });
      open = res.round;
      goal = res.goal;
      if (eventType === "deploy_green") {
        const deliveredNode = nonEmpty(res.round?.execution?.node) ? res.round.execution.node.trim() : "";
        if (deliveredNode && quarantinedNodes.has(deliveredNode) && typeof store.clearNodeQuarantine === "function") {
          await store.clearNodeQuarantine(deliveredNode);
          quarantinedNodes.delete(deliveredNode);
          record({ action: "node_quarantine_cleared", node: deliveredNode, reason: "deployed_green" });
        }
      }
      record({
        action: "round_event",
        eventType,
        roundId: res.round.roundId,
        roundStatus: res.round.status,
        pauseReason: res.round.pauseReason ?? null,
        goalStatus: res.goal.status,
        goalPauseReason: res.goal.pauseReason ?? null,
        ...(res.decision ? { decision: res.decision } : {}),
      });
      continue;
    }

    // ── local_converging: ensure a work task and translate its outcome ─────
    // The round's own host is parked (pinned goal, or the all-parked fallback
    // chose the host that heals first): arming a card now would hand it to that
    // node's next tick and dial the dead account again. Wait for the park to
    // heal instead of declaring; `--force` (ignoreHarnessWait) still overrides.
    if (roundHost && quarantinedNodes.has(roundHost) && !ignoreHarnessWait) {
      const parkedUntilMs = Number(quarantinedNodes.get(roundHost));
      waitedRounds.add(open.roundId);
      record({
        action: "waiting_node_parked",
        roundId: open.roundId,
        roundNumber: open.roundNumber,
        node: roundHost,
        quarantinedUntil: Number.isFinite(parkedUntilMs) ? new Date(parkedUntilMs).toISOString() : null,
        retryAt: Number.isFinite(parkedUntilMs) ? new Date(parkedUntilMs).toISOString() : null,
        retryAfterMs: Number.isFinite(parkedUntilMs) ? Math.max(0, Math.floor(parkedUntilMs - nowMsOf(clock))) : null,
        quarantineReason: quarantineInfo.reason.get(roundHost) ?? null,
        deferred: true,
        note: "round's host is parked; not arming a card until the park heals",
      });
      continue;
    }
    if (!workEngine) {
      if (!dispatch) {
        record({ action: "awaiting_task", taskId, roundId: open.roundId, executionKey, reason: "dispatch_disabled" });
        break;
      }
      throw new GoalLoopError("GOAL_WORK_ENGINE_REQUIRED", "driveGoal 开启派发时要求提供 workEngine");
    }

    // The host that owns this round is stale in the work ledger (its heartbeat
    // stopped): nothing is going to claim a card pinned to it, and the round
    // would sit in `waiting_work` for as long as the machine stays away. With a
    // pool, move the still-cardless round to an online host before arming;
    // pinned single-host goals wait visibly instead (`--force` still overrides).
    // A round that already has its card is left to the card/lease machinery so
    // a card that is running or recoverable is never cancelled here.
    if (roundHost && isHostOffline(roundHost) && !ignoreHarnessWait && !resolvedTask?.task) {
      const failover = planNodeFailover(config, open, "node_offline", `node ${roundHost} heartbeat stale`, unplaceableNodes);
      if (failover) {
        const foRes = await recordGoalEvent({
          store,
          goalId,
          roundId: open.roundId,
          event: {
            type: "node_failover",
            note: `node ${failover.from} is offline (heartbeat stale); round ${open.roundId} moves to ${failover.node}`,
            data: { fromNode: failover.from, node: failover.node, nodeTried: failover.nodeTried, failures: failover.failures },
          },
          now: nowMsOf(clock),
          artifactStore,
          artifactTenant: effectiveArtifactTenant,
          baseDir: config.repo,
        });
        open = foRes.round;
        goal = foRes.goal;
        record({
          action: "node_failover",
          reason: "node_offline",
          roundId: foRes.round.roundId,
          fromNode: failover.from,
          node: failover.node,
          nodeTried: failover.nodeTried,
          failureClass: "node_offline",
          roundStatus: foRes.round.status,
          goalStatus: foRes.goal.status,
        });
        continue;
      }
      waitedRounds.add(open.roundId);
      record({
        action: "waiting_node_offline",
        roundId: open.roundId,
        roundNumber: open.roundNumber,
        node: roundHost,
        nodeStatus: nodeLiveness?.get(roundHost) ?? null,
        deferred: true,
        note: "round's host has no live heartbeat; not arming a card until it is back",
      });
      continue;
    }

    let task = resolvedTask.task ?? workEngine.get(taskId, { now: nowMsOf(clock) });
    if (!task) {
      if (!dispatch) {
        record({ action: "awaiting_task", taskId, roundId: open.roundId, executionKey, reason: "dispatch_disabled" });
        break;
      }
      const built = buildGoalCapabilitySet({ goal, round: open, config, env });
      const card = buildGoalRoundWorkCard({ goal, round: open, config, now: nowMsOf(clock), capabilitySet: built.capabilitySet });
      task = workEngine.declare(card, { now: nowMsOf(clock) });
      let admDecision = null;
      if (built.capabilitySet && built.registry) {
        try {
          if (Array.isArray(built.catalogAtoms)) {
            archiveCatalogSnapshot({ store: workEngine.store, atoms: built.catalogAtoms, now: nowMsOf(clock) });
          }
          const recorded = recordRuleDecisionForTask({
            store: workEngine.store,
            taskId: task.id,
            snapshot: built.capabilitySet,
            registry: built.registry,
            env,
            now: nowMsOf(clock),
            domain: "coding",
            adm: built.adm ?? null,
          });
          admDecision = summarizeAdmDecision(recorded);
        } catch (err) {
          admDecision = { error: String(err?.message ?? err) };
        }
      }
      let taskPlanEvent = null;
      if (built.capabilitySet && built.registry) {
        try {
          const candidates = buildRuleCandidatesForTask({
            goal: built.capabilitySet.goal,
            atoms: built.catalogAtoms,
            taskId: task.id,
            capabilitySet: built.capabilitySet,
          });
          const planRecorded = appendTaskPlanEvent({
            store: workEngine.store,
            taskId: task.id,
            capabilitySet: built.capabilitySet,
            registry: built.registry,
            source: "tide.sprint",
            domain: "coding",
            now: nowMsOf(clock),
            splitGroup: `task:${task.id}`,
            ...(candidates ? { candidates } : {}),
          });
          taskPlanEvent = summarizeTaskPlanEvent(planRecorded);
        } catch (err) {
          taskPlanEvent = { error: String(err?.message ?? err) };
        }
      }
      record({
        action: "declare_work",
        taskId,
        roundId: open.roundId,
        roundNumber: open.roundNumber,
        executionKey,
        candidateId: open.candidateId,
        state: task?.state ?? null,
        ...(built.capabilitySet ? { capabilitySet: { digest: built.capabilitySet.digest, selected: built.capabilitySet.selected.length, goal: built.capabilitySet.goal } } : {}),
        ...(built.note ? { capabilitySetNote: built.note } : {}),
        ...(admDecision ? { admDecision } : {}),
        ...(taskPlanEvent ? { taskPlanEvent } : {}),
      });
    }

    // Domain routing resolves the machine at claim time, so the round's actual
    // node is learned from the task lease/holder rather than chosen up front.
    const actualNode = nonEmpty(task?.leaseHolder) ?? nonEmpty(task?.lastHolder);
    open = await mergeExecution(open, {
      workTaskId: taskId,
      executionKey,
      workSpace: config.space,
      workState: task?.state ?? null,
      workStateReason: task?.stateReason ?? null,
      declaredAt: execution.workTaskId === taskId && execution.declaredAt ? execution.declaredAt : nowIso(),
      ...(config.domain ? { domain: config.domain } : {}),
      ...(actualNode ? { node: actualNode } : {}),
    });

    // Fast path: drive the freshly declared work task through the engine's
    // executor inline (e.g. Doubao ACP via a persistent goal:<goalId>
    // session) instead of stopping at waiting_work for an external tick.
    // The ACP session key rides the round card, so retries and later rounds
    // reattach to the same conversation; the control plane still judges the
    // outcome from work state + independent local/CI verification.
    if (autoExecute && task && (task.state === "working" || task.state === "leased")) {
      const leaseExpiresAt = task.leaseExpiresAt ? Date.parse(task.leaseExpiresAt) : NaN;
      if (Number.isFinite(leaseExpiresAt) && leaseExpiresAt <= nowMsOf(clock) && typeof workEngine.recoverStale === "function") {
        const recovered = workEngine.recoverStale(nowMsOf(clock));
        record({
          action: "recover_stale_work",
          taskId,
          roundId: open.roundId,
          recovered: Array.isArray(recovered) ? recovered.length : 0,
        });
        task = workEngine.get(taskId, { now: nowMsOf(clock) }) ?? task;
        open = await mergeExecution(open, {
          workState: task?.state ?? null,
          workStateReason: task?.stateReason ?? null,
        });
      }
    }
    if (autoExecute && task?.state === "pending" && typeof workEngine.runNow === "function") {
      let ran = null;
      try {
        ran = await workEngine.runNow(taskId, { now: nowMsOf(clock) });
      } catch (err) {
        record({ action: "execute_work_error", taskId, roundId: open.roundId, error: String(err?.message ?? err) });
      }
      if (ran) {
        record({
          action: "execute_work",
          taskId,
          roundId: open.roundId,
          state: ran.state ?? null,
          ...(ran.executor ? { executor: ran.executor } : {}),
          ...(ran.verdict ? { verdict: ran.verdict } : {}),
          ...(ran.reason ? { reason: ran.reason } : {}),
          ...(ran.ok === false ? { ok: false } : {}),
        });
      }
      task = workEngine.get(taskId, { now: nowMsOf(clock) }) ?? task;
      open = await mergeExecution(open, {
        workState: task?.state ?? null,
        workStateReason: task?.stateReason ?? null,
      });
    }

    // The work kernel re-arms a one-shot card that hit a quota notice
    // (pending + nextAt) instead of settling it: a short cooldown when the
    // notice names no reset time, or the real reset date — `2027-01-06` in the
    // measured win-xinru3 case. The goal loop owns that retry: a quota
    // interruption never consumes a logical attempt, it becomes a
    // `harness_blocked` wait on the same session (-hN task). Cancel the re-armed
    // card so no node work tick runs it a second time, then let the settled
    // failure branch below record the wait (`retryAfterMs` from
    // `failureRetryAt`, so a 5-day reset parks the round until the account is
    // back instead of retrying every 30s).
    //
    // This deliberately sits OUTSIDE the inline `runNow` block: the controller
    // drives in external-tick mode, where the card is executed by the node's
    // own work tick and comes back `pending` between controller passes. Gating
    // the settle on `runNow` left such a round stuck in `local_converging`
    // forever, invisible in `goal status` (measured 2026-12-31, win-xinru3
    // out of quota: 30 consecutive `waiting_work pending` ticks, zero events).
    if (
      task?.state === "pending" &&
      task?.lastRunState === "predicate_failed" &&
      task?.failureClass === "quota_exhausted"
    ) {
      try {
        if (typeof workEngine.cancel === "function") workEngine.cancel(taskId, { now: nowMsOf(clock) });
      } catch { /* best effort: the round-level wait below supersedes the card */ }
      task = { ...task, state: "predicate_failed", nextAt: null };
      open = await mergeExecution(open, {
        workState: "predicate_failed",
        workStateReason: task?.stateReason ?? task?.failureClass ?? null,
      });
    }

    const state = task?.state ?? "missing";
    if (state === "pending" || state === "leased" || state === "working" || state === "produced") {
      record({ action: "waiting_work", taskId, roundId: open.roundId, state });
      // Park this round only: other rounds of a parallel goal keep moving.
      waitedRounds.add(open.roundId);
      continue;
    }

    if (state === "not_executed") {
      const reason = task?.stateReason ?? null;
      if (reason === "no_executor") {
        record({ action: "blocked_no_executor", taskId, roundId: open.roundId, reason });
        break;
      }
      const res = await recordGoalEvent({
        store,
        goalId,
        roundId: open.roundId,
        event: { type: "local_attempt_failed", note: `work task ${taskId} not_executed (${reason ?? "unknown"})`, data: { taskId, state, reason } },
        now: nowMsOf(clock),
        artifactStore,
        artifactTenant: effectiveArtifactTenant,
        baseDir: config.repo,
      });
      open = res.round;
      goal = res.goal;
      record({
        action: "round_event",
        eventType: "local_attempt_failed",
        roundId: res.round.roundId,
        roundStatus: res.round.status,
        goalStatus: res.goal.status,
        goalPauseReason: res.goal.pauseReason ?? null,
        note: `work task not_executed (${reason ?? "unknown"})`,
        ...(res.decision ? { decision: res.decision } : {}),
      });
      continue;
    }

    if (state === "predicate_failed" || state === "abandoned") {
      const failureClass = state === "abandoned" ? "agent_failed" : (task?.failureClass ?? "agent_failed");
      const failureReason = task?.failureReason ?? task?.stateReason ?? null;
      if (state !== "abandoned" && failureClass === "agent_blocked") {
        const btRes = await recordGoalEvent({
          store,
          goalId,
          roundId: open.roundId,
          event: {
            type: "agent_blocked",
            note: failureReason ? `agent declared blocked: ${failureReason}` : `work task ${taskId} declared blocked`,
            data: { taskId, state, failureClass, reason: failureReason },
          },
          now: nowMsOf(clock),
          artifactStore,
          artifactTenant: effectiveArtifactTenant,
          baseDir: config.repo,
        });
        open = btRes.round;
        goal = btRes.goal;
        record({
          action: "round_event",
          eventType: "agent_blocked",
          roundId: btRes.round.roundId,
          roundStatus: btRes.round.status,
          pauseReason: btRes.round.pauseReason ?? null,
          goalStatus: btRes.goal.status,
          goalPauseReason: btRes.goal.pauseReason ?? null,
          note: failureReason ?? "agent_blocked",
          ...(btRes.decision ? { decision: btRes.decision } : {}),
        });
        continue;
      }
      // A session that ends with stopReason "unknown" never did any work: the ACP
      // transport dropped it (observed on Windows nodes as an immediate
      // `agent_failed: stopReason 'unknown' is not a successful end` 13-25s after
      // start). That is a transport hiccup, not a verdict on the candidate, yet a
      // plain agent_failed burns a logical attempt — two in a row exhaust
      // maxLocalAttemptsPerRound and park the goal for a human. Treat it as an
      // infra-level block: same session, localAttempts unchanged, bounded by
      // harnessRetry.maxAttempts.
      const transientHarnessAbort = failureClass === "agent_failed"
        && /stopReason ['"]?unknown['"]? is not a successful end/i.test(failureReason ?? "");
      if (state !== "abandoned" && (["infra_failed", "quota_exhausted", "cancelled"].includes(failureClass) || transientHarnessAbort)) {
        // A quota stop is non-retryable *inside* one harness turn (the account
        // is out until it reopens, so an in-turn loop only burns attempts).
        // At the round level it is a wait, not a verdict: the kernel records
        // `failureRetryAt` when the notice names a reset time, and a plain
        // cooldown otherwise. Without this the goal parks on a `retryable:false`
        // block that never becomes due, so a goal that only hit an exhausted
        // account would sit forever instead of resuming once quota is back.
        const quotaRetryAtMs = failureClass === "quota_exhausted" ? Date.parse(task?.failureRetryAt ?? "") : NaN;
        const retryable = task?.failureRetryable === true || failureClass === "quota_exhausted" || transientHarnessAbort;
        const retryAfterMs = !retryable
          ? null
          : Number.isFinite(quotaRetryAtMs)
            ? Math.max(0, quotaRetryAtMs - nowMsOf(clock))
            : config.harnessCooldownMs;
        const blockClass = transientHarnessAbort ? "infra_failed" : failureClass;
        const nextRoundForId = { ...open, harnessRetries: (Number(open.harnessRetries ?? open.execution?.harnessRetries) || 0) + 1 };
        const nextTaskId = goalRoundWorkTaskId(goalId, nextRoundForId);
        const note = `harness blocked (${blockClass}${failureReason ? `: ${failureReason}` : ""}); same session, localAttempts unchanged`;
        const hbRes = await recordGoalEvent({
          store,
          goalId,
          roundId: open.roundId,
          event: {
            type: "harness_blocked",
            note,
            data: {
              taskId,
              state,
              node: nonEmpty(open.execution?.node) ? open.execution.node.trim() : null,
              failureClass: blockClass,
              reason: failureReason,
              retryable,
              transient: transientHarnessAbort || undefined,
              retryAfterMs,
              workTaskId: taskId,
              nextTaskId,
            },
          },
          now: nowMsOf(clock),
          artifactStore,
          artifactTenant: effectiveArtifactTenant,
          baseDir: config.repo,
        });
        open = hbRes.round;
        goal = hbRes.goal;
        // A quota stop belongs to the ACCOUNT, not to this one round: when the
        // notice names a reset far enough out, park the node itself so other
        // goals stop scheduling onto it and parallel slots shrink to the hosts
        // that can actually work. Reuses the quarantine table, so the same
        // visible surface reports it (`facet goal quarantine --list`,
        // `goal status.nodeQuarantine`) and a later green round on that node
        // clears it. Short cooldowns stay round-local: parking a node for 30s
        // would only make the ledger churn.
        if (
          blockClass === "quota_exhausted" &&
          Number.isFinite(retryAfterMs) &&
          retryAfterMs >= QUOTA_NODE_PARK_MIN_MS &&
          typeof store.quarantineNode === "function"
        ) {
          const parkedNode = hbRes.round.execution?.node ?? null;
          if (parkedNode) {
            const until = nowMsOf(clock) + retryAfterMs;
            await store.quarantineNode({
              nodeId: parkedNode,
              until,
              reason: `quota_exhausted${failureReason ? `: ${failureReason}` : ""}`.slice(0, 300),
              now: nowMsOf(clock),
            });
            quarantinedNodes.set(parkedNode, until);
            record({ action: "node_quarantined", node: parkedNode, until, reason: "quota_exhausted", retryAfterMs });
          }
        }
        record({
          action: "round_event",
          eventType: "harness_blocked",
          roundId: hbRes.round.roundId,
          roundStatus: hbRes.round.status,
          localAttempts: hbRes.round.localAttempts,
          harnessRetries: hbRes.round.harnessRetries ?? null,
          goalStatus: hbRes.goal.status,
          goalPauseReason: hbRes.goal.pauseReason ?? null,
          note,
          ...(hbRes.decision ? { decision: hbRes.decision } : {}),
        });
        record({
          action: "waiting_harness",
          taskId,
          nextTaskId,
          roundId: hbRes.round.roundId,
          failureClass: blockClass,
          retryable,
          retryAfterMs,
          reason: failureReason,
          localAttempts: hbRes.round.localAttempts,
          harnessRetries: hbRes.round.harnessRetries ?? null,
        });
        // A machine whose harness cannot even open a session will not heal by
        // being asked again, and with a node pool there is a healthy machine
        // sitting right there. Move the round over instead of burning harness
        // retries on the same host.
        const failover = planNodeFailover(config, hbRes.round, blockClass, failureReason ?? null, quarantinedNodes);
        if (failover) {
          const foRes = await recordGoalEvent({
            store,
            goalId,
            roundId: hbRes.round.roundId,
            event: {
              type: "node_failover",
              note: `node ${failover.from} failed at the harness (${blockClass}${failureReason ? `: ${failureReason}` : ""}); round ${hbRes.round.roundId} moves to ${failover.node}`,
              data: { fromNode: failover.from, node: failover.node, nodeTried: failover.nodeTried, failures: failover.failures, taskId },
            },
            now: nowMsOf(clock),
            artifactStore,
            artifactTenant: effectiveArtifactTenant,
            baseDir: config.repo,
          });
          open = foRes.round;
          goal = foRes.goal;
          if (config.nodeQuarantineMs > 0 && typeof store.quarantineNode === "function") {
            const until = nowMsOf(clock) + config.nodeQuarantineMs;
            await store.quarantineNode({ nodeId: failover.from, until, reason: `${blockClass}${failureReason ? `: ${failureReason}` : ""}`.slice(0, 300), now: nowMsOf(clock) });
            quarantinedNodes.set(failover.from, until);
            record({ action: "node_quarantined", node: failover.from, until, failures: 1, reason: blockClass });
          }
          record({
            action: "node_failover",
            roundId: foRes.round.roundId,
            fromNode: failover.from,
            node: failover.node,
            nodeTried: failover.nodeTried,
            failureClass: blockClass,
            roundStatus: foRes.round.status,
            goalStatus: foRes.goal.status,
          });
          continue;
        }
        waitedRounds.add(open.roundId);
        continue;
      }
      const res = await recordGoalEvent({
        store,
        goalId,
        roundId: open.roundId,
        event: {
          type: "local_attempt_failed",
          note: `work task ${taskId} settled ${state}${task?.stateReason ? `: ${task.stateReason}` : ""}${failureReason ? ` (${failureClass}: ${failureReason})` : ""}`,
          data: { taskId, state, reason: task?.stateReason ?? null, failureClass, failureReason },
        },
        now: nowMsOf(clock),
        artifactStore,
        artifactTenant: effectiveArtifactTenant,
        baseDir: config.repo,
      });
      open = res.round;
      goal = res.goal;
      record({
        action: "round_event",
        eventType: "local_attempt_failed",
        roundId: res.round.roundId,
        roundStatus: res.round.status,
        goalStatus: res.goal.status,
        goalPauseReason: res.goal.pauseReason ?? null,
        note: `work task ${state}`,
        ...(res.decision ? { decision: res.decision } : {}),
      });
      continue;
    }

    if (state === "committed") {
      // Cross-machine delivery: a remote node pushes its task diff to a
      // deterministic facet-work/<taskId> branch on the shared origin. Merge
      // that branch into the canonical repo BEFORE independent verification,
      // otherwise localCommand would judge the stale base tree.
      const deliveryRemote = nonEmpty(env.FACET_GOAL_DELIVERY_REMOTE);
      if (deliveryRemote) {
        const cached = execution.deliveryIntegration;
        let integration = cached && cached.taskId === taskId && cached.integrated === true ? cached : null;
        if (!integration) {
          const taskDomainId = nonEmpty(task?.card?.requires?.domain) ?? nonEmpty(config.domain);
          const taskDomain = taskDomainId && typeof workEngine.store?.getDomain === "function" ? workEngine.store.getDomain(taskDomainId) : null;
          const scopePaths = taskDomain && Array.isArray(taskDomain.paths) && taskDomain.paths.length > 0 ? taskDomain.paths : null;
          const result = integrateGitDelivery({
            repoRoot: config.repo,
            taskId,
            remoteUrl: deliveryRemote,
            env,
            config: { ...(env.FACET_WORK_GIT_BRANCH_PREFIX ? { branchPrefix: env.FACET_WORK_GIT_BRANCH_PREFIX } : {}) },
            ...(scopePaths ? { domainId: taskDomain.id, scopePaths } : {}),
          });
          record({
            action: "integrate_delivery",
            taskId,
            roundId: open.roundId,
            ok: result.ok === true,
            integrated: result.integrated === true,
            alreadyIntegrated: result.alreadyIntegrated === true,
            branch: result.branch ?? null,
            sha: result.sha ?? null,
            mergeSha: result.mergeSha ?? null,
            files: result.files ?? [],
            reason: result.reason ?? null,
            code: result.code ?? null,
            error: result.error ?? null,
            ...(result.domainId ? { domainId: result.domainId, outside: result.outside ?? [] } : {}),
          });
          const required = env.FACET_GOAL_DELIVERY_REQUIRED === "1";
          if (!result.ok || (!result.integrated && required)) {
            const why = result.error ?? result.code ?? result.reason ?? "delivery_not_integrated";
            const note = `fleet delivery integration failed: ${why}`;
            const res = await recordGoalEvent({
              store,
              goalId,
              roundId: open.roundId,
              event: { type: "local_attempt_failed", note, data: { taskId, branch: result.branch ?? null, code: result.code ?? null, reason: result.reason ?? null } },
              now: nowMsOf(clock),
              artifactStore,
              artifactTenant: effectiveArtifactTenant,
              baseDir: config.repo,
            });
            open = res.round;
            goal = res.goal;
            record({
              action: "round_event",
              eventType: "local_attempt_failed",
              roundId: res.round.roundId,
              roundStatus: res.round.status,
              goalStatus: res.goal.status,
              goalPauseReason: res.goal.pauseReason ?? null,
              note,
              ...(res.decision ? { decision: res.decision } : {}),
            });
            continue;
          }
          integration = {
            taskId,
            integrated: result.integrated === true,
            alreadyIntegrated: result.alreadyIntegrated === true,
            branch: result.branch ?? null,
            sha: result.sha ?? null,
            mergeSha: result.mergeSha ?? null,
            files: result.files ?? [],
            reason: result.reason ?? null,
            at: nowIso(),
          };
          open = await mergeExecution(open, { deliveryIntegration: integration });
        }
      }
      if (!config.verification.localCommand) {
        record({ action: "awaiting_verification", taskId, roundId: open.roundId, reason: "no_local_command" });
        break;
      }
      let localResult = execution.localVerify;
      const reusable = localResult && localResult.taskId === taskId && (localResult.status === "green" || localResult.status === "failed");
      if (!reusable) {
        const raw = await runCommand(config.verification.localCommand, {
          cwd: config.repo,
          timeoutMs: config.verification.timeoutMs,
        });
        localResult = {
          taskId,
          command: config.verification.localCommand,
          status: raw?.ok ? "green" : "failed",
          ok: Boolean(raw?.ok),
          exitCode: Number.isFinite(Number(raw?.exitCode)) ? Number(raw.exitCode) : null,
          signal: raw?.signal ?? null,
          timedOut: Boolean(raw?.timedOut),
          error: raw?.error ?? null,
          outputTail: truncate(raw?.outputTail ?? "", 2000),
          ranAt: nowIso(),
        };
        open = await mergeExecution(open, { localVerify: localResult });
        record({
          action: "verify_local",
          taskId,
          roundId: open.roundId,
          command: config.verification.localCommand,
          ok: localResult.ok,
          exitCode: localResult.exitCode,
          timedOut: localResult.timedOut,
        });
      }
      const eventType = localResult.ok ? "local_green" : "local_attempt_failed";
      const note = localResult.ok
        ? `local verification passed: ${config.verification.localCommand}`
        : `local verification failed (exit ${localResult.exitCode ?? "?"}${localResult.timedOut ? ", timeout" : ""}): ${config.verification.localCommand}`;
      if (eventType === "local_green" && hasDeclaredArtifacts()) {
        const registration = await registerGoalArtifactsFromRound({
          goal,
          round: open,
          artifactStore,
          tenantId: effectiveArtifactTenant,
          repoRoot: config.repo,
          actor: `goal-loop:${goal.goalId}:r${open.roundNumber}`,
          now: nowMsOf(clock),
        });
        open = await mergeExecution(open, { artifactRegistration: registration });
        record({
          action: "register_artifacts",
          roundId: open.roundId,
          ok: registration.ok,
          registered: registration.registered.map((r) => ({ artifactId: r.artifactId, revision: r.revision, version: r.version, status: r.status, changed: r.changed })),
          missingFiles: registration.missingFiles,
          skipped: registration.skipped,
          ...(registration.errors.length ? { errors: registration.errors } : {}),
        });
        if (!registration.ok) {
          record({
            action: "artifact_register_failed",
            roundId: open.roundId,
            reason: registration.errors[0]?.code ?? "artifact_file_missing",
            missingFiles: registration.missingFiles,
            errors: registration.errors,
          });
          break;
        }
      }
      const res = await recordGoalEvent({
        store,
        goalId,
        roundId: open.roundId,
        event: { type: eventType, note, data: { taskId, command: config.verification.localCommand, exitCode: localResult.exitCode, timedOut: localResult.timedOut } },
        now: nowMsOf(clock),
        artifactStore,
        artifactTenant: effectiveArtifactTenant,
        baseDir: config.repo,
      });
      open = res.round;
      goal = res.goal;
      record({
        action: "round_event",
        eventType,
        roundId: res.round.roundId,
        roundStatus: res.round.status,
        pauseReason: res.round.pauseReason ?? null,
        goalStatus: res.goal.status,
        goalPauseReason: res.goal.pauseReason ?? null,
        ...(res.decision ? { decision: res.decision } : {}),
      });
      continue;
    }

    record({ action: "unexpected_work_state", taskId, roundId: open.roundId, state, stateReason: task?.stateReason ?? null });
    break;
  }

  const lastAction = actions.length ? actions[actions.length - 1]?.action : null;
  if (steps >= maxSteps && PROGRESS_ACTIONS.has(lastAction)) {
    record({ action: "step_limit", maxSteps });
  }

  const finalView = await getGoalView({
    store,
    goalId,
    now: nowMsOf(clock),
    artifactStore,
    artifactTenant: effectiveArtifactTenant,
    baseDir: config.repo,
  });
  const finalOpen = openRoundOf(finalView.rounds);
  return {
    schema: GOAL_DRIVE_SCHEMA,
    goalId,
    actions,
    goalStatus: finalView.goal.status,
    pauseReason: finalView.goal.pauseReason ?? null,
    decision: finalView.goal.decision ?? null,
    stats: finalView.stats,
    nextAction: finalView.nextAction,
    ...(finalView.artifactGate ? { artifactGate: finalView.artifactGate } : {}),
    openRound: finalOpen
      ? {
          roundId: finalOpen.roundId,
          roundNumber: finalOpen.roundNumber,
          candidateId: finalOpen.candidateId,
          status: finalOpen.status,
          localAttempts: finalOpen.localAttempts,
          ciRetries: finalOpen.ciRetries,
          ...(finalOpen.harnessRetries != null || finalOpen.execution?.harnessRetries != null
            ? { harnessRetries: finalOpen.harnessRetries ?? finalOpen.execution?.harnessRetries }
            : {}),
          ...(finalOpen.harnessBlocked || finalOpen.execution?.harnessBlocked
            ? { harnessBlocked: finalOpen.harnessBlocked ?? finalOpen.execution?.harnessBlocked }
            : {}),
          execution: finalOpen.execution ?? {},
        }
      : null,
    config: {
      space: config.space,
      repo: config.repo,
      project: config.project,
      node: config.node,
      nodes: config.nodes ?? [],
      role: config.role,
      packsDir: config.packsDir,
      packsDirExists: config.packsDirExists,
      maxTokens: config.maxTokens,
      deadlineSeconds: config.deadlineSeconds,
      harnessCooldownMs: config.harnessCooldownMs,
      harnessMaxWaits: config.harnessMaxWaits,
      artifactTenant: effectiveArtifactTenant,
      verification: { localCommand: config.verification.localCommand, ciCommand: config.verification.ciCommand, timeoutMs: config.verification.timeoutMs },
      dispatch,
      runCi,
    },
  };
}

export default {
  GOAL_WORK_ADAPTER_SCHEMA,
  GOAL_DRIVE_SCHEMA,
  DEFAULT_GOAL_COMMAND_TIMEOUT_MS,
  DEFAULT_GOAL_CAPABILITY_TOKENS,
  DEFAULT_GOAL_HARNESS_COOLDOWN_MS,
  DEFAULT_GOAL_HARNESS_MAX_WAITS,
  resolveGoalWorkConfig,
  goalRoundWorkTaskId,
  goalRoundExecutionKey,
  roundTaskAdoption,
  toEpochMs,
  resolveGoalRoundWorkTaskId,
  buildGoalRoundPrompt,
  buildGoalCapabilitySet,
  buildGoalRoundWorkCard,
  runShellCommand,
  driveGoal,
};