// The host half of the work route (change adopt-facet-work-route).
//
// The kernel owns task identity, state, rhythm and settlement (fifth route).
// This cell owns:
//   · the work engine instance for this user root (one store per cell),
//   · a `bindings` table (taskId → preset / session / cluster / slot) that is
//     the ONLY host-side persistence — never status or next_run,
//   · the one driver that advances `tick(now)` (no second clock),
//   · the jobs.json importer (dry-run + idempotent apply), and
//   · the execution-state ⇄ task-state mapping / read labels.
//
// The executor never settles: it hands the turn to the host runner and returns
// `{deferred:true}`; the runner calls `complete(id,{evidence})` when the turn
// ends, so the verdict still comes from the kernel's evidence evaluation.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  WORK_STATES,
  cadencePeriodMs,
  createWorkEngine,
  createWorkStore,
  nextOccurrence,
  occurrencesBetween,
  parseCadence,
} from "../packages/facet-kernel/src/index.js";
import { atomicWriteJsonSync, readJsonOr } from "../lib/persistence.js";

/** Execution state (this engine) → task state (work-route closed set). */
export const EXECUTION_TO_TASK_STATE = Object.freeze({
  queued: "pending",
  running: "working",
  done: "committed",
  failed: "predicate_failed",
  interrupted: "abandoned",
  skipped: "predicate_failed",
});

/** Task state → the user-facing five-ish labels (experience, not contract). */
export const TASK_STATE_TO_READ_LABEL = Object.freeze({
  pending: "queued",
  leased: "queued",
  working: "running",
  produced: "running",
  committed: "completed",
  predicate_failed: "failed",
  abandoned: "interrupted",
  not_executed: "expired",
});

export const READ_LABELS = Object.freeze(["queued", "running", "completed", "failed", "expired", "interrupted"]);

const SIX_HOURS = 6 * 60 * 60 * 1000;
const BINDING_FIELDS = [
  // Who paused this row ('operator' vs 'fleet'). Fleet reconcile must NOT
  // auto-resume an operator pause; without this field the marker vanished at
  // the read face and restaff resumed operator-parked tasks (2026-12-12).
  "pausedBy",
  "preset",
  "targetType",
  "sessionId",
  "sessionTitle",
  "clusterId",
  "clusterName",
  "agentCount",
  "targetAgents",
  "carrier",
  "packId",
  "workbench",
  "concurrency",
  "executionPolicy",
  "projectId",
  "flow",
  "card",
  "origin",
  "sourceTag",
  "humanPriority",
  "createdAt",
  "trigger",
  "type",
  "cron",
  "interval",
  "anchor",
  "when",
  "tz",
  "maxRuns",
  // 打断留痕（fix-interrupted-turn-event-on-restart）：宿主执行事实，不是任务状态。
  // 内核只回答「这行现在是 abandoned」；「哪次重启发现它被打断」与「回合事件是否
  // 已补记」必须跨重启保留，否则每次开机都会刷新检测时刻、重复记账。
  "interruptedAt",
  "interruptionRecordedAt",
];

/**
 * 遗留记录的 trigger 词。比 trigger 更老的存储没有这个键（旧 task-engine 的
 * loadTasks 把缺省当 "schedule"），所以缺省看 type：只有显式的 recurring/once
 * 才是节奏任务。缺 type 的记录保持 6.1 的 manual 读法——它可能是一次性人工
 * 点火（`when` 已过也不能被当成过期终态），宿主不替它发明节奏。
 */
export function triggerOf(record) {
  if (!record || typeof record !== "object") return null;
  if (record.trigger) return record.trigger;
  return record.type === "recurring" || record.type === "once" ? "schedule" : "manual";
}

/**
 * Legacy jobs.json record → task state. `status` is the schedule-side word and
 * `state` the execution-side word; the task state is derived from the stronger
 * of the two, never persisted as a second state.
 */
export function mapLegacyRecord(record) {
  if (!record || typeof record !== "object") return { taskState: null, label: "invalid", source: "record" };
  if (triggerOf(record) !== "schedule") return { taskState: null, label: "excluded", source: "trigger" };
  // A retired schedule's status wins: `expired` is a designed terminal state,
  // and `completed` (including the max-runs cap) is committed even when the
  // final round failed (spec: finite runs close themselves out).
  if (record.status === "expired") return { taskState: "not_executed", label: "expired", source: "status" };
  if (record.status === "completed") return { taskState: "committed", label: "completed", source: "status" };
  if (record.state === "done") return { taskState: "committed", label: "completed", source: "execution" };
  if (record.state === "failed" || record.state === "skipped") return { taskState: "predicate_failed", label: "failed", source: "execution" };
  if (record.state === "interrupted") return { taskState: "abandoned", label: "interrupted", source: "execution" };
  if (record.state === "queued") return { taskState: "pending", label: "queued", source: "execution" };
  if (record.state === "running") return { taskState: "working", label: "running", source: "execution" };
  if (record.status === "paused" || record.status === "scheduled" || record.status === "manual" || record.status == null) {
    return { taskState: "pending", label: "queued", source: "status" };
  }
  return { taskState: null, label: "unmapped", source: "status" };
}

export function mapExecutionState(state) {
  const mapped = EXECUTION_TO_TASK_STATE[state];
  if (!mapped) throw new Error(`execution state '${state}' has no work-route mapping (legal: ${Object.keys(EXECUTION_TO_TASK_STATE).join(", ")})`);
  return mapped;
}

/**
 * 一条遗留记录是不是「停机时还在跑」的执行。执行态词 running/interrupted 是旧
 * engine 的在场词；`status` 是排期侧的词（expired/completed 是设计终态，优先，
 * 与 mapLegacyRecord 同一优先级）。返回 "running"（本次载入仍在跑）/ "interrupted"
 * （早已落成 interrupted）/ null。
 */
export function legacyCrashWord(record) {
  if (!record || typeof record !== "object") return null;
  if (record.status === "expired" || record.status === "completed") return null;
  if (record.paused === true) return null;
  if (record.state === "running") return "running";
  if (record.state === "interrupted") return "interrupted";
  // 比 state 更老的存储：执行态从没落过盘，只有 status 停在 running。
  if (record.state == null && record.status === "running") return "running";
  return null;
}

export function toReadLabel(state) {
  if (!WORK_STATES.includes(state)) throw new Error(`task state '${state}' is outside the closed set`);
  return TASK_STATE_TO_READ_LABEL[state];
}

/**
 * 「arm 不出来的排期」不是写面拒绝。旧调度器（node-schedule）对坏时区**不抛**：
 * 记录留在册上、status 停在 scheduled、下一次触发永远不来（2026-11-15 线上
 * job_1793545719158_u4ar00 的形状）。写面拒绝（6 段 cron 等）仍是"不入册"；
 * 只有「表达式能解析、时区解析不出下一次触发」这一类必须入册并显式报错。
 */
export function armErrorOf(cadence, now = Date.now()) {
  if (!cadence || cadence.status !== "rejected") return null;
  if (!/invalid timezone/.test(String(cadence.reason ?? ""))) return null;
  return { message: `schedule would never fire: ${cadence.reason}`, at: iso(now) };
}

/** 内核读面 → 旧排期侧 status 词（读面契约：scheduled/paused/error/expired/completed/failed/interrupted）。 */
function scheduleStatusOf(task, binding) {
  if (task.paused === true) return "paused";
  if (binding?.armError) return "error";
  switch (task.state) {
    case "not_executed": return "expired";
    case "committed": return "completed";
    case "predicate_failed": return "failed";
    case "abandoned": return "interrupted";
    case "working":
    case "leased":
    case "produced": return "running";
    default: return "scheduled";
  }
}

function bindingOf(record) {
  const out = {};
  for (const key of BINDING_FIELDS) {
    if (record[key] !== undefined) out[key] = record[key];
  }
  // Explicitly forbidden: a second task state / schedule copy.
  delete out.status;
  delete out.nextRun;
  delete out.runs;
  return out;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

/**
 * Translate a legacy jobs.json record into a kernel cadence declaration.
 * Relative delays are resolved by the caller before this point; interval rules
 * stay intervals (never folded into cron). Returns null for manual tasks.
 */
export function cadenceInputFromJob(job, { catchup = true, now = Date.now() } = {}) {
  if (!job || triggerOf(job) !== "schedule") return { status: "excluded", reason: "manual task — no cadence" };
  const notes = [];
  const input = {};
  if (job.cron) {
    input.cron = job.cron;
    input.tz = job.tz || "UTC";
    if (!job.tz) notes.push("tz was null; declared UTC explicitly");
  } else if (job.interval) {
    input.every = { number: job.interval.number, unit: job.interval.unit };
    input.anchor = job.anchor || job.createdAt;
    if (!job.anchor) notes.push("anchor missing; used createdAt");
    if (!input.anchor) return { status: "rejected", reason: "interval has neither anchor nor createdAt" };
  } else if (job.when) {
    input.at = job.when;
  } else {
    return { status: "rejected", reason: "no cadence form (cron/interval/when all absent)" };
  }
  if (job.maxRuns != null) input.maxRuns = job.maxRuns;
  if (job.paused === true) input.paused = true;
  if (catchup && job.cron && !job.paused) {
    try {
      const period = cadencePeriodMs(parseCadence({ ...input }), now);
      if (period != null) {
        input.missPolicy = "catchUpOnce";
        input.toleranceMs = Math.max(2 * period, SIX_HOURS);
        notes.push(`catch-up tolerance ${input.toleranceMs}ms (2×period, 6h floor)`);
      }
    } catch {
      notes.push("catch-up not declared: period could not be derived");
    }
  }
  try {
    const parsed = parseCadence(input);
    return { status: "accepted", cadence: parsed, input, notes };
  } catch (err) {
    return {
      status: "rejected",
      reason: err?.message || String(err),
      legal: err?.details?.legal ?? null,
      suggestion: "declare one of cron(+tz) | at(ISO) | every(N,unit,anchor)",
      notes,
    };
  }
}

/**
 * Declare clock for a migrated recurring record. A gap recorded in jobs.json
 * happened while THIS host was down: declaring the task as of its last run
 * arms the first missed window, so the kernel's first tick is what evaluates
 * the gap (one make-up inside tolerance; missed ledger + explicit alert
 * outside) instead of silently forgiving it by arming the next future slot.
 * A record that never ran (or a one-shot) has no gap to replay → declare now.
 */
export function importAnchorMs(record, now = Date.now()) {
  if (!record || record.type === "once" || (!record.cron && !record.interval)) return now;
  const lastRunMs = Date.parse(record.lastRun ?? "");
  return Number.isFinite(lastRunMs) && lastRunMs < now ? lastRunMs : now;
}

/**
 * Default work-book URL for platform/cell deployments: reuse the platform PG
 * connection (same PostgreSQL instance, logical isolation through the
 * dedicated `facet_work` schema) when no explicit FACET_WORK_STORE_URL is set.
 * A URL that already carries `?schema=` is kept as-is.
 */
export function derivedWorkStoreUrl(env = process.env) {
  const keys = [
    "PLATFORM_PG_URI",
    "PLATFORM_PG_URL",
    "PG_URL",
    "DAAS_DATABASE_URL",
    "PG_DATABASE_URL",
    "FD_OPEN_DATA_MCP_DATABASE_URL",
    "FACET_PG_URI",
    "FACET_PG_URL",
  ];
  for (const key of keys) {
    const raw = typeof env?.[key] === "string" ? env[key].trim() : "";
    if (!raw) continue;
    try {
      const url = new URL(raw);
      if (!/^postgres(ql)?:$/i.test(url.protocol)) continue;
      if (!url.searchParams.get("schema")) url.searchParams.set("schema", "facet_work");
      return url.toString();
    } catch {
      // ignore malformed candidate and try the next env name
    }
  }
  return null;
}

export class FacetWorkCell {
  constructor({
    root = process.env.FACET_ROOT || path.join(os.homedir(), ".facet"),
    space = "cell",
    holder = `cell-${process.pid}`,
    bindingsFile = null,
    jobsFile = null,
    tickMs = Number(process.env.FACET_WORK_TICK_MS) || 30_000,
    catchup = process.env.PLATFORM_CRON_CATCHUP !== "0",
    log = console,
  } = {}) {
    this.root = root;
    this.space = space;
    this.holder = holder;
    this.bindingsFile = bindingsFile || path.join(root, "bindings.json");
    // Execution intent (queued rounds), not task state: the engine owns this
    // and the kernel stays the only task-state holder.
    this.executionQueueFile = path.join(path.dirname(this.bindingsFile), "execution-queue.json");
    this.jobsFile = jobsFile || null;
    this.tickMs = tickMs;
    this.catchup = catchup;
    this.log = log;
    this.store = null;
    this.engine = null;
    this.runner = null;
    // Scheduling-front-end observers (cron.js). Optional by construction: a
    // cell used without a front-end attached (tools, cutover, unit tests) must
    // behave exactly as before — an unset observer is a no-op, never a throw.
    this.settledObserver = null;
    this.tickObserver = null;
    // The clock of the tick currently executing, so a dispatch fired INSIDE
    // that tick derives the same catch-up verdict the kernel just did (the
    // executor contract does not carry catchUp/missed; the cadence does).
    this.tickNow = null;
    // A manual runNow() is the one dispatch that did not come from tick(): the
    // catch-up verdict then comes from the caller, not from the cadence window.
    this.manualRunId = null;
    this.manualCatchUp = false;
    this.driverTimer = null;
    this.driverStartedAt = null;
    this.tickCount = 0;
    this.dispatchCount = 0;
    this.ticking = false;
    this.bindings = { version: 1, rows: {} };
    // Legacy read face (pre-6.1 installations only): when a jobs.json exists
    // next to the store, the host keeps it as a compatibility MIRROR — imported
    // records, status/state/error words and pause markers stay readable to tools
    // that predate the work route. It is never created from scratch (a fresh
    // installation has no legacy file) and the kernel remains the schedule
    // authority; see flushLegacyMirror.
    this.legacyFilePresent = false;
    this.legacyRows = null;
  }

  async init() {
    const env = process.env;
    const canonicalRoot = path.resolve(path.join(os.homedir(), ".facet"));
    const explicitRoot = Boolean(typeof env.FACET_ROOT === "string" && env.FACET_ROOT.trim()) || path.resolve(this.root) !== canonicalRoot;
    // Node's test runner sets NODE_TEST_CONTEXT in every test-file child. A
    // test that constructed a temp-root cell must never reach the shared PG
    // work book just because the caller's shell exported FACET_WORK_STORE_URL
    // (or PLATFORM_PG_URI): it used to leak fixture jobs into facet_work,
    // including recurring `title=t/prompt=p` tasks that kept spawning Doubao
    // sessions every five minutes. Mirrors lib/pg-url.js's test guard; an
    // explicit TIDE_ALLOW_PG_IN_TESTS=1 opts back in.
    const explicitTestFixture = String(env.PLATFORM_ALLOW_SQLITE_TESTS ?? "") === "1"
      || String(env.FACET_ALLOW_LOCAL_WORK_STORE ?? "") === "1";
    const testCtx = (Boolean(env.NODE_TEST_CONTEXT) && String(env.TIDE_ALLOW_PG_IN_TESTS ?? "") !== "1")
      || explicitTestFixture;
    const explicitStoreUrl = typeof env.FACET_WORK_STORE_URL === "string" && env.FACET_WORK_STORE_URL.trim() ? env.FACET_WORK_STORE_URL.trim() : null;
    // Platform deployments and the container smoke test only inject the
    // platform PG URL (PLATFORM_PG_URI). The work book is its own schema on the
    // same instance (role + database + schema isolation) — never fall back to
    // SQLite just because FACET_WORK_STORE_URL was not spelled out separately.
    const storeUrl = testCtx ? null : (explicitStoreUrl || derivedWorkStoreUrl(env));
    const localBackend = typeof env.FACET_WORK_STORE_BACKEND === "string" && env.FACET_WORK_STORE_BACKEND.trim() ? env.FACET_WORK_STORE_BACKEND.trim() : null;
    const backend = storeUrl
      ? "postgres"
      : testCtx
        ? (localBackend || (explicitRoot ? "sqlite" : "memory"))
        : explicitRoot && localBackend
          ? localBackend
          : "auto";
    this.store = createWorkStore({ dir: path.join(this.root, "work"), backend, url: storeUrl });
    this.engine = createWorkEngine({
      store: this.store,
      space: this.space,
      holder: this.holder,
      executors: [
        {
          name: "cell-turn",
          kind: "harness",
          capabilities: [],
          execute: (task) => this.dispatch(task),
        },
      ],
      tickTtlMs: Math.max(this.tickMs * 2, 60_000),
    });
    // Restart repair (design Risks: a turn running at crash becomes abandoned,
    // not silently re-run; a queued round resumes). The queue file is the
    // engine's execution intent, not task state, so a task recorded there is
    // left alone for the engine to replay.
    const queueRows = readJsonOr(this.executionQueueFile, { version: 1, rows: [] }, { label: "facet-work execution queue" });
    const queuedIds = new Set((queueRows?.rows ?? []).map((row) => row?.id).filter(Boolean));
    const repairAt = Date.now();
    const repaired = [];
    for (const task of this.engine.list()) {
      if ((task.state === "working" || task.state === "leased") && !queuedIds.has(task.id)) {
        this.engine.transition(task.id, "abandoned", { now: repairAt, reason: "interrupted" });
        repaired.push(task.id);
      }
    }
    const state = readJsonOr(this.bindingsFile, { version: 1, rows: {} }, { label: "facet-work bindings" });
    this.bindings = state && typeof state === "object" && state.rows ? state : { version: 1, rows: {} };
    // Legacy mirror source (see flushLegacyMirror). Presence is decided at boot:
    // an installation that never had jobs.json must not gain one behind its back
    // (pinned by test/facet-work-cell-integration "the host wrote no jobs.json").
    this.legacyFilePresent = Boolean(this.jobsFile && fs.existsSync(this.jobsFile));
    if (this.legacyFilePresent) {
      const payload = readJsonOr(this.jobsFile, [], { label: "facet-work jobs" });
      this.legacyRows = Array.isArray(payload) ? payload : Array.isArray(payload?.jobs) ? payload.jobs : [];
    }
    // 打断留痕（fix-interrupted-turn-event-on-restart 1.1）：检测时刻是「这次重启
    // 打断了一轮」的唯一物证——settle() 不会跑，回合表因此缺一行，开机补记要靠
    // 它（cron.sweepInterruptedTurnEvents 只认带 interruptedAt 且未记过的记录）。
    // 6.1 之后任务状态归内核（working→abandoned 在内核里），但「什么时候发现的」
    // 是宿主执行事实，落在 bindings 里；只盖第一次，已载过的记录不会被刷新。
    if (repaired.length) {
      for (const id of repaired) {
        const row = this.bindings.rows[id] ?? {};
        this.bindings.rows[id] = row;
        if (row.interruptedAt === undefined) row.interruptedAt = repairAt;
      }
      this.saveBindings();
    }
    return this;
  }

  setRunner(fn) {
    if (typeof fn !== "function") throw new Error("facet-work runner must be a function");
    this.runner = fn;
    return this;
  }

  /**
   * Scheduling front-end observer: called after a host turn settled the task
   * successfully (complete() returned). `shaped` is the read view AFTER the
   * verdict, so the front-end mirrors nextRun/runs/status without ever writing
   * kernel state. Unset → no-op; an observer throw must not undo a settlement.
   */
  setSettledObserver(fn) {
    if (fn !== null && fn !== undefined && typeof fn !== "function") {
      throw new Error("settled observer must be a function");
    }
    this.settledObserver = typeof fn === "function" ? fn : null;
    return this;
  }

  /**
   * Scheduling front-end observer: called at the END of every tick with the
   * kernel's tick result ({triggers, settled, skipped}). The front-end derives
   * missed-beat alerts from it; the kernel stays the ledger. Unset → no-op.
   */
  setTickObserver(fn) {
    if (fn !== null && fn !== undefined && typeof fn !== "function") {
      throw new Error("tick observer must be a function");
    }
    this.tickObserver = typeof fn === "function" ? fn : null;
    return this;
  }

  /** Executor body: hand the turn to the host and settle later. */
  async dispatch(task) {
    this.dispatchCount += 1;
    const binding = this.bindings.rows[task.id] ?? {};
    // The executor contract (execute(task, lease)) does not carry the tick's
    // catchUp/missed decision, but the host runner needs it to label the round
    // (【补跑】 prefix + catch-up history row). Derive it from the SAME cadence
    // window the kernel just evaluated, against the SAME tick clock — and take
    // a manual run-now's verdict from its caller instead.
    const nowMs = this.tickNow ?? Date.now();
    const dueMs = Date.parse(task.nextAt ?? "");
    const isManual = this.manualRunId === task.id;
    let catchUp = false;
    let missed = 0;
    if (isManual) {
      catchUp = this.manualCatchUp === true;
    } else if (Number.isFinite(dueMs) && task.cadence) {
      missed = occurrencesBetween(task.cadence, dueMs, nowMs).count;
      catchUp = task.cadence.missPolicy === "catchUpOnce"
        && task.cadence.toleranceMs != null
        && nowMs - dueMs <= task.cadence.toleranceMs;
    }
    const payload = {
      id: task.id,
      prompt: task.card.input.prompt,
      taskState: task.state,
      nextAt: task.nextAt,
      binding,
      catchUp,
      missed,
    };
    if (!this.runner) throw new Error("facet-work runner is not attached — refusing to pretend a turn ran");
    // Deliberately not awaited: the host turn is long-running and settles via
    // complete(). A synchronous throw is still surfaced as a failed execution.
    Promise.resolve()
      .then(() => this.runner(payload))
      .catch((err) => {
        this.log?.warn?.(`[facet-work] runner failed for ${task.id}: ${err?.message || err}`);
      });
    return { deferred: true };
  }

  /**
   * The kernel stores tasks as JSON, and a cron cadence's `parsed` half holds
   * Sets — JSON turns them into `{}`, and a later `nextOccurrence` would try to
   * iterate that. Drop `parsed` from the persisted task: the kernel's own
   * fallback then re-parses from `expr` (one expression parse per use), which
   * is exactly the pre-persist cadence shape. Host-side shim, no kernel edit.
   */
  dropUnserializableCronParse(id) {
    const task = this.store?.getTask?.(id);
    if (!task?.cadence || task.cadence.kind !== "cron" || task.cadence.parsed === undefined) return;
    const next = JSON.parse(JSON.stringify(task));
    delete next.cadence.parsed;
    this.store.putTask(next);
  }

  declareRecord(record, { now = Date.now(), importKey = null, armError = null } = {}) {
    if (!this.engine) throw new Error("facet-work cell is not initialized");
    if (!record?.id) throw new Error("task id is required");
    if (!record.prompt || typeof record.prompt !== "string") throw new Error("prompt is required");
    const cadenceInfo = triggerOf(record) === "schedule" ? cadenceInputFromJob(record, { catchup: this.catchup, now }) : null;
    // A rejected arm (bad tz) still declares a task — without a cadence, with the
    // error on the binding — so the read face can show it and a tz edit can heal
    // it in place. A rejected write-face form never reaches here (importJobs).
    const cadence = cadenceInfo?.status === "accepted" ? cadenceInfo.input : null;
    const card = {
      schema: "run-card/1",
      id: record.id,
      title: record.sessionTitle ?? null,
      input: { prompt: record.prompt },
      requires: { kinds: ["harness"], capabilities: [] },
      acceptance: [{ id: "turn", kind: "command-succeeds" }],
      budget: {},
      deadline: { seconds_max: Number(record.executionPolicy?.timeoutMinutes) > 0 ? record.executionPolicy.timeoutMinutes * 60 : 600 },
      allowed_harnesses: [],
      workbench: record.workbench ?? null,
      ...(cadence ? { cadence } : {}),
    };
    // A cron row with no accepted cadence (manual trigger, or an arm the host
    // rejected) is UNSCHEDULED, not "do it now": it runs only by schedule or by
    // an explicit run-now. Say that to the kernel instead of relying on a null
    // window, which now means "one-shot, run asap" for every other caller.
    const task = this.engine.declare(card, { now, due: cadence ? "now" : "none" });
    if (task && task.id !== record.id) throw new Error(`kernel returned ${task.id}, expected ${record.id}`);
    this.dropUnserializableCronParse(record.id);
    // An arm-broken record declared without a cadence has no paused flag to
    // carry; the owner's intent ("not running") still has to survive the import
    // (spec: a paused bad-tz task is not an error). An accepted cadence already
    // carries paused through the kernel input.
    if (record.paused === true && cadence == null) {
      try {
        if (this.engine.get(record.id)?.paused !== true) this.engine.pause(record.id, { now });
      } catch { /* late close: the boot repair already moved on */ }
    }
    const existing = this.bindings.rows[record.id];
    const nextKey = importKey ?? `${record.id}:${record.createdAt ?? ""}`;
    if (existing && existing.importKey && existing.importKey !== nextKey) {
      return { ok: false, code: "ID_COLLISION", id: record.id, reason: "same id with a different createdAt — refuse a second record" };
    }
    this.bindings.rows[record.id] = {
      ...bindingOf(record),
      importKey: nextKey,
      boundAt: existing?.boundAt ?? iso(now),
      // The file's schedule-side word at import time (scheduled / interrupted /
      // …). The mirror restores it after a control overlay (pause, arm error)
      // is lifted, so a healed task does not stay "error" in the legacy file.
      legacyStatus: existing?.legacyStatus ?? record.status ?? "scheduled",
      ...(armError ? { armError } : {}),
    };
    // 载入改写（spec agent-fleet-core「回合结果事件」scenario「重启把在跑的记录改成
    // interrupted」）：一条 jobs.json 记录以执行态 running / interrupted 落盘，就是
    // 上次停机打断了一轮。6.1 之后「running」只有两个来源——内核的 working（由
    // init() 的重启修复归为 abandoned）与这份旧文件；后者在导入时按同一语义归为
    // abandoned，并把 lastRun 带进内核（回合事件的 startedAt 要落在真实那一天）。
    const crashWord = legacyCrashWord(record);
    if (crashWord) {
      // The DECLARE anchor is the record's own clock (a gap is replayed from
      // lastRun); the DETECTION clock is this boot. Conflating them stamped the
      // interruptedAt of a 5-day-old row with 5 days ago and re-armed its stale
      // window from the past — the next tick then ran the very round the sweep
      // was about to record (2026-12-12: legacy interrupted fixture fired).
      const detectedAt = Date.now();
      this.markCrashLeftover(record.id, {
        now: detectedAt,
        lastRunAt: record.lastRun ?? null,
        // 只有「本次载入仍在 running」才盖检测戳；早已是 interrupted 的历史记录
        // 不盖（sweep 的 legacy 路径会补它，endedAt 取 startedAt 的零时长惯例）。
        interruptedAt: crashWord === "running" ? detectedAt : null,
      });
    }
    this.saveBindings();
    return { ok: true, id: record.id, state: this.engine.get(record.id)?.state ?? task.state, deferred: cadence?.kind === "at" ? false : true };
  }

  /**
   * 把一条停机遗留的在场执行标成 abandoned（work 路由读作 interrupted），
   * 不自动重跑：下一次内核 tick 只会按节奏推进它自己的下一窗。
   * 内核没有「什么时候发现的」这一格，检测时刻落 bindings（宿主执行事实）。
   */
  markCrashLeftover(id, { now = Date.now(), lastRunAt = null, interruptedAt = null } = {}) {
    const task = this.store?.getTask?.(id);
    if (!task) return null;
    if (task.state !== "abandoned") {
      try {
        this.engine.transition(id, "abandoned", { now, reason: "interrupted" });
      } catch (err) {
        // 终态（not_executed）不该被「打断」，如实留痕即可（spec 只补 running 遗留）。
        this.log?.warn?.(`[facet-work] crash-mark refused for ${id}: ${err?.message || err}`);
        return null;
      }
    }
    const next = this.store.getTask(id);
    if (!next) return null;
    if (lastRunAt) next.lastRunAt = lastRunAt;
    this.store.putTask(next);
    // A HISTORICAL interrupted row (no detection stamp: the old ledger had
    // already persisted `interrupted`, the round is long gone) must not fire its
    // stale window on the next tick — that window is the interrupted round's
    // own beat, not a fresh one. Re-arm the rhythm from `now`: the next FUTURE
    // occurrence is what fires. A row interrupted BY THIS boot ("running" →
    // stamped) keeps its kernel-advanced nextAt (the interrupted round already
    // consumed it; the following window is a normal round).
    if (interruptedAt == null && next.cadence) {
      try {
        const nextAt = nextOccurrence(next.cadence, now);
        next.nextAt = nextAt == null ? null : iso(nextAt);
        this.store.putTask(next);
      } catch (err) {
        this.log?.warn?.(`[facet-work] crash re-arm refused for ${id}: ${err?.message || err}`);
      }
    }
    if (interruptedAt != null) {
      this.bindings.rows[id] = { ...(this.bindings.rows[id] ?? {}), interruptedAt };
    }
    return this.get(id);
  }

  updateRecord(id, patch, { now = Date.now() } = {}) {
    const existing = this.bindings.rows[id];
    const task = this.engine?.get(id);
    if (!task) return null;
    const record = {
      id,
      prompt: patch.prompt ?? task.card.input.prompt,
      trigger: patch.trigger ?? existing?.trigger ?? "schedule",
      type: patch.type ?? existing?.type ?? "recurring",
      cron: patch.cron !== undefined ? patch.cron : task.cadence?.kind === "cron" ? task.cadence.expr : existing?.cron,
      tz: patch.tz !== undefined ? patch.tz : task.cadence?.kind === "cron" ? task.cadence.tz : existing?.tz,
      interval: patch.interval !== undefined ? patch.interval : task.cadence?.kind === "every" ? task.cadence.every : existing?.interval,
      anchor: patch.anchor !== undefined ? patch.anchor : task.cadence?.kind === "every" ? task.cadence.anchor : existing?.anchor,
      when: patch.when !== undefined ? patch.when : task.cadence?.kind === "at" ? task.cadence.at : existing?.when,
      maxRuns: patch.maxRuns !== undefined ? patch.maxRuns : task.cadence?.maxRuns,
      paused: patch.paused !== undefined ? patch.paused : task.paused,
      executionPolicy: patch.executionPolicy ?? existing?.executionPolicy,
      workbench: patch.workbench ?? existing?.workbench,
      sessionTitle: patch.sessionTitle ?? existing?.sessionTitle,
      createdAt: existing?.createdAt,
    };
    // Arm verdict of the POST-edit form: an accepted cadence clears a stale arm
    // error (owner fixes the tz → the schedule heals in place); a still-broken
    // one refreshes it. The kernel keeps the task address either way, so the
    // read face and a later edit can still find the row.
    let armError = null;
    if (record.trigger === "schedule") {
      const cadenceInfo = cadenceInputFromJob(record, { catchup: this.catchup, now });
      if (cadenceInfo.status === "accepted") {
        const card = {
          ...task.card,
          id,
          input: { prompt: record.prompt },
          cadence: cadenceInfo.input,
        };
        this.engine.update(id, card, { now });
      } else {
        const card = { ...task.card, id, input: { prompt: record.prompt } };
        delete card.cadence;
        this.engine.update(id, card, { now });
        armError = armErrorOf(cadenceInfo, now);
      }
    } else {
      const card = { ...task.card, id, input: { prompt: record.prompt } };
      delete card.cadence;
      this.engine.update(id, card, { now });
    }
    this.dropUnserializableCronParse(id);
    // `bindingOf` never carries status/next_run; armError is a host execution
    // fact (like interruptedAt), so it rides the binding beside them. The
    // original schedule-side word is kept as `legacyStatus`: the compatibility
    // mirror must be able to restore it when an arm error heals (a projection
    // that read the file's own "error" back would never escape it).
    this.bindings.rows[id] = { ...(existing ?? {}), ...bindingOf(record), legacyStatus: existing?.legacyStatus ?? record.status ?? "scheduled" };
    if (armError) this.bindings.rows[id].armError = armError;
    else delete this.bindings.rows[id].armError;
    this.saveBindings();
    return this.get(id);
  }

  /** Execution intent written by the engine; not a task-state store. */
  loadExecutionQueue() {
    const state = readJsonOr(this.executionQueueFile, { version: 1, rows: [] }, { label: "facet-work execution queue" });
    return Array.isArray(state?.rows) ? state.rows : [];
  }

  saveExecutionQueue(rows = []) {
    atomicWriteJsonSync(this.executionQueueFile, { version: 1, rows, savedAt: new Date().toISOString() }, { mode: 0o600 });
  }

  /** Record (once) the intent to replay a round that was queued when the host stopped. */
  ensureQueuedIntent(id, queuedAt = Date.now()) {
    const rows = this.loadExecutionQueue();
    if (rows.some((row) => row?.id === id)) return false;
    rows.push({ id, queuedAt, queuedBy: "restart" });
    this.saveExecutionQueue(rows);
    return true;
  }

  /**
   * Project one live task into the legacy jobs.json vocabulary. Fields the host
   * does not own (next_run, run counters) keep their baseline value: the kernel
   * read face answers those, and a boot that only evaluates a gap must not
   * rewrite the file (spec 6.1: migration import is read-only until something
   * the legacy file can see actually changed).
   */
  legacyRowFor(host) {
    const baseline = (this.legacyRows ?? []).find((row) => row?.id === host?.id) ?? null;
    const binding = host?.binding ?? this.bindings.rows[host?.id] ?? {};
    const row = baseline ? { ...baseline } : { id: host.id, status: "scheduled", paused: false };
    if (!baseline) {
      row.trigger = host.trigger ?? binding.trigger ?? "schedule";
      row.type = host.type ?? binding.type ?? (row.trigger === "schedule" ? "recurring" : "manual");
    }
    // Schedule form + binding passthrough: the binding is the host's declaration.
    for (const key of BINDING_FIELDS) {
      if (key === "pausedBy" || key === "interruptedAt" || key === "interruptionRecordedAt") continue;
      const value = binding[key] !== undefined ? binding[key] : host[key];
      if (value !== undefined && value !== null) row[key] = value;
    }
    if (host.prompt !== undefined && host.prompt !== null) row.prompt = host.prompt;
    // CONTROL facts only. This file is a compatibility echo for readers that
    // predate the work route, not a second execution ledger: the schedule form
    // above plus the two control verdicts the old face branched on — owner
    // pause (paused/pausedBy) and an arm that can never fire (status=error +
    // error). Execution evidence (state/history/runs/last_run) stays in the
    // kernel read API; echoing it would make every settled round rewrite the
    // file (spec 6.1: an imported file is never rewritten by a run).
    row.paused = host.paused === true;
    const pausedBy = host.pausedBy !== undefined ? host.pausedBy : binding.pausedBy;
    if (pausedBy !== undefined && pausedBy !== null) row.pausedBy = pausedBy;
    else if (row.pausedBy !== undefined) row.pausedBy = null;
    const armError = binding.armError?.message ?? null;
    if (row.paused) {
      row.status = "paused";
      delete row.error;
    } else if (armError) {
      row.status = "error";
      row.error = armError;
    } else {
      row.status = binding.legacyStatus ?? baseline?.status ?? "scheduled";
      if (row.error !== undefined) delete row.error;
    }
    return row;
  }

  /**
   * Compatibility mirror for installations that still carry jobs.json.
   *
   * The kernel remains the schedule authority; this file is a readable echo of
   * it for tools that predate the work route (and for the boot importer). It is
   * written only when a legacy file already exists — a fresh installation never
   * gains one — and only when a projected row actually changed, so an idle boot
   * leaves the file byte-identical (spec 6.1: the import is read-only until the
   * host mutates something). Rows that were never imported (write-face rejects,
   * manual records) are preserved verbatim: the importer must not destroy what
   * it cannot own.
   */
  flushLegacyMirror(records = []) {
    if (!this.legacyFilePresent || !this.jobsFile) return { ok: false, code: "NO_LEGACY_FILE", written: false };
    const rows = Array.isArray(this.legacyRows) ? this.legacyRows.map((row) => ({ ...row })) : [];
    const indexById = new Map();
    rows.forEach((row, index) => { if (row?.id) indexById.set(row.id, index); });
    for (const host of records) {
      if (!host?.id) continue;
      const projected = this.legacyRowFor(host);
      const index = indexById.get(host.id);
      if (index === undefined) {
        indexById.set(host.id, rows.length);
        rows.push(projected);
      } else {
        rows[index] = projected;
      }
    }
    // Operator removals stay removed: the tombstone is in the binding table, and
    // the mirror must not keep advertising a row the host deleted.
    const filtered = rows.filter((row) => !(row?.id && this.bindings.rows[row.id]?.removedAt));
    if (isDeepStrictEqual(filtered, this.legacyRows ?? [])) return { ok: true, written: false };
    atomicWriteJsonSync(this.jobsFile, filtered, { mode: 0o600 });
    this.legacyRows = filtered;
    return { ok: true, written: true, rows: filtered.length };
  }

  /**
   * Host write-seam: persist ONLY the execution bindings of the engine records.
   * When a kernel task is missing (manual task created after boot), declare it
   * first so every host record has exactly one kernel address.
   */
  syncBindings(records = []) {
    for (const record of records) {
      if (!record?.id) continue;
      if (!this.engine.get(record.id)) this.declareRecord(record);
      else {
        this.bindings.rows[record.id] = {
          ...(this.bindings.rows[record.id] ?? {}),
          ...bindingOf(record),
          boundAt: this.bindings.rows[record.id]?.boundAt ?? iso(Date.now()),
        };
      }
    }
    this.saveBindings();
    return Object.keys(this.bindings.rows).length;
  }

  saveBindings() {
    fs.mkdirSync(path.dirname(this.bindingsFile), { recursive: true });
    atomicWriteJsonSync(this.bindingsFile, this.bindings, { mode: 0o600 });
  }

  shape(task) {
    const binding = this.bindings.rows[task.id] ?? {};
    // A re-armed recurring task is `pending` in the closed set, but the user
    // read must report the LAST EXECUTION outcome ("completed") with the next
    // window armed — a settled round is not "queued" (spec: 读面标签).
    const lastLabel = task.lastRunState && WORK_STATES.includes(task.lastRunState)
      ? toReadLabel(task.lastRunState)
      : null;
    const readLabel = task.state === "pending" && lastLabel ? lastLabel : toReadLabel(task.state);
    const missedTotal = task.missedTotal ?? 0;
    // `state` stays inside the closed six-label set (读面契约); `status` keeps
    // the pre-6.1 schedule-side word consumers already branch on — in
    // particular `paused` (owner stop) and `error` (arm never fires). Without
    // the split a paused post read back as "queued" and every converge pass
    // judged the owner's stop by the wrong word.
    const status = scheduleStatusOf(task, binding);
    const armError = binding.armError?.message ?? null;
    return {
      id: task.id,
      taskState: task.state,
      state: readLabel,
      status,
      error: armError,
      paused: task.paused === true,
      nextRun: task.nextAt ?? null,
      lastRun: task.lastRunAt ?? null,
      lastRunState: task.lastRunState ?? null,
      runs: task.runs ?? 0,
      maxRuns: task.cadence?.maxRuns ?? null,
      // Downtime accounting is the kernel's ledger (missed rows + missedTotal);
      // the read face must expose it, not hide it behind the host engine.
      missed: missedTotal,
      lastMissedAt: task.lastMissedAt ?? null,
      lastMissedReason: missedTotal > 0 ? "downtime" : null,
      catchUpPending: task.state === "working" && task.deferred?.catchUp === true,
      // Schedule form (read compatibility with the pre-6.1 list face): the
      // host binding IS the declared form; fall back to the kernel cadence so
      // a task declared without a binding still answers its own schedule.
      cron: binding.cron ?? (task.cadence?.kind === "cron" ? task.cadence.expr : null),
      tz: binding.tz ?? (task.cadence?.kind === "cron" ? task.cadence.tz : null),
      interval: binding.interval ?? (task.cadence?.kind === "every" ? task.cadence.every : null),
      anchor: binding.anchor ?? (task.cadence?.kind === "every" ? task.cadence.anchor : null),
      when: binding.when ?? (task.cadence?.kind === "at" ? task.cadence.at : null),
      prompt: task.card.input.prompt,
      trigger: binding.trigger ?? (task.cadence ? "schedule" : "manual"),
      type: binding.type ?? (task.cadence ? "recurring" : "manual"),
      // Target ref (pre-6.1 list face): persona/cluster refs ride `preset`, an
      // a2a/tool target its id. clientShape answers the same trio; the list
      // face must not be the one place a target disappears.
      target: { type: binding.targetType ?? "persona", ref: binding.preset ?? null },
      sourceTag: binding.sourceTag ?? null,
      // Flat passthrough of the binding fields the pre-6.1 list face carried
      // at the top level: cron.listJobs() consumers filter on `j.sourceTag`
      // (+ preset/carrier/flow/card…). 6.1 moved them into `binding`, and the
      // read face stopped exposing them flat — a REAL regression that made
      // every fleet-decision-lane fixture (and any sourceTag filter) miss the
      // job entirely (snapshot 24: seven unit shards red, 2026-12-12).
      ...Object.fromEntries(BINDING_FIELDS.filter((k) => binding[k] !== undefined).map((k) => [k, binding[k]])),
      binding,
    };
  }

  get(id) {
    const task = this.engine?.get(id);
    return task ? this.shape(task) : null;
  }

  list() {
    return this.engine ? this.engine.list().map((task) => this.shape(task)) : [];
  }

  pause(id) {
    const task = this.engine.pause(id);
    return task ? this.get(id) : null;
  }

  resume(id, { now = Date.now() } = {}) {
    const task = this.engine.resume(id, { now });
    return task ? this.get(id) : null;
  }

  /** A host turn is starting: the kernel must see the task as working before
   *  the verdict arrives (otherwise complete() is a `not_working` no-op). A
   *  driver-armed deferred round is ALREADY working — kept as-is. */
  begin(id, { now = Date.now() } = {}) {
    const task = this.engine?.get(id);
    if (!task) return null;
    if (task.state === "working" || task.state === "leased") return this.get(id);
    try {
      this.engine.transition(id, "working", { now });
    } catch (err) {
      // A terminal/illegal source state (e.g. a committed one-shot re-run):
      // the round still runs on the host; its settlement stays evidence-only.
      this.log?.warn?.(`[facet-work] begin refused for ${id}: ${err?.message || err}`);
    }
    return this.get(id);
  }

  async runNow(id, { now = Date.now(), catchUp = false } = {}) {
    // The dispatch fired by runNow() is not a tick dispatch; carry the caller's
    // catch-up verdict through it so the host labels the round correctly.
    this.manualRunId = id;
    this.manualCatchUp = catchUp === true;
    try {
      return await this.engine.runNow(id, { now, catchUp: catchUp === true });
    } finally {
      this.manualRunId = null;
      this.manualCatchUp = false;
    }
  }

  remove(id) {
    this.engine.delete(id);
    // 墓碑，不是删除：旧 jobs.json 每次 boot 都会被对账导入一次，删掉 binding
    // 会让那一行在下一次 boot 复活。保留 id 的 removedAt，导入器据此跳过。
    this.bindings.rows[id] = { ...(this.bindings.rows[id] ?? {}), removedAt: iso(Date.now()) };
    this.saveBindings();
    return true;
  }

  /** Host turn finished: the verdict is still computed by the kernel. */
  async complete(id, result = {}, { now = Date.now() } = {}) {
    const evidence = {
      success: result.ok !== false && result.interrupted !== true,
      output: String(result.output ?? result.error ?? ""),
      facts: { executionState: result.state ?? null },
    };
    const settled = await this.engine.complete(id, { evidence, now });
    // The front-end mirrors the post-verdict read view (nextRun/runs/status).
    // Only reached when the kernel actually settled; an observer failure is a
    // read-side problem and must never turn a committed round into an error.
    try {
      this.settledObserver?.(id, this.get(id), settled);
    } catch (err) {
      this.log?.warn?.(`[facet-work] settled observer failed for ${id}: ${err?.message || err}`);
    }
    return settled;
  }

  /** Dry-run / apply the legacy jobs.json into the work route. */
  importJobs({ jobs = null, apply = false, now = Date.now() } = {}) {
    const payload = jobs ?? readJsonOr(this.jobsFile ?? "", [], { label: "facet-work jobs" });
    const records = Array.isArray(payload) ? payload : Array.isArray(payload?.jobs) ? payload.jobs : [];
    const items = [];
    const counts = { accepted: 0, excluded: 0, rejected: 0, imported: 0, skipped: 0 };
    for (const record of records) {
      if (!record?.id) {
        counts.rejected += 1;
        items.push({ id: null, status: "rejected", reason: "record has no id" });
        continue;
      }
      if (triggerOf(record) !== "schedule") {
        counts.excluded += 1;
        items.push({ id: record.id, status: "excluded", reason: `trigger='${triggerOf(record)}' — manual task, no cadence` });
        continue;
      }
      const cadence = cadenceInputFromJob(record, { catchup: this.catchup, now });
      const armError = cadence.status === "accepted" ? null : armErrorOf(cadence, now);
      if (cadence.status !== "accepted" && !armError) {
        counts.rejected += 1;
        items.push({ id: record.id, status: "rejected", reason: cadence.reason, legal: cadence.legal, suggestion: cadence.suggestion });
        continue;
      }
      counts.accepted += 1;
      if (!apply) {
        items.push({
          id: record.id,
          status: "accepted",
          cadence: cadence.status === "accepted" ? cadence.cadence.kind : null,
          armed: !armError,
          notes: armError ? [...(cadence.notes ?? []), armError.message] : cadence.notes,
        });
        continue;
      }
      // Pre-split records carry `paused` and no `pausedBy`; backfilling "fleet"
      // is the old, resumable interpretation (spec: operator pause durability).
      const source = record.paused === true && record.pausedBy === undefined ? { ...record, pausedBy: "fleet" } : record;
      const existing = this.bindings.rows[source.id];
      const key = `${source.id}:${source.createdAt ?? ""}`;
      if (existing?.removedAt) {
        // 墓碑：操作员删过的任务不能被下一次 boot 从只读旧文件里重新导入。
        counts.skipped += 1;
        items.push({ id: source.id, status: "skipped", reason: "removed by the operator" });
        continue;
      }
      // A legacy file rewritten with a crash word is a NEW interruption: a marker
      // left in the binding by the previous boot must not dedupe it (the file is
      // the fresher witness — it has no interruptionRecordedAt). The mirror
      // persists the marker back into the file once the event lands, so the
      // second boot of the SAME crash still dedupes.
      const crashWord = legacyCrashWord(source);
      if (crashWord && existing && source.interruptionRecordedAt == null) {
        delete this.bindings.rows[source.id].interruptionRecordedAt;
        existing.interruptionRecordedAt = undefined;
      }
      if (existing && existing.importKey === key && this.engine.get(source.id)) {
        counts.skipped += 1;
        items.push({ id: source.id, status: "skipped", reason: "already imported (id + createdAt)" });
        continue;
      }
      const declared = this.declareRecord(source, { now: importAnchorMs(source, now), importKey: key, armError });
      if (!declared.ok) {
        counts.rejected += 1;
        items.push({ id: source.id, status: "rejected", reason: declared.reason, code: declared.code });
        continue;
      }
      // Execution intent persisted by the old engine: a round queued at shutdown
      // is replayed, not lost. The queue file is the host's execution intent —
      // the same seam a native queued round uses.
      if (source.state === "queued" && source.paused !== true) this.ensureQueuedIntent(source.id, now);
      counts.imported += 1;
      items.push({ id: source.id, status: "imported", state: declared.state, armed: !armError, notes: cadence.notes });
    }
    return {
      ok: true,
      total: records.length,
      apply,
      accepted: counts.accepted,
      excluded: counts.excluded,
      rejected: counts.rejected,
      imported: counts.imported,
      skipped: counts.skipped,
      items,
    };
  }

  /**
   * Materialize engine records from the kernel for task-engine's boot loader.
   * Only execution-relevant fields are derived; no task state is persisted.
   */
  hydrateTaskRecords() {
    return this.list().map((task) => {
      // 载入改写（spec agent-fleet-core「重启把在跑的记录改成 interrupted」）：
      // 内核说这行是 abandoned，就是「上次停机打断了一轮」的执行态读法。engine
      // 的回合补记 sweep 读的是宿主记录的 state，所以这里必须如实给 interrupted
      // （而不是 null）——6.1 之前的那次改写发生在 loadTasks 里，随旧 jobs.json
      // 读链一起被删掉，回合表从此对这一类重启失明（2026-12-12 回归）。
      const interrupted = task.taskState === "abandoned";
      const armError = task.binding?.armError?.message ?? null;
      return {
        ...task.binding,
        id: task.id,
        trigger: task.trigger ?? task.binding.trigger ?? "schedule",
        type: task.type ?? task.binding.type ?? "schedule",
        prompt: task.prompt,
        targetType: task.binding.targetType ?? "persona",
        // The pre-6.1 read face normalized an absent owner/fleet tag to null;
        // consumers test `=== null`, not `undefined`.
        sourceTag: task.binding.sourceTag ?? null,
        state: interrupted ? "interrupted" : null,
        // The schedule-side word a legacy record carries (scheduled/paused/error/
        // expired…). `armError` overrides it so an un-armable record reads broken
        // exactly as it did under the old scheduler (spec: arm-silent-stall).
        status: interrupted ? "interrupted" : task.status,
        paused: task.paused,
        runs: task.runs ?? 0,
        maxRuns: task.binding.maxRuns ?? null,
        error: interrupted ? "cell restarted during execution" : armError,
        nextRun: task.nextRun ?? task.nextAt ?? null,
        history: [],
        missed: 0,
        lastRun: task.lastRun,
        job: null,
      };
    });
  }

  startDriver({ tickMs = this.tickMs, now = Date.now() } = {}) {
    if (!this.engine) throw new Error("facet-work cell is not initialized");
    if (this.driverTimer) {
      return { ok: false, code: "DRIVER_ALREADY_RUNNING", holder: this.holder, startedAt: this.driverStartedAt };
    }
    this.tickMs = tickMs;
    this.driverStartedAt = iso(now);
    this.driverTimer = setInterval(() => {
      void this.tickOnce(Date.now());
    }, tickMs);
    this.driverTimer.unref?.();
    this.log?.info?.(`[facet-work] driver started holder=${this.holder} interval=${tickMs}ms`);
    return { ok: true, holder: this.holder, tickMs, startedAt: this.driverStartedAt };
  }

  stopDriver() {
    if (this.driverTimer) clearInterval(this.driverTimer);
    this.driverTimer = null;
    return { ok: true, stoppedAt: iso(Date.now()) };
  }

  async tickOnce(now = Date.now()) {
    if (!this.engine) throw new Error("facet-work cell is not initialized");
    if (this.ticking) return { ok: false, code: "TICK_IN_PROGRESS" };
    this.ticking = true;
    this.tickNow = now;
    try {
      const result = await this.engine.tick(now);
      this.tickCount += 1;
      this.log?.info?.(`[facet-work] tick #${this.tickCount} holder=${this.holder} triggers=${result.triggers?.length ?? 0}`);
      // The front-end observes the finished tick (missed-beat alerts). Unset
      // observer = no-op; a broken one must not fail the clock.
      try {
        this.tickObserver?.(result);
      } catch (err) {
        this.log?.warn?.(`[facet-work] tick observer failed: ${err?.message || err}`);
      }
      return result;
    } finally {
      this.tickNow = null;
      this.ticking = false;
    }
  }

  summary() {
    const engine = this.engine?.summary() ?? null;
    return {
      root: this.root,
      space: this.space,
      holder: this.holder,
      bindings: Object.keys(this.bindings.rows).length,
      driver: {
        running: this.driverTimer !== null,
        startedAt: this.driverStartedAt,
        tickMs: this.tickMs,
        ticks: this.tickCount,
        dispatches: this.dispatchCount,
      },
      engine,
    };
  }

  close() {
    this.stopDriver();
    this.store?.close?.();
  }
}

let singleton = null;

/** The cell's work singleton (one driver per process/user root). */
export function getFacetWorkCell(options = {}) {
  if (!singleton) singleton = new FacetWorkCell(options);
  return singleton;
}

/**
 * Close and drop the process-lifetime cell. One boot = one cell: a front-end
 * that re-initializes in the same process (tests, a supervisor restarting the
 * scheduling front-end) must not inherit the previous cell's store, bindings
 * or driver — the legacy import only runs on a cell with empty bindings, so a
 * reused cell would never see the next boot's jobs.json.
 */
export function resetFacetWorkCell() {
  singleton?.close?.();
  singleton = null;
}

export async function resetFacetWorkCellForTests() {
  resetFacetWorkCell();
}
