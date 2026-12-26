// Tide task dispatch (tide-v2-task-lease-acp-workers ②④⑤).
//
// Dispatch unit = task card, never a post/role slot. This module owns:
//   · planOffers: WIP admission (capacity × multiplier) on the task ledger
//   · dispatchTask: claim -> start -> heartbeat -> runner -> converge -> gate
//     -> settle (a converged turn is only done when the deterministic gate
//     says pass; wire-tide-gate-verdict-into-settle 2.x)
//   · slot injection: an optional withSlot(label, fn) so the caller can run
//     inside the worker pool's FIFO/watchdog instead of a second scheduler.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const requireNode = createRequire(import.meta.url);
import {
  getWaveLedger,
  getTask,
  listTaskLedger,
  listTaskOffers,
  createTask,
  offerTask,
  claimTask,
  startTask,
  heartbeatTask,
  settleTask,
  completeTask,
  reapStaleTasks,
  assignTask,
  recordTaskEvent,
  listTaskEvents,
} from "../lib/wave-ledger.js";
import { HEARTBEAT_MS } from "../lib/turn-claim.js";
import { buildTidePrompt, buildTideContinuePrompt, readTideTaskCard } from "./tide-task-card.js";
import { TASK_FIELDS, TASK_ID_FIELD } from "./tide-task-fields.js";
import { TIDE_CARD_KIND_FIELD, TIDE_CARD_NEEDS_FIELD, TIDE_CARD_ROLE_FIELD } from "./tide-task-plan.js";
import { runTideGate, TIDE_GATE_CHECKS, ENV_GATED_PENDING, UNPAIRED_CROSS_REPO, evaluateCrossRepoPairing, collectGateEvidence, gateEventDetail, codeOriginOf } from "./tide-gate.js";
import { buildCiProbe, buildGithubCiProbe, buildOpenSpecProbe, githubWorkflowNamesOf } from "./tide-gate-probes.js";
import {
  classifyConvergence,
  probeDeliverable,
  convergenceRoundsFromEnv,
  turnDeadlineFromEnv,
  declarationOf,
  settleReasonLabel,
  DEFAULT_CONVERGENCE_ROUNDS,
  MAX_CONVERGENCE_ROUNDS,
} from "./tide-convergence.js";

const DISPATCH_FORBIDDEN = ["role", "post", "persona", "agentId", "preset"];
const IN_FLIGHT = ["offered", "leased", "running"];

function assertTaskOnly(opts) {
  const hit = DISPATCH_FORBIDDEN.find((k) => k in opts);
  if (hit) throw new Error(`TIDE_DISPATCH_TAKES_TASKS_ONLY: dispatch is by task card, refusing '${hit}'`);
}

/**
 * Admit up to WIP headroom to `offered`, highest priority first. Everything
 * left behind carries an explicit reason (never silently dropped).
 *
 * tide-task-plan-and-role-stages D5: the WIP ceiling counts in-flight
 * `implement` cards only. Review/verify cards are short and read-only; counting
 * them would let a pending review starve implementation work.
 */
export function planOffers({ waveId, capacity = null, wipMultiplier = 2, now = Date.now() } = {}) {
  const wave = getWaveLedger(waveId);
  if (!wave) throw new Error(`TIDE_WAVE_UNKNOWN: ${waveId}`);
  const wipLimit = capacity ? Number(capacity) * Number(wipMultiplier) : Number(wave.wipLimit);
  const tasks = listTaskLedger(waveId);
  const usage = tasks.filter((t) => IN_FLIGHT.includes(t.status) && (t.kind ?? "implement") === "implement").length;
  const headroom = Math.max(0, wipLimit - usage);
  const candidates = tasks
    .filter((t) => t.status === "queued" || t.status === "ready")
    .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt || a.taskId.localeCompare(b.taskId));

  const offered = [];
  const left = [];
  for (const task of candidates) {
    if (offered.length >= headroom) {
      left.push({ taskId: task.taskId, status: task.status, reason: "wip_full", wipLimit, usage });
      continue;
    }
    const r = offerTask(task.taskId, { now });
    if (r.ok) offered.push({ taskId: task.taskId, priority: r.task.priority, assignTo: r.task.assignTo ?? null });
    // offerTask now enforces the needs gate itself (2.2); its named codes ride
    // into `left` so the plan says WHY a card was not offered (pending deps vs
    // a dangling id), instead of the old "no reason" silence.
    else left.push({
      taskId: task.taskId,
      status: task.status,
      reason: r.code,
      ...(r.pending ? { pending: r.pending } : {}),
      ...(r.missing ? { missing: r.missing } : {}),
    });
  }
  return { ok: true, waveId, wipLimit, usage, headroom, offered, left, now };
}

/** Turn one task card into a ledger row (unique per task id, no defaults). */
export function registerTideCard(card, { waveId = null, clusterId = null, priority = null, now = Date.now() } = {}) {
  const t = readTideTaskCard(card);
  // tide-task-plan-and-role-stages 2.1: a plan card carries its kind + needs on
  // source.tide (written by the plan-driven dispatcher). A legacy card carries
  // neither and lands as the pre-change semantics: an implement task with no
  // dependencies.
  const tide = card?.source?.tide ?? {};
  const kind = typeof tide[TIDE_CARD_KIND_FIELD] === "string" && tide[TIDE_CARD_KIND_FIELD].trim()
    ? tide[TIDE_CARD_KIND_FIELD].trim()
    : "implement";
  // Card-declared expedite level (tasks.yaml `priority:`), else the caller's
  // argument, else 0. 用户 2026-12-13:「任务池没有加急的概念吗？」
  const declaredPriority = Number(tide.priority);
  const effPriority = priority != null ? priority : (Number.isFinite(declaredPriority) ? declaredPriority : 0);
  const needs = Array.isArray(tide[TIDE_CARD_NEEDS_FIELD])
    ? tide[TIDE_CARD_NEEDS_FIELD].filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim())
    : [];
  // The card→ledger hand-off reads through the shared field vocabulary, so a
  // renamed field cannot be copied out here under an old spelling.
  return createTask({
    [TASK_ID_FIELD]: t.id,
    [TASK_FIELDS.waveId]: waveId ?? t[TASK_FIELDS.waveId],
    [TASK_FIELDS.clusterId]: clusterId ?? t[TASK_FIELDS.clusterId],
    [TASK_FIELDS.changeId]: t[TASK_FIELDS.changeId],
    [TASK_FIELDS.repo]: t[TASK_FIELDS.repo],
    [TASK_FIELDS.baseSha]: t[TASK_FIELDS.baseSha],
    [TASK_FIELDS.branch]: t[TASK_FIELDS.branch],
    [TASK_FIELDS.fileWhitelist]: t[TASK_FIELDS.fileWhitelist],
    [TASK_FIELDS.acceptance]: t[TASK_FIELDS.acceptance],
    [TASK_FIELDS.deliverable]: t[TASK_FIELDS.deliverable],
    kind,
    needs,
    priority: effPriority,
    card,
    now,
  });
}

/**
 * The claim role a task runs under: the role DECLARED on its card, else the
 * stage default a new kind names. An implement card declares nothing on the old
 * path and stays `null` so `claimTask` keeps its historical `worker` default —
 * dispatch role is a property of the task card, never a call-site argument
 * (`TIDE_DISPATCH_TAKES_TASKS_ONLY`).
 */
export function taskRoleOf(task) {
  const declared = task?.card?.source?.tide?.[TIDE_CARD_ROLE_FIELD];
  if (typeof declared === "string" && declared.trim()) return declared.trim();
  const kind = task?.kind ?? "implement";
  if (kind === "review") return "tide-reviewer";
  if (kind === "verify") return "tide-verifier";
  return null;
}

function reasonOf(err) {
  if (!err) return "failed";
  if (err.name === "AbortError" || err.code === "ABORT_ERR") return "cancelled";
  if (err.code === "TIDE_SLOT_TIMEOUT") return "interrupted";
  // F36: environment-level turn death (ACP killed from outside after bounded
  // retries) must not count as the card's failure — it settles to ready like an
  // interrupt and the next wave re-dispatches naturally.
  if (err.code === "ENV_INFRA_ERROR") return "interrupted";
  if (String(err.code ?? "").startsWith("INTERRUPTED") || err.interrupted === true) return "interrupted";
  return "failed";
}

// ── Cross-repo pairing gate (tide-dispatch-gaps D3 / 4.2) ────────────────────
//
// A cross-repo change is dispatched as one child card per repo sharing a
// `pairId`. The parent is NOT judged by "some child passed": the change itself
// requires both sides in place, so one landed side and one missing side is
// `blocked(unpaired_cross_repo)` — the ledger records it as blocked, never done.
export function settleCrossRepoPair({ parentTaskId, repos = [], landed = {}, pairId = null, now = Date.now() } = {}) {
  if (!parentTaskId) throw new Error("TIDE_PAIR_PARENT_TASK_ID_REQUIRED");
  const pairing = evaluateCrossRepoPairing({ repos, landed });
  if (pairing.verdict === "single_repo") {
    // Not a cross-repo task: nothing to pair, nothing to write.
    return { ok: false, code: "CROSS_REPO_NOT_APPLICABLE", verdict: pairing.verdict, pairing, completed: null };
  }
  if (pairing.verdict === "pending") {
    // Nothing landed on either side: not a completion and not an unpairing.
    return { ok: false, code: "CROSS_REPO_NOTHING_LANDED", verdict: pairing.verdict, reason: pairing.reason, pairing, completed: null };
  }
  const pairCheck = {
    id: "cross-repo-pairing",
    status: pairing.ok ? "pass" : "fail",
    reason: pairing.ok ? null : (pairing.error ?? UNPAIRED_CROSS_REPO),
    evidence: { repos: pairing.repos, landed: pairing.landed, missing: pairing.missing, pairId },
  };
  const gate = {
    ok: pairing.ok,
    verdict: pairing.ok ? "pass" : "block",
    checks: [pairCheck],
    missing: pairing.ok ? [] : [pairCheck.id],
    taskId: parentTaskId,
    pairing,
  };
  const completed = completeTask(parentTaskId, {
    gate,
    // The parent's evidence is the pairing check, not a re-run of the children's
    // four machine checks: declare exactly that set, never an empty "trust me".
    requiredChecks: [pairCheck.id],
    now,
  });
  return {
    ok: completed.ok,
    verdict: pairing.verdict,
    // The one reason a consumer must read: blocked because one side never landed.
    reason: pairing.ok ? null : UNPAIRED_CROSS_REPO,
    pairing,
    gate,
    completed,
    status: completed.task?.status ?? null,
  };
}

/**
 * Deadline burn classification (tide-timeout-burn-detection 1.1): a turn that
 * hit its deadline is burn (hung / system trouble) only when the SAME git
 * observation the convergence path uses shows zero progress — no whitelisted
 * file changed, no commit on the branch. Any progress means the turn was
 * working: it must continue on the ordinary continuation machinery, not be
 * executed on the clock.
 */
export function classifyTurnDeadline({ progress } = {}) {
  const files = Number(progress?.changedFiles);
  const commits = Number(progress?.commits);
  const changedFiles = Number.isFinite(files) && files > 0 ? files : 0;
  const commitCount = Number.isFinite(commits) && commits > 0 ? commits : 0;
  return changedFiles > 0 || commitCount > 0
    ? { verdict: "continue", changedFiles, commits: commitCount }
    : { verdict: "burn", changedFiles, commits: commitCount };
}

/** Round cap: env default, clamped, 0 = the documented rollback switch. */
function normalizeRounds(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_CONVERGENCE_ROUNDS;
  return Math.min(MAX_CONVERGENCE_ROUNDS, Math.floor(n));
}

/**
 * The workbench a claim occupies is the EXECUTION TREE (the lane's worktree),
 * never the git repo root (tide-workbench-ref-lane-bound): several lanes run
 * the same `--repo` out of different `--cwd` worktrees, and
 * `uniq_task_claims_active_workbench` must only refuse two cards in the SAME
 * tree. An explicit `workbenchRef` argument still wins; without a cwd the old
 * repo-root value is kept but NAMED as a degradation, never silent.
 */
export function workbenchOf({ workbenchRef = null, cwd = null, repo = null } = {}) {
  if (typeof workbenchRef === "string" && workbenchRef.trim()) {
    return { workbenchRef: workbenchRef.trim(), degraded: null };
  }
  if (typeof cwd === "string" && cwd.trim()) {
    return { workbenchRef: path.resolve(cwd.trim()), degraded: null };
  }
  const fallback = typeof repo === "string" && repo.trim() ? path.resolve(repo.trim()) : null;
  return { workbenchRef: fallback, degraded: fallback ? "no_cwd_repo_fallback" : "no_workbench" };
}

/** A probe failure is an observation we do not have — never a task failure. */
async function observe(ctx, probe) {
  try {
    const obs = await probe(ctx);
    return obs && typeof obs === "object" ? obs : { observed: null, reason: "probe_returned_nothing" };
  } catch (err) {
    return { observed: null, reason: "probe_error", error: String(err?.message ?? err) };
  }
}

function deliverableEvidence(obs) {
  if (!obs || typeof obs !== "object") return null;
  return {
    observed: typeof obs.observed === "boolean" ? obs.observed : null,
    reason: obs.reason ?? null,
    files: Array.isArray(obs.files) ? obs.files.slice(0, 20) : [],
    commits: obs.commits ?? null,
    anyFiles: Array.isArray(obs.anyFiles) ? obs.anyFiles.slice(0, 20) : [],
    baseReadable: obs.baseReadable ?? null,
  };
}

// ── Gate wiring (wire-tide-gate-verdict-into-settle 2.x) ────────────────────
//
// A converged turn used to settle `ok` and wait for some other lane to call
// completeTask — in practice nobody did, so a worker that "finished" with a
// missing method or a path outside its whitelist still read as done. The gate
// is the only lane allowed to turn work into a done/mergeable verdict, so the
// settle path runs it itself: converged -> runTideGate -> completeTask.

const GATE_ENV_FALSY = new Set(["0", "false", "no", "off"]);

/**
 * Rollback switch, read live (not at import time) so a host/test can flip it:
 * `TIDE_TASK_LEDGER_DISABLED=1` or a truthy `GATE_WIRE_DISABLED` restores the
 * old settle-ok path exactly.
 */
export function gateWireEnabled(env = process.env) {
  if (String(env?.TIDE_TASK_LEDGER_DISABLED ?? "") === "1") return false;
  const raw = env?.GATE_WIRE_DISABLED;
  if (raw === undefined || raw === null || String(raw).trim() === "") return true;
  return GATE_ENV_FALSY.has(String(raw).trim().toLowerCase());
}

// Reasons that mean the worktree was actually read by probeDeliverable live in
// tide-gate.js with the evidence collector itself (3.2): one definition, no
// second copy here. An unread worktree is "cannot judge the whitelist", not
// "zero files changed". The evidence builder is `collectGateEvidence` from
// tide-gate.js — the dispatch lane and the chain probe feed the gate the same
// shape from the same function.

/** The four check ids, all unknown, when the gate itself could not run. */
function unjudgeableGate(task, err) {
  const reason = `gate run failed: ${String(err?.message ?? err)}`;
  const checks = TIDE_GATE_CHECKS.map((id) => ({ id, status: "unknown", reason, evidence: null }));
  return {
    ok: false,
    verdict: "unknown",
    checks,
    missing: [...TIDE_GATE_CHECKS],
    taskId: task?.[TASK_ID_FIELD] ?? null,
    error: reason,
  };
}

/**
 * Assemble the probe set for one gate run. Host-supplied hooks win; otherwise
 * acceptance is the real evaluator binding, openspec is the real CLI probe, and
 * CI comes from a verdict file if configured, else the task's github slug, else
 * the checkout's `github` remote. No source = an `unknown` probe that says so.
 */
export async function gateProbesOf({ task, evidence, cwd, openspecRoot = null, ciVerdictFile = null, given = {}, acceptanceTreeDeclOf = null }) {
  const probes = { ...given };
  // DEFAULT tree-declaration reader (2026-12-16): only the regate path used to
  // pass this, so a LANE judgment never saw acceptance.yaml and the story-level
  // dotted evidence (<storyId>.<scenarioId>) could never be produced — the
  // blueprint board stayed verified=1/317 no matter how much green accumulated.
  // Both callers share this default now; an explicit hook still wins.
  if (typeof acceptanceTreeDeclOf !== "function" && cwd) {
    acceptanceTreeDeclOf = (t) => {
      const changeId = String(t?.changeId ?? "").trim();
      if (!changeId) return null;
      const fs = requireNode("node:fs");
      const path = requireNode("node:path");
      const { readAcceptanceDecl } = requireNode("../lib/story-evidence-decl.js");
      const roots = [path.join(cwd, "openspec", "changes", changeId)];
      const archiveDir = path.join(cwd, "openspec", "changes", "archive");
      if (fs.existsSync(archiveDir)) {
        for (const d of fs.readdirSync(archiveDir)) {
          if (d.endsWith(`-${changeId}`)) roots.push(path.join(archiveDir, d));
        }
      }
      for (const dir of roots) {
        if (!fs.existsSync(dir)) continue;
        const decl = readAcceptanceDecl(dir);
        if (decl?.ok && Array.isArray(decl.scenarios) && decl.scenarios.length > 0) return decl.scenarios;
      }
      return null;
    };
  }
  if (typeof probes.acceptance !== "function") {
    try {
      // Lazy so a host that trimmed the evaluator still boots; a missing
      // module leaves the check unwired (unknown), never green.
      const mod = await import("./tide-acceptance-probe.js");
      // browser-steps run through the facet broker when one is configured
      // (FACET_BROWSER_BASE_URL); otherwise they stay unresolved = unknown.
      let browserRunner = null;
      const browserBase = process.env.FACET_BROWSER_BASE_URL ?? null;
      if (browserBase) {
        try {
          const bp = await import("./browser-steps-probe.js");
          browserRunner = bp.buildBrowserStepsRunner({
            baseUrl: browserBase,
            token: process.env.FACET_INTERNAL_TOKEN ?? null,
            // The identity browser steps run as. tide is a service lane, not a
            // logged-in user, so the owner is configured (the gate cannot mint
            // an identity). Unset = browser-steps stay unknown, never a fake pass.
            owner: process.env.FACET_BROWSER_OWNER ?? null,
          });
        } catch {
          // unwired = browser-steps stay unknown
        }
      }
      probes.acceptance = mod.buildAcceptanceProbe(task, evidence, { browserRunner, treeDeclOf: acceptanceTreeDeclOf });
    } catch {
      // intentionally unwired
    }
  }
  if (typeof probes.openspecValidate !== "function") {
    // execution-plan/1 交付的契约是计划卡自身的 acceptance（a1..an），不是
    // OpenSpec spec delta；物化生成的 openspec/changes/<planId>/ 只有
    // proposal.md + tasks.yaml，没有 specs/，让 openspec validate 判它必报
    // "No deltas found" 并把整张卡 block 掉（实测 plan-run-command 07:56）。
    // 只豁免明确的执行计划卡；普通 OpenSpec change 照旧走 strict 校验。
    const tide = task?.card?.source?.tide ?? task?.source?.tide ?? {};
    const planPrompt = String(tide.planPrompt ?? task?.card?.input?.prompt ?? task?.input?.prompt ?? "");
    const isExecutionPlan = tide.planSource === "execution-plan/1"
      || (typeof tide.planId === "string" && tide.planId.trim() !== "")
      || /^\[AI 执行计划 /.test(planPrompt);
    probes.openspecValidate = isExecutionPlan
      ? async () => ({ status: "not_applicable", reason: "execution-plan/1 change: contract is the plan card's acceptance, not OpenSpec spec deltas" })
      : buildOpenSpecProbe({ root: openspecRoot ?? cwd ?? null });
  }
  if (typeof probes.ci !== "function") {
    const file = ciVerdictFile ?? process.env.TIDE_CI_VERDICT_FILE ?? null;
    if (file) {
      probes.ci = buildCiProbe({ file });
    } else {
      // No verdict file: ordered fallback — a github.com slug on the task, then
      // the checkout's own `github` remote (the gitee worktree carries no slug
      // in its path). Measured 2026-12-11 (b5): ci was unknown 34/34 because
      // this bridge was missing; the GitHub public mirror is where CI runs.
      // A three-way miss stays unknown, but names every source it tried.
      const repoLoc = task[TASK_FIELDS.repo] ?? cwd;
      const sha = task[TASK_FIELDS.baseSha] ?? null;
      const slug = githubSlugOf(repoLoc) ?? githubSlugOfRemote(repoLoc);
      if (slug && sha) {
        const fallbackSha = giteeBaseOf(repoLoc);
        probes.ci = buildGithubCiProbe({
          slug, sha, fallbackSha,
          // Lazily observed (only consulted when no run matches): a repo whose
          // workflows are none of them CI-shaped cannot ever produce a run the
          // filter matches — judge `not_applicable`, not unknown forever.
          workflowNamesOf: () => githubWorkflowNamesOf(slug),
        });
      } else {
        probes.ci = async () => ({
          status: "unknown",
          reason: slug
            ? "no CI predicate source: github slug resolved but the task carries no baseSha"
            : "no CI predicate source: TIDE_CI_VERDICT_FILE unset, githubSlugOf(task.repo) found no slug, and github remote lookup returned nothing",
        });
      }
    }
  }
  return probes;
}

/**
 * "owner/name" from a local checkout's remotes; null when none names github.com.
 *
 * Two steps, in this order (F16):
 *  1. the remote literally named `github` — this gitee-pinned workspace names
 *     the public CI mirror `github`, so that name keeps winning even when
 *     `origin` also points at github.com;
 *  2. every other remote name, first URL containing github.com wins. A plain
 *     `git clone` has exactly one remote and it is `origin`, never `github`;
 *     before this step every single-origin checkout resolved to null and its CI
 *     verdict stayed unknown forever (fd-recruitment-mcp, measured 2026-12-12).
 */
export function githubSlugOfRemote(loc) {
  if (typeof loc !== "string" || !loc.includes("/")) return null;
  return slugOfNamedRemote(loc, "github") ?? slugOfFirstGithubRemote(loc);
}

/** "owner/name" from one named remote; null when the remote or the slug is absent. */
function slugOfNamedRemote(loc, name) {
  try {
    const out = execFileSync("git", ["-C", loc, "remote", "get-url", name], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return githubSlugOf(String(out ?? "").trim());
  } catch {
    return null;
  }
}

/** The first remote (by `git remote` order) whose URL names github.com, as "owner/name". */
function slugOfFirstGithubRemote(loc) {
  let names;
  try {
    const out = execFileSync("git", ["-C", loc, "remote"], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    names = String(out ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
  for (const name of names) {
    const slug = slugOfNamedRemote(loc, name);
    if (slug) return slug;
  }
  return null;
}

/**
 * The repo's PUSHED base sha (`gitee/main`), or null. A task dispatched from an
 * unpushed worktree carries a HEAD CI never ran; this is the sha CI *did* judge
 * that the work branched from (electrify 4.x fallback).
 */
export function giteeBaseOf(loc) {
  if (typeof loc !== "string" || !loc.includes("/")) return null;
  for (const ref of ["gitee/main", "refs/remotes/gitee/main"]) {
    try {
      const out = execFileSync("git", ["-C", loc, "rev-parse", "--verify", "--quiet", ref], {
        encoding: "utf8",
        timeout: 5_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const sha = String(out ?? "").trim();
      if (/^[0-9a-f]{40}$/.test(sha)) return sha;
    } catch { /* try the next ref */ }
  }
  return null;
}

/** "owner/name" when the path/URL names a github.com repo; else null. */
function githubSlugOf(loc) {
  if (typeof loc !== "string") return null;
  const url = /github\.com[/:]([^/]+)\/([^/.]+?)(?:\.git)?(?:[/]|$)/.exec(loc);
  if (url) return `${url[1]}/${url[2]}`;
  return null;
}

/**
 * Settle 时补写 `task.session` 与**提前落账**对拍（tide-interrupted-task-resume A2）。
 *
 * runner（scripts/tide-run-backlog.mjs）在轮内就把 facetSessionId 写成 task.session
 * ——facet chat 一开 session 就落盘，轮内轮询读到即写，所以轮到一半被杀也有锚。
 * 结算时整条再写一遍的话台账会多一行等价事件，读面还得挑「哪条才是锚」；这里只
 * 返回**台账里还没有的** id（flotilla/acp 仍要补）。纯函数，可 node --test。
 */
export function newSessionKeysOf({ sessionDetail = {}, existingEvents = [] } = {}) {
  const keysOf = (detail) => {
    const d = detail && typeof detail === "object" ? detail : {};
    const inner = d.detail && typeof d.detail === "object" ? d.detail : {};
    const out = [];
    for (const key of ["facetSessionId", "flotillaSessionId", "acpSessionId"]) {
      const v = d[key] ?? inner[key];
      if (typeof v === "string" && v.trim()) out.push(`${key}:${v.trim()}`);
    }
    return out;
  };
  const seen = new Set();
  for (const e of Array.isArray(existingEvents) ? existingEvents : []) {
    if (!e || e.kind !== "task.session") continue;
    for (const k of keysOf(e.detail)) seen.add(k);
  }
  const out = {};
  for (const [key, value] of Object.entries(sessionDetail ?? {})) {
    if (typeof value !== "string" || !value.trim()) continue;
    if (seen.has(`${key}:${value.trim()}`)) continue;
    out[key] = value;
  }
  return out;
}

/**
 * Dispatch one offered task: one claim, one start, heartbeats until the
 * runner settles, then one terminal close. Duplicate dispatch loses at the
 * partial unique index; it never runs the body twice.
 *
 * Convergence (tide-turn-convergence 2.1/2.2): a turn that ends without a
 * deliverable is NOT done. Before settling, the dispatcher classifies each
 * round on (stopReason, worktree observation, task declaration). A
 * `not_converged` round continues the SAME attempt with a continuation prompt
 * (up to `convergenceRounds`, default 3); rounds exhausted still unconverged
 * settles `incomplete`. `probe` is injectable so tests can decide the
 * observation without touching a real worktree.
 *
 * Gate (wire-tide-gate-verdict-into-settle 2.x): a CONVERGED turn is judged by
 * `runTideGate` before the ledger may call it done. pass -> done, block ->
 * blocked, unknown -> stays ready with a `task.gate_unknown` event. The pass
 * hooks exist for the host: `gateProbes` (ci/acceptance/openspecValidate
 * hooks), `openspecRoot` (default cwd), `ciVerdictFile` (default
 * TIDE_CI_VERDICT_FILE). `gateWire:false` keeps this one call on the legacy
 * path; `GATE_WIRE_DISABLED=1` (or TIDE_TASK_LEDGER_DISABLED=1) is the
 * operational rollback and always wins.
 */
export async function dispatchTask({
  taskId,
  agent = "tide-worker",
  runner,
  cwd = null,
  workbenchRef = null,
  workbenchHolder = null,
  turnRef = null,
  withSlot = null,
  heartbeatMs = HEARTBEAT_MS,
  turnDeadlineMs = turnDeadlineFromEnv(),
  convergenceRounds = convergenceRoundsFromEnv(),
  byRole = "implementer",
  evalCtx = null,
  claimMode = null,
  policySha = null,
  probe = probeDeliverable,
  gateWire = null,
  gateProbes = {},
  openspecRoot = null,
  ciVerdictFile = null,
  now = Date.now(),
  ...opts
} = {}) {
  assertTaskOnly(opts);
  if (!taskId) throw new Error("TIDE_DISPATCH_TASK_ID_REQUIRED");
  if (!runner || typeof runner.runTask !== "function") throw new Error("TIDE_DISPATCH_RUNNER_REQUIRED");

  // The claim names the lane the card runs as (implementer / reviewer /
  // verifier) by reading the card's own declaration; a card that declares no
  // role keeps the ledger's historical "worker" default (the field is omitted,
  // not overwritten). A role is NEVER a dispatch argument — see
  // TIDE_DISPATCH_TAKES_TASKS_ONLY above.
  const taskRow = getTask(taskId);
  const claimRole = taskRoleOf(taskRow);
  // tide-workbench-ref-lane-bound: the claim's workbench is the execution tree.
  const wb = workbenchOf({ workbenchRef, cwd, repo: taskRow?.[TASK_FIELDS.repo] ?? null });
  if (wb.degraded) {
    recordTaskEvent(taskId, "task.workbench_degraded", {
      attempt: null,
      detail: { degraded: wb.degraded, workbenchRef: wb.workbenchRef, cwd: cwd ?? null, repo: taskRow?.[TASK_FIELDS.repo] ?? null },
      now: Date.now(),
    });
  }
  const claimed = claimTask(taskId, {
    agent,
    workbenchRef: wb.workbenchRef,
    workbenchHolder,
    turnRef,
    now,
    ...(claimRole ? { role: claimRole } : {}),
    ...(claimMode ? { mode: claimMode } : {}),
    ...(policySha ? { policySha } : {}),
  });
  if (!claimed.ok) return { ok: false, stage: "claim", ...claimed };
  const attempt = claimed.claim.attempt;
  const started = startTask(taskId, { agent, now: Date.now() });
  if (!started.ok) {
    // leased -> ready is the only legal recovery edge; failure to start is
    // not a code failure and must not enter the failure denominator.
    settleTask(taskId, { agent, reason: "interrupted", evidenceRef: { stage: "start", status: started.status }, now: Date.now() });
    return { ok: false, stage: "start", ...started, attempt };
  }

  const task = started.task;
  // 评测归因（tide-eval/v2 cohort）：哪版代码（sysSha）/哪个 harness 跑出了这张卡。
  // 写进 task.eval_ctx 事件（而不是只进 evidence_ref——completeTask 会用 gate 摘要
  // 覆盖 evidence_ref，usage/evalCtx 会被洗掉），cohort 按它把 done 卡归到版本组。
  if (evalCtx && typeof evalCtx === "object") {
    try {
      recordTaskEvent(taskId, "task.eval_ctx", {
        attempt,
        detail: {
          ...evalCtx,
          byRole,
          ...(claimMode ? { mode: String(claimMode) } : {}),
          ...(policySha ? { policySha: String(policySha) } : {}),
        },
        now: Date.now(),
      });
    } catch { /* 归因事件失败不阻塞派发 */ }
  }
  const prompt = buildTidePrompt(task.card);
  const declaration = declarationOf(task);
  const roundsCap = normalizeRounds(convergenceRounds);
  const rounds = [];
  let priorText = null;
  let lastVerdict = null;
  let lastDeliverable = null;
  let result = null;
  let heartbeatTimer = null;
  let heartbeatCount = 0;
  let timedOut = false;
  try {
    if (heartbeatMs > 0) {
      let heartbeatErrors = 0;
      heartbeatTimer = setInterval(() => {
        // A heartbeat is best-effort by nature. An uncaught throw inside a timer
        // callback takes the WHOLE process down — measured 2026-12-15: a
        // transient `SqliteError: database is locked` (busy_timeout exhausted
        // under concurrent writers) killed the lane ~2ms after admit, three
        // times, tripping the immediate-death cap and freezing the card. Log
        // the first few failures, keep the turn alive; a real lease expiry
        // surfaces through the gate, not through a crashed timer.
        try {
          const beat = heartbeatTask(taskId, { agent, claimId: claimed.claim.claimId, now: Date.now() });
          if (beat.ok) heartbeatCount += 1;
        } catch (err) {
          heartbeatErrors += 1;
          if (heartbeatErrors <= 3) {
            console.error(`[tide-dispatch] ${taskId}: heartbeat failed (${err?.code ?? err?.message ?? err}) — continuing; lease expiry will surface at the gate`);
          }
        }
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    }
    // 0 rounds = the rollback switch: one run, no convergence judgement.
    const maxRounds = Math.max(1, roundsCap);
    for (let round = 1; round <= maxRounds; round += 1) {
      const roundPrompt = round === 1
        ? prompt
        : buildTideContinuePrompt(task.card, { round, verdict: lastVerdict, priorText });
      const label = `tide:${taskId}:r${round}`;
      // 5.4 seed: the restart tier starts from what already happened instead of
      // zero. Facts come from THIS dispatch's own state (no second git scan):
      // the change/task identity, the last verdict, and the last partial text.
      const body = () => runner.runTask(task, {
        attempt,
        round,
        cwd,
        prompt: roundPrompt,
        seed: () => [
          `change: ${task?.[TASK_FIELDS.changeId] ?? "?"}（任务 ${taskId}，轮次 ${round}）`,
          lastVerdict ? `上一轮判定: ${lastVerdict.verdict}${lastVerdict.reason ? ` / ${lastVerdict.reason}` : ""}` : null,
          Array.isArray(lastDeliverable?.files) && lastDeliverable.files.length ? `已改文件: ${lastDeliverable.files.slice(0, 15).join(", ")}` : null,
        ].filter(Boolean).join("\n"),
      });
      // Per-turn deadline: a turn that never resolves must become a bounded
      // `turn_timeout` failure for THIS round, never an unbounded await. Without
      // this, a genuinely-hung adapter blocks the whole wave forever (the
      // 2026-12-09 "driver looks hung" — actually a mix of a slow multi-round
      // run AND no ceiling on a single hung turn). The timer does not kill the
      // adapter process (the runner owns teardown); it stops dispatchTask from
      // awaiting it past turnDeadlineMs and marks the round timed-out.
      const runWithDeadline = () => {
        if (!(turnDeadlineMs > 0)) return body();
        // The deadline timer must be CLEARED on the success path: an uncleared
        // 30-minute timer keeps the event loop alive (unit runs hang at their
        // timeout) and leaks one handle per dispatched turn.
        let deadlineTimer = null;
        const deadline = new Promise((resolve) => {
          deadlineTimer = setTimeout(() => resolve({ __turnTimeout: true }), turnDeadlineMs);
        });
        return Promise.race([body(), deadline])
          // tide-timeout-burn-detection 1.1: the runner (scripts/tide-run-backlog.mjs)
          // kills the child at the SAME deadline and rejects with TURN_TIMEOUT.
          // Route that rejection into the same burn classifier instead of the
          // generic error path, or every real turn timeout would settle `failed`
          // and the continuation logic would stay dead code in production.
          .catch((err) => {
            if (err?.code === "TURN_TIMEOUT") return { __turnTimeout: true };
            throw err;
          })
          .finally(() => clearTimeout(deadlineTimer));
      };
      result = withSlot ? await withSlot(label, runWithDeadline) : await runWithDeadline();
      if (result && result.__turnTimeout) {
        // Burn detection, not clock execution (tide-timeout-burn-detection 1.1):
        // at the deadline, take the SAME progress sample the convergence path
        // uses. Progress-bearing turns continue on the ordinary continuation
        // machinery (bounded by maxRounds — every round spent here counts);
        // zero progress is burn, the current turn_timeout settle.
        //
        // Sampling is UNCONDITIONAL, the roundsCap===0 rollback switch included:
        // the spec MUST has no exemption, and writing {0,0} for a turn that did
        // change files makes the ledger report burn for work that happened. The
        // rollback switch still bounds the turn at one round — it stops the
        // convergence judgement, not the observation.
        const sample = await observe({
          cwd,
          attempt,
          round,
          task,
          baseSha: task[TASK_FIELDS.baseSha],
          fileWhitelist: task[TASK_FIELDS.fileWhitelist],
        }, probe);
        const progress = {
          changedFiles: Array.isArray(sample?.files) ? sample.files.length : 0,
          commits: Number.isFinite(sample?.commits) ? sample.commits : 0,
        };
        const burnVerdict = classifyTurnDeadline({ progress });
        const seen = {
          reason: typeof sample?.reason === "string" ? sample.reason : null,
          files: Array.isArray(sample?.files) ? sample.files.slice(0, 20) : [],
          commits: Number.isFinite(sample?.commits) ? sample.commits : null,
        };
        lastDeliverable = sample;
        lastVerdict = {
          verdict: "not_converged",
          reason: "turn_timeout",
          stopReason: "timeout",
          declaration: declaration.deliverable,
          deliverable: seen,
        };
        rounds.push({
          round,
          verdict: "not_converged",
          reason: "turn_timeout",
          stopReason: "timeout",
          timeoutMs: turnDeadlineMs,
          progress,
          deliverable: deliverableEvidence(sample),
          promptKind: round === 1 ? "task" : "continue",
          // "continued" must name a continuation that actually happens: a
          // progress-bearing timeout on the LAST round has no next round to
          // continue into — the event below would then be a lie in the ledger.
          continued: burnVerdict.verdict === "continue" && round < maxRounds,
        });
        if (burnVerdict.verdict !== "continue") {
          timedOut = true;
          break;
        }
        if (round >= maxRounds) break;
        // Progress-bearing: keep the SAME attempt alive. The next round's
        // buildTideContinuePrompt reads verdict.deliverable above, so the
        // worker is told exactly which files it already changed; the ledger
        // records the continuation for `tide ask` and the verify lane.
        recordTaskEvent(taskId, "task.turn_continued", {
          attempt,
          // proposal「记录 turn.continued 事件（含已改文件清单）」：detail 带
          // 清单本身，不只计数——`tide ask` 与 verify 卡从台账就能读到改了哪些文件。
          detail: { round, ...progress, files: seen.files, timeoutMs: turnDeadlineMs },
          now: Date.now(),
        });
        // A timed-out round produced no tail text. Stale priorText from an
        // earlier converged round would be presented as "上一轮末尾输出" in the
        // next prompt — text the just-timed-out round never wrote.
        priorText = null;
        continue;
      }

      if (result?.cancelled) {
        const settled = settleTask(taskId, {
          agent,
          reason: "cancelled",
          evidenceRef: { runner: runner.name ?? "acp", attempt, rounds, cancelled: true },
          now: Date.now(),
        });
        return { ok: settled.ok, status: settled.task?.status ?? "ready", attempt, reason: "cancelled", rounds, settled };
      }

      // The default probe is the one git read in tide-convergence: it judges
      // "did a WHITELISTED file change, or did the branch gain a commit since
      // the base". Both inputs live on the task, so they must ride in the
      // context — without them every real worktree reads as "no deliverable".
      lastDeliverable = roundsCap === 0 ? null : await observe({
        cwd,
        attempt,
        round,
        task,
        baseSha: task[TASK_FIELDS.baseSha],
        fileWhitelist: task[TASK_FIELDS.fileWhitelist],
      }, probe);
      lastVerdict = roundsCap === 0
        ? null
        : classifyConvergence({
          stopReason: result?.stopReason ?? null,
          deliverable: lastDeliverable,
          declaration,
        });

      const roundRecord = {
        round,
        verdict: lastVerdict?.verdict ?? null,
        reason: lastVerdict?.reason ?? "convergence_disabled",
        stopReason: lastVerdict?.stopReason ?? result?.stopReason ?? null,
        declaration: declaration.deliverable,
        deliverable: deliverableEvidence(lastDeliverable),
        promptKind: round === 1 ? "task" : "continue",
      };
      rounds.push(roundRecord);
      recordTaskEvent(taskId, "task.convergence", {
        attempt,
        detail: roundRecord,
        now: Date.now(),
      });

      if (!lastVerdict || lastVerdict.verdict !== "not_converged") break;
      priorText = typeof result?.text === "string" ? result.text : null;
    }

    // Record the worker's execution-session ids (facet chat / ACP / flotilla), so
    // `tide ask <taskId>` can resume into the exact worker conversation later.
    // The runner returns what it has; absent keys are simply not recorded.
    //
    // A flotilla worker does not hoist its ids to the result top level: worker-
    // slots.js attaches them under `detail.flotilla` (evidence from
    // flotillaEvidence(): sessionId / acpSessionId / acpxRecordId). Reading only
    // `result.flotillaSessionId` therefore made this event a dead channel in
    // production (review r4 should-fix #2). Both shapes are accepted so the
    // "three ids in one event" acceptance is reachable from a real round.
    const flotillaTurnDetail = result?.detail?.flotilla ?? null;
    const sessionDetail = {};
    if (result?.facetSessionId) sessionDetail.facetSessionId = result.facetSessionId;
    const flotillaSessionId = result?.flotillaSessionId ?? flotillaTurnDetail?.sessionId ?? null;
    if (flotillaSessionId) sessionDetail.flotillaSessionId = flotillaSessionId;
    const acpSessionId = result?.acpSessionId ?? flotillaTurnDetail?.acpSessionId ?? null;
    if (acpSessionId) sessionDetail.acpSessionId = acpSessionId;
    if (Object.keys(sessionDetail).length > 0) {
      // 会话锚已提前落账（tide-interrupted-task-resume A2）：runner 在轮内就把
      // facetSessionId 写成 task.session 了（facet chat 一开 session 就写），这里
      // 只补**台账里还没有的**那些 id——否则每轮会多一行等价的 task.session 噪音，
      // 读面还要在重复行里挑「哪条是锚」。读不到事件面就照旧整条写（不回退成漏记）。
      let already = [];
      try { already = listTaskEvents(taskId) ?? []; } catch { already = []; }
      const fresh = newSessionKeysOf({ sessionDetail, existingEvents: already });
      if (Object.keys(fresh).length > 0) {
        if (evalCtx && typeof evalCtx === "object") {
          fresh.sysSha = evalCtx.sysSha ?? null;
          fresh.harness = evalCtx.harness ?? null;
          fresh.model = result?.model ?? evalCtx.model ?? null;
        } else if (result?.model != null) {
          fresh.model = result.model;
        }
        if (result?.usage != null) fresh.usage = result.usage;
        if (result?.cost != null) fresh.cost = result.cost;
        recordTaskEvent(taskId, "task.session", { attempt, detail: fresh, now: Date.now() });
      }
    }

    const evidenceBase = {
      runner: runner.name ?? "acp",
      attempt,
      rounds,
      convergence: lastVerdict ? {
        verdict: lastVerdict.verdict,
        reason: lastVerdict.reason,
        stopReason: lastVerdict.stopReason,
        declaration: lastVerdict.declaration,
      } : null,
      deliverable: deliverableEvidence(lastDeliverable),
      stopReason: result?.stopReason ?? null,
      text: typeof result?.text === "string" ? result.text.slice(0, 1000) : null,
      usage: result?.usage ?? null,
      model: result?.model ?? null,
      ...(evalCtx && typeof evalCtx === "object" ? { evalCtx } : {}),
      cwd,
    };

    if (lastVerdict?.verdict === "not_converged") {
      // Rounds exhausted without a deliverable: closed, re-runnable, and
      // explicitly NOT a quality failure — that stays the gate's call. A turn
      // that hit the per-turn deadline settles with reason `incomplete` (a
      // TERMINAL_REASON — the ledger's closed set) but carries `turnOutcome:
      // "turn_timeout"` in evidence so an operator can tell "ran long and was
      // cut" from "ran but did not converge".
      const timedOutReason = timedOut || lastVerdict.reason === "turn_timeout";
      const reason = "incomplete";
      const label = timedOutReason ? settleReasonLabel("turn_timeout") : settleReasonLabel("incomplete");
      const settled = settleTask(taskId, {
        agent,
        reason,
        evidenceRef: {
          ...evidenceBase,
          label,
          ...(timedOutReason ? { turnOutcome: "turn_timeout", turnDeadlineMs } : {}),
        },
        now: Date.now(),
      });
      return {
        ok: false,
        stage: timedOutReason ? "turn_timeout" : "convergence",
        reason,
        turnOutcome: timedOutReason ? "turn_timeout" : null,
        label,
        status: settled.task?.status ?? "ready",
        attempt,
        result,
        rounds,
        convergence: lastVerdict,
        settled,
        heartbeats: heartbeatCount,
      };
    }

    // Gate wiring: only a CONVERGED turn is judged here. An inconclusive
    // observation (no cwd, not a git worktree) and the convergence-off rollback
    // both keep the old settle-ok path — the gate never turns "could not
    // observe" into a verdict.
    const shouldGate = gateWire !== false
      && gateWireEnabled()
      && lastVerdict?.verdict === "converged";
    let gate = null;
    if (shouldGate) {
      const gateEvidence = collectGateEvidence({ result, deliverable: lastDeliverable, cwd });
      const probes = await gateProbesOf({
        task,
        evidence: gateEvidence,
        cwd,
        openspecRoot,
        ciVerdictFile,
        given: gateProbes,
      });
      try {
        gate = await runTideGate({ task, evidence: gateEvidence, probes });
      } catch (err) {
        // A probe that throws judged nothing; unknown keeps the task out of
        // done without pretending a check failed.
        gate = unjudgeableGate(task, err);
      }
      // Durable audit of what the gate saw. completeTask writes its own gate
      // summary into evidence_ref next, so this event is the only surviving
      // copy of the evidence itself.
      recordTaskEvent(taskId, "task.gate", {
        attempt,
        // codeOrigin names the tree that judged (source | bundle). Computed
        // from THIS module's URL: in the installed bundle it is the inlined
        // dist/facet.js; a source tree keeps server/tide-dispatch.js.
        detail: gateEventDetail(gate, gateEvidence, byRole, codeOriginOf(import.meta.url)),
        now: Date.now(),
      });
      // The settle evidence carries the verdict too: a card that ends
      // `env_gated_pending` is never written by completeTask, so evidence_ref is
      // the only place a reader (tide-run-backlog / `tide status`) can see it.
      // eval delta 豁免（tide-* merge 卡）：waive 不是无声的 pass —— 记一条台账事件。
      const evalDeltaCheck = Array.isArray(gate.checks) ? gate.checks.find((c) => c?.id === "eval-delta") : null;
      if (evalDeltaCheck?.evidence?.waived === true) {
        try {
          recordTaskEvent(taskId, "task.eval_delta_waived", {
            attempt,
            detail: { byRole, source: evalDeltaCheck.evidence.source ?? "env", verdict: gate.verdict },
            now: Date.now(),
          });
        } catch { /* 事件失败不阻塞 */ }
      }
      evidenceBase.gateVerdict = gate.verdict;
      if (gate.envGatedPending) evidenceBase.envGatedPending = gate.envGatedPending;
    }

    const settled = settleTask(taskId, {
      agent,
      reason: "ok",
      evidenceRef: evidenceBase,
      now: Date.now(),
    });
    const settledResult = {
      ok: settled.ok,
      status: settled.task?.status ?? null,
      attempt,
      result,
      settled,
      rounds,
      convergence: lastVerdict,
      heartbeats: heartbeatCount,
    };
    if (!gate) return settledResult;
    if (!settled.ok) {
      // The claim was already closed (late settle); the gate verdict is kept
      // for the caller but nothing may be completed from a lost claim.
      return { ...settledResult, ok: false, stage: "settle", gate };
    }

    // D2 (3.2): the fourth verdict. completeTask only accepts pass|fail|unknown,
    // and feeding it `pass` here would record a done that the gate never gave —
    // the exact fake green this change exists to remove. So the codeable half is
    // recorded as verified and the task stays `ready`: the wave may advance on
    // the codeable work (which is what `env_gated_pending` licenses), while the
    // device tail keeps its tasks.md boxes unticked for the real-device round.
    if (gate.verdict === ENV_GATED_PENDING) {
      recordTaskEvent(taskId, "task.env_gated_pending", {
        attempt,
        detail: {
          verdict: gate.verdict,
          codeableVerified: gate.codeableVerified === true,
          envGatedTaskIds: gate.envGatedPending?.taskIds ?? [],
          completesAt: "real_device_or_ci_round",
        },
        now: Date.now(),
      });
      // The claim is already closed by the settle above, and that settle wrote
      // evidenceBase (which now carries gateVerdict/envGatedPending). No second
      // settle, no completeTask: the task stays `ready`, which is the only
      // ledger state that says "not done, not failed" at once.
      return {
        ...settledResult,
        // `ok:false` = "not done"; `advanced:true` = "the codeable half passed,
        // go ahead". Nothing here is a pass, and nothing here is a failure.
        ok: false,
        stage: ENV_GATED_PENDING,
        verdict: gate.verdict,
        advanced: gate.codeableVerified === true,
        pendingEnvGated: gate.envGatedPending?.taskIds ?? [],
        gate,
        gateSettlement: { ok: false, code: "LEFT_READY_ENV_GATED_PENDING", status: settledResult.status },
      };
    }

    const completed = completeTask(taskId, { gate, now: Date.now() });
    const finalStatus = completed.task?.status ?? settledResult.status;
    if (!completed.ok) {
      return {
        ...settledResult,
        ok: false,
        stage: "gate",
        code: completed.code ?? null,
        status: finalStatus,
        gate,
        gateSettlement: completed,
      };
    }
    return { ...settledResult, status: finalStatus, gate, gateSettlement: completed };
  } catch (err) {
    // 5.4: an escalated supervisor (every recovery tier exhausted) is NOT a
    // quality failure and NOT a pass — settle `blocked` and keep the recovery
    // trail in evidence so a reader can see which tiers ran and which were
    // skipped by capability.
    if (err?.code === "TURN_ESCALATED") {
      recordTaskEvent(taskId, "task.recovery", {
        attempt,
        detail: { ...(err.recovery ?? {}), rounds: rounds.length },
        now: Date.now(),
      });
      const settled = settleTask(taskId, {
        agent,
        reason: "blocked",
        evidenceRef: { runner: runner.name ?? "acp", attempt, supervisor: err.recovery ?? null, rounds },
        now: Date.now(),
      });
      return { ok: false, stage: "supervisor_escalated", attempt, reason: "blocked", error: String(err?.message ?? err), rounds, settled };
    }
    const reason = reasonOf(err);
    const settled = settleTask(taskId, {
      agent,
      reason,
      evidenceRef: { runner: runner.name ?? "acp", attempt, error: String(err?.message ?? err), code: err?.code ?? null, rounds },
      now: Date.now(),
    });
    return { ok: false, stage: "run", attempt, reason, error: String(err?.message ?? err), rounds, settled };
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  }
}

/**
 * Dispatch offered tasks in card order. `limit` bounds this turn (the pool's
 * cap usually supplies it); each task gets its own session/claim/attempt.
 */
export async function dispatchOffered({
  waveId,
  agent = "tide-worker",
  runner,
  limit = 1,
  cwdForTask = null,
  withSlot = null,
  heartbeatMs = HEARTBEAT_MS,
  turnDeadlineMs = turnDeadlineFromEnv(),
  convergenceRounds = convergenceRoundsFromEnv(),
  byRole = "implementer",
  probe = probeDeliverable,
  gateWire = null,
  gateProbes = {},
  openspecRoot = null,
  ciVerdictFile = null,
} = {}) {
  const offers = listTaskOffers(waveId).slice(0, Math.max(0, limit));
  const results = [];
  for (const task of offers) {
    const cwd = typeof cwdForTask === "function" ? cwdForTask(task) : null;
    results.push(await dispatchTask({
      taskId: task.taskId,
      agent,
      runner,
      cwd,
      workbenchRef: null, // derived from cwd inside dispatchTask (lane worktree, not repo root)
      workbenchHolder: agent,
      withSlot,
      heartbeatMs,
      turnDeadlineMs,
      convergenceRounds,
      byRole,
      probe,
      gateWire,
      gateProbes,
      openspecRoot,
      ciVerdictFile,
    }));
  }
  return { ok: true, waveId, dispatched: results.length, results };
}

/** Close expired attempts and return them to `ready` (attempt unchanged; next claim +1). */
export function reapWave(waveId, { now = Date.now() } = {}) {
  const reaped = reapStaleTasks({ now });
  return { ...reaped, waveId, tasks: reaped.closed.map((c) => c.taskId) };
}

/** Explicit assignment is the only exception to task-only dispatch. */
export function assignWaveTask(taskId, { agent, reason } = {}) {
  return assignTask(taskId, { agent, reason });
}
