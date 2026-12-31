// FACET generic dispatch kernel.
//
// Owns the pack-agnostic lifecycle: planOffers -> claim -> start -> heartbeat ->
// runner turn(s) -> converge -> gate -> settle -> complete, plus slot injection.
// It never imports a Tide module: domain behavior (prompt/continuation,
// deliverable probe, convergence classifier, gate/probes, role defaults) comes
// from a registered dispatch pack adapter.
//
// Compatibility: the default pack id remains `tide` because Tide is the first
// registered pack; hosts that register another pack pass `pack: "<id>"` or an
// adapter object explicitly.

import path from "node:path";
import {
  getWaveLedger,
  getTask,
  listTaskLedger,
  listTaskOffers,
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
} from "../../../lib/wave-ledger.js";
import { HEARTBEAT_MS } from "../../../lib/turn-claim.js";
import { TASK_FIELDS, TASK_ID_FIELD } from "./task-fields.js";

const DISPATCH_FORBIDDEN = ["role", "post", "persona", "agentId", "preset"];
const IN_FLIGHT = ["offered", "leased", "running"];
const DEFAULT_TURN_DEADLINE_MS = 20 * 60 * 1000;

const DISPATCH_PACKS = new Map();

/** Register a domain execution pack adapter used by dispatchTask/dispatchOffered. */
export function registerDispatchPack(pack) {
  if (!pack || typeof pack !== "object") throw new Error("FACET_DISPATCH_PACK_REQUIRED");
  const id = String(pack.id ?? "").trim();
  if (!id) throw new Error("FACET_DISPATCH_PACK_ID_REQUIRED");
  const normalized = { ...pack, id };
  DISPATCH_PACKS.set(id, normalized);
  for (const alias of Array.isArray(pack.aliases) ? pack.aliases : []) {
    const a = String(alias ?? "").trim();
    if (a) DISPATCH_PACKS.set(a, normalized);
  }
  return normalized;
}

export function getDispatchPack(id) {
  return DISPATCH_PACKS.get(String(id ?? "").trim()) ?? null;
}

export function listDispatchPacks() {
  const seen = new Map();
  for (const pack of DISPATCH_PACKS.values()) seen.set(pack.id, pack);
  return [...seen.values()];
}

/** Test/embedding helper: forget all registered pack adapters. */
export function clearDispatchPacks() {
  DISPATCH_PACKS.clear();
}

function resolveDispatchPack(pack = null) {
  if (pack && typeof pack === "object") return pack;
  const id = String(pack ?? process.env.FACET_DISPATCH_DEFAULT_PACK ?? "tide").trim() || "tide";
  const found = DISPATCH_PACKS.get(id);
  if (found) return found;
  const err = new Error(`FACET_DISPATCH_PACK_NOT_REGISTERED: ${id}`);
  err.code = "FACET_DISPATCH_PACK_NOT_REGISTERED";
  throw err;
}

/** Per-task pack declaration: card.source.facet.dispatchPack. Explicit dispatch arg still wins. */
export function dispatchPackIdOf(task) {
  const raw = task?.card?.source?.facet?.dispatchPack;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function assertTaskOnly(opts) {
  const hit = DISPATCH_FORBIDDEN.find((k) => k in opts);
  if (hit) throw new Error(`TIDE_DISPATCH_TAKES_TASKS_ONLY / FACET_DISPATCH_TAKES_TASKS_ONLY: dispatch is by task card, refusing '${hit}'`);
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
  if (!wave) throw new Error(`FACET_WAVE_UNKNOWN: ${waveId}`);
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


function defaultBuildPrompt(task) {
  const card = task?.card ?? {};
  return String(card?.input?.prompt ?? card?.prompt ?? card?.title ?? task?.taskId ?? "");
}

function defaultBuildContinuePrompt(task, { round = 1, verdict = null, priorText = null } = {}) {
  const parts = [defaultBuildPrompt(task)];
  if (round > 1) parts.push(`\n继续第 ${round} 轮。`);
  if (verdict?.reason) parts.push(`上一轮判定：${verdict.verdict}/${verdict.reason}`);
  if (priorText) parts.push(`上一轮末尾输出：\n${String(priorText).slice(-1000)}`);
  return parts.filter(Boolean).join("\n");
}

function defaultDeclarationOf() {
  return { deliverable: null };
}

function defaultClassifyConvergence({ stopReason = null } = {}) {
  return { verdict: "converged", reason: null, stopReason, declaration: null };
}

function defaultProbeDeliverable() {
  return { observed: null, reason: "no_deliverable_probe" };
}

function defaultSettleReasonLabel(reason) {
  return reason;
}

function defaultCollectGateEvidence({ result = null } = {}) {
  return { result };
}

function defaultGateProbesOf({ given = {} } = {}) {
  return { ...given };
}

function defaultUnjudgeableGate(task, err, checks = []) {
  const reason = `gate run failed: ${String(err?.message ?? err)}`;
  const ids = Array.isArray(checks) ? checks : [];
  const rows = ids.map((id) => ({ id, status: "unknown", reason, evidence: null }));
  return { ok: false, verdict: "unknown", checks: rows, missing: [...ids], taskId: task?.[TASK_ID_FIELD] ?? null, error: reason };
}

function defaultGateEventDetail(gate, evidence = {}, byRole = "implementer") {
  return {
    byRole,
    verdict: gate?.verdict ?? null,
    missing: gate?.missing ?? [],
    checks: Array.isArray(gate?.checks) ? gate.checks : [],
    evidence: {
      changedFiles: Array.isArray(evidence?.changedFiles) ? evidence.changedFiles.slice(0, 50) : null,
      exitCode: evidence?.exitCode ?? null,
      workspace: evidence?.workspace ?? null,
      output: typeof evidence?.output === "string" ? evidence.output.slice(0, 300) : null,
    },
  };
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

/** Round cap: pack default, clamped, 0 = the documented rollback switch. */
function normalizeRounds(value, pack = null) {
  const n = Number(value);
  const fallback = Number.isFinite(Number(pack?.defaultConvergenceRounds)) ? Number(pack.defaultConvergenceRounds) : 3;
  const max = Number.isFinite(Number(pack?.maxConvergenceRounds)) ? Number(pack.maxConvergenceRounds) : 10;
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(max, Math.floor(n));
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
  agent = null,
  pack = null,
  runner,
  cwd = null,
  workbenchRef = null,
  workbenchHolder = null,
  turnRef = null,
  withSlot = null,
  heartbeatMs = HEARTBEAT_MS,
  turnDeadlineMs = null,
  convergenceRounds = null,
  byRole = "implementer",
  evalCtx = null,
  claimMode = null,
  policySha = null,
  probe = null,
  gateWire = null,
  gateProbes = {},
  openspecRoot = null,
  ciVerdictFile = null,
  now = Date.now(),
  ...opts
} = {}) {
  assertTaskOnly(opts);
  if (!taskId) throw new Error("FACET_DISPATCH_TASK_ID_REQUIRED");
  if (!runner || typeof runner.runTask !== "function") throw new Error("FACET_DISPATCH_RUNNER_REQUIRED");
  const taskRow = getTask(taskId);
  const dispatchPack = resolveDispatchPack(pack ?? dispatchPackIdOf(taskRow));
  agent = agent ?? dispatchPack.defaultAgent ?? "facet-worker";
  turnDeadlineMs = turnDeadlineMs == null
    ? (typeof dispatchPack.turnDeadlineFromEnv === "function" ? dispatchPack.turnDeadlineFromEnv() : DEFAULT_TURN_DEADLINE_MS)
    : turnDeadlineMs;
  convergenceRounds = convergenceRounds == null
    ? (typeof dispatchPack.convergenceRoundsFromEnv === "function" ? dispatchPack.convergenceRoundsFromEnv() : (dispatchPack.defaultConvergenceRounds ?? 3))
    : convergenceRounds;
  probe = probe ?? dispatchPack.probeDeliverable ?? defaultProbeDeliverable;
  const classify = typeof dispatchPack.classifyConvergence === "function" ? dispatchPack.classifyConvergence : defaultClassifyConvergence;
  const labelOf = typeof dispatchPack.settleReasonLabel === "function" ? dispatchPack.settleReasonLabel : defaultSettleReasonLabel;

  // The claim names the lane the card runs as (implementer / reviewer /
  // verifier) by reading the card's own declaration; a card that declares no
  // role keeps the ledger's historical "worker" default (the field is omitted,
  // not overwritten). A role is NEVER a dispatch argument — see
  // TIDE_DISPATCH_TAKES_TASKS_ONLY above.
  const claimRole = typeof dispatchPack.taskRoleOf === "function" ? dispatchPack.taskRoleOf(taskRow) : null;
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
  const prompt = (typeof dispatchPack.buildPrompt === "function" ? dispatchPack.buildPrompt : defaultBuildPrompt)(task, { taskId, attempt });
  const declaration = (typeof dispatchPack.declarationOf === "function" ? dispatchPack.declarationOf : defaultDeclarationOf)(task);
  const roundsCap = normalizeRounds(convergenceRounds, dispatchPack);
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
            console.error(`[facet-dispatch] ${taskId}: heartbeat failed (${err?.code ?? err?.message ?? err}) — continuing; lease expiry will surface at the gate`);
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
        : (typeof dispatchPack.buildContinuePrompt === "function" ? dispatchPack.buildContinuePrompt : defaultBuildContinuePrompt)(task, { round, verdict: lastVerdict, priorText });
      const label = `${dispatchPack.id}:${taskId}:r${round}`;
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
        : classify({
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
      const label = timedOutReason ? labelOf("turn_timeout") : labelOf("incomplete");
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
      && (typeof dispatchPack.gateWireEnabled === "function" ? dispatchPack.gateWireEnabled() : true)
      && typeof dispatchPack.runGate === "function"
      && lastVerdict?.verdict === "converged";
    let gate = null;
    if (shouldGate) {
      const collectEvidence = typeof dispatchPack.collectGateEvidence === "function" ? dispatchPack.collectGateEvidence : defaultCollectGateEvidence;
      const gateEvidence = collectEvidence({ result, deliverable: lastDeliverable, cwd });
      const buildProbes = typeof dispatchPack.gateProbesOf === "function" ? dispatchPack.gateProbesOf : defaultGateProbesOf;
      const probes = await buildProbes({
        task,
        evidence: gateEvidence,
        cwd,
        openspecRoot,
        ciVerdictFile,
        given: gateProbes,
      });
      try {
        gate = await dispatchPack.runGate({ task, evidence: gateEvidence, probes, pack: dispatchPack.id });
      } catch (err) {
        // A probe that throws judged nothing; unknown keeps the task out of
        // done without pretending a check failed.
        gate = typeof dispatchPack.unjudgeableGate === "function" ? dispatchPack.unjudgeableGate(task, err) : defaultUnjudgeableGate(task, err, dispatchPack.gateChecks);
      }
      // Durable audit of what the gate saw. completeTask writes its own gate
      // summary into evidence_ref next, so this event is the only surviving
      // copy of the evidence itself.
      recordTaskEvent(taskId, "task.gate", {
        attempt,
        // codeOrigin names the tree that judged (source | bundle). Computed
        // from THIS module's URL: in the installed bundle it is the inlined
        // dist/facet.js; a source tree keeps server/tide-dispatch.js.
        detail: typeof dispatchPack.gateEventDetail === "function" ? dispatchPack.gateEventDetail(gate, gateEvidence, byRole, import.meta.url) : defaultGateEventDetail(gate, gateEvidence, byRole),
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
    const envGatedPending = dispatchPack.envGatedPending ?? "env_gated_pending";
    if (gate.verdict === envGatedPending) {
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
        stage: envGatedPending,
        verdict: gate.verdict,
        advanced: gate.codeableVerified === true,
        pendingEnvGated: gate.envGatedPending?.taskIds ?? [],
        gate,
        gateSettlement: { ok: false, code: "LEFT_READY_ENV_GATED_PENDING", status: settledResult.status },
      };
    }

    // The ledger cannot assume Tide's four check ids for another pack: a pack
    // may declare its own required set, else the checks the gate itself names.
    const requiredChecks = Array.isArray(dispatchPack.gateChecks) && dispatchPack.gateChecks.length > 0
      ? dispatchPack.gateChecks
      : [...new Set((Array.isArray(gate.checks) ? gate.checks : []).map((c) => c?.id).filter((id) => typeof id === "string" && id.trim()))];
    const completed = completeTask(taskId, { gate, requiredChecks, now: Date.now() });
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
  agent = null,
  pack = null,
  runner,
  limit = 1,
  cwdForTask = null,
  withSlot = null,
  heartbeatMs = HEARTBEAT_MS,
  turnDeadlineMs = null,
  convergenceRounds = null,
  byRole = "implementer",
  probe = null,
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
      pack,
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
