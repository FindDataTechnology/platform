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
import {
  WORK_STATES,
  cadencePeriodMs,
  createWorkEngine,
  createWorkStore,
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
];

/**
 * Legacy jobs.json record → task state. `status` is the schedule-side word and
 * `state` the execution-side word; the task state is derived from the stronger
 * of the two, never persisted as a second state.
 */
export function mapLegacyRecord(record) {
  if (!record || typeof record !== "object") return { taskState: null, label: "invalid", source: "record" };
  if (record.trigger !== "schedule") return { taskState: null, label: "excluded", source: "trigger" };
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

export function toReadLabel(state) {
  if (!WORK_STATES.includes(state)) throw new Error(`task state '${state}' is outside the closed set`);
  return TASK_STATE_TO_READ_LABEL[state];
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
  if (!job || job.trigger !== "schedule") return { status: "excluded", reason: "manual task — no cadence" };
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
  }

  async init() {
    this.store = createWorkStore({ dir: path.join(this.root, "work") });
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
    for (const task of this.engine.list()) {
      if ((task.state === "working" || task.state === "leased") && !queuedIds.has(task.id)) {
        this.engine.transition(task.id, "abandoned", { now: Date.now(), reason: "interrupted" });
      }
    }
    const state = readJsonOr(this.bindingsFile, { version: 1, rows: {} }, { label: "facet-work bindings" });
    this.bindings = state && typeof state === "object" && state.rows ? state : { version: 1, rows: {} };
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

  declareRecord(record, { now = Date.now(), importKey = null } = {}) {
    if (!this.engine) throw new Error("facet-work cell is not initialized");
    if (!record?.id) throw new Error("task id is required");
    if (!record.prompt || typeof record.prompt !== "string") throw new Error("prompt is required");
    const cadence = record.trigger === "schedule" ? cadenceInputFromJob(record, { catchup: this.catchup, now }).input : null;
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
    const task = this.engine.declare(card, { now });
    if (task && task.id !== record.id) throw new Error(`kernel returned ${task.id}, expected ${record.id}`);
    this.dropUnserializableCronParse(record.id);
    const existing = this.bindings.rows[record.id];
    const nextKey = importKey ?? `${record.id}:${record.createdAt ?? ""}`;
    if (existing && existing.importKey && existing.importKey !== nextKey) {
      return { ok: false, code: "ID_COLLISION", id: record.id, reason: "same id with a different createdAt — refuse a second record" };
    }
    this.bindings.rows[record.id] = {
      ...bindingOf(record),
      importKey: nextKey,
      boundAt: existing?.boundAt ?? iso(now),
    };
    this.saveBindings();
    return { ok: true, id: record.id, state: task.state, deferred: cadence?.kind === "at" ? false : true };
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
    if (record.trigger === "schedule") {
      const cadence = cadenceInputFromJob(record, { catchup: this.catchup, now }).input;
      const card = {
        ...task.card,
        id,
        input: { prompt: record.prompt },
        ...(cadence ? { cadence } : {}),
      };
      this.engine.update(id, card, { now });
    } else {
      const card = { ...task.card, id, input: { prompt: record.prompt } };
      delete card.cadence;
      this.engine.update(id, card, { now });
    }
    this.dropUnserializableCronParse(id);
    this.bindings.rows[id] = { ...(existing ?? {}), ...bindingOf(record) };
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
    return {
      id: task.id,
      taskState: task.state,
      state: readLabel,
      status: readLabel,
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
    delete this.bindings.rows[id];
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
      if (record.trigger !== "schedule") {
        counts.excluded += 1;
        items.push({ id: record.id, status: "excluded", reason: `trigger='${record.trigger ?? "manual"}' — manual task, no cadence` });
        continue;
      }
      const cadence = cadenceInputFromJob(record, { catchup: this.catchup, now });
      if (cadence.status !== "accepted") {
        counts.rejected += 1;
        items.push({ id: record.id, status: "rejected", reason: cadence.reason, legal: cadence.legal, suggestion: cadence.suggestion });
        continue;
      }
      counts.accepted += 1;
      if (!apply) {
        items.push({ id: record.id, status: "accepted", cadence: cadence.cadence.kind, notes: cadence.notes });
        continue;
      }
      const existing = this.bindings.rows[record.id];
      const key = `${record.id}:${record.createdAt ?? ""}`;
      if (existing && existing.importKey === key && this.engine.get(record.id)) {
        counts.skipped += 1;
        items.push({ id: record.id, status: "skipped", reason: "already imported (id + createdAt)" });
        continue;
      }
      const declared = this.declareRecord(record, { now: importAnchorMs(record, now), importKey: key });
      if (!declared.ok) {
        counts.rejected += 1;
        items.push({ id: record.id, status: "rejected", reason: declared.reason, code: declared.code });
        continue;
      }
      counts.imported += 1;
      items.push({ id: record.id, status: "imported", state: declared.state, notes: cadence.notes });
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
    return this.list().map((task) => ({
      ...task.binding,
      id: task.id,
      trigger: task.trigger ?? task.binding.trigger ?? "schedule",
      type: task.type ?? task.binding.type ?? "schedule",
      prompt: task.prompt,
      targetType: task.binding.targetType ?? "persona",
      state: null,
      status: null,
      paused: task.paused,
      runs: task.runs ?? 0,
      maxRuns: task.binding.maxRuns ?? null,
      error: null,
      nextRun: task.nextAt ?? null,
      history: [],
      missed: 0,
      lastRun: task.lastRun,
      job: null,
    }));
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

export async function resetFacetWorkCellForTests() {
  singleton?.close?.();
  singleton = null;
}
