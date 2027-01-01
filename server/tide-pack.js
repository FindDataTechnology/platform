// Tide coding pack adapter for the FACET dispatch kernel.
//
// Tide is the first (coding) execution pack: it owns the coding task card
// vocabulary, coding prompt/continuation, worktree convergence probe, Tide
// gates/probes and Tide role defaults. The generic dispatch lifecycle
// (claim -> start -> heartbeat -> runner -> converge -> gate -> settle) lives
// in packages/facet-runtime/src/dispatch.js; this file only plugs Tide into it.

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { registerDispatchPack } from "../packages/facet-runtime/src/dispatch.js";

const requireNode = createRequire(import.meta.url);
import { completeTask, createTask } from "../lib/wave-ledger.js";
import { buildTidePrompt, buildTideContinuePrompt, readTideTaskCard } from "./tide-task-card.js";
import { TASK_FIELDS, TASK_ID_FIELD } from "./tide-task-fields.js";
import { TIDE_CARD_KIND_FIELD, TIDE_CARD_NEEDS_FIELD, TIDE_CARD_ROLE_FIELD } from "./tide-task-plan.js";
import {
  runTideGate,
  TIDE_GATE_CHECKS,
  ENV_GATED_PENDING,
  UNPAIRED_CROSS_REPO,
  evaluateCrossRepoPairing,
  collectGateEvidence,
  gateEventDetail,
  codeOriginOf,
} from "./tide-gate.js";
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
        if (decl?.ok && Array.isArray(decl.scenarios) && decl.scenarios.length > 0) {
          // Change-level scenarios are evidence about the WHOLE delivery. Applying
          // them to every card deadlocks a multi-card chain (1.1 waits on a
          // scenario only the terminal card can satisfy, while the terminal card
          // needs 1.1). Both dispatch and regate share this placement rule.
          const own = Array.isArray(t?.acceptance) ? t.acceptance : [];
          if (own.length === 0) return decl.scenarios;
          const { cardMayCarryChangeScenarios } = requireNode("../lib/plan-terminal.js");
          const { loadTaskPlanFile } = requireNode("./tide-task-plan.js");
          let planTasks = [];
          try { planTasks = loadTaskPlanFile(path.join(dir, "tasks.yaml"), { changeId }).tasks ?? []; } catch { planTasks = []; }
          const tid = String(t?.taskId ?? "");
          const cardId = tid.includes("--") ? tid.slice(tid.lastIndexOf("--") + 2) : "";
          return cardMayCarryChangeScenarios(cardId, planTasks) ? decl.scenarios : [];
        }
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

/** The coding pack adapter registered into the FACET dispatch kernel as `tide`. */
export const tideDispatchPack = {
  id: "tide",
  aliases: ["coding"],
  defaultAgent: "tide-worker",
  defaultConvergenceRounds: DEFAULT_CONVERGENCE_ROUNDS,
  maxConvergenceRounds: MAX_CONVERGENCE_ROUNDS,
  buildPrompt: (task) => buildTidePrompt(task.card),
  buildContinuePrompt: (task, { round, verdict, priorText }) => buildTideContinuePrompt(task.card, { round, verdict, priorText }),
  declarationOf,
  classifyConvergence,
  probeDeliverable,
  convergenceRoundsFromEnv,
  turnDeadlineFromEnv,
  settleReasonLabel,
  taskRoleOf,
  gateWireEnabled,
  collectGateEvidence,
  gateProbesOf,
  runGate: runTideGate,
  gateChecks: TIDE_GATE_CHECKS,
  envGatedPending: ENV_GATED_PENDING,
  gateEventDetail: (gate, evidence, byRole) => gateEventDetail(gate, evidence, byRole, codeOriginOf(import.meta.url)),
  unjudgeableGate,
};

// A pack registers itself when loaded; facet hosts import this adapter at the
// composition root. The registry is idempotent, so the legacy tide-dispatch
// facade can re-export the adapter without double-registering side effects.
registerDispatchPack(tideDispatchPack);
