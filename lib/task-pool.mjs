// ── Tide Task Pool: card→task batching + queue + slot interface ───────────────
//
// Three-layer model (spec: tide-task-pool):
//   Card Pool  : projection of dispatchable cards from ledger (zero new state)
//   Task Queue : tasks built by role-batching rules, ordered FIFO+priority+control
//   Slot Runner: event-driven — task end → slot free → take next task
//
// Pure functions; no ledger IO. Batching rules are configurable via the facet
// config plane (~/.facet/pool-policy.json) with the legacy env override kept.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { TASK_STATES, TASK_ACTIVE_STATES } from "./wave-ledger.js";

/** Default batching rules by role family (configurable via TIDE_TASK_BATCH_RULES env). */
const DEFAULT_BATCH_RULES = Object.freeze({
  implement: { minCards: 1, maxCards: 3, sameChange: true, needsAdjacent: true, crossChange: false },
  review:    { minCards: 1, maxCards: 5, sameChange: false, needsAdjacent: false, crossChange: true },
  verify:    { minCards: 1, maxCards: 5, sameChange: false, needsAdjacent: false, crossChange: true },
  "fix-ci":  { minCards: 1, maxCards: 10, sameChange: false, needsAdjacent: false, crossChange: true, sameWorkflow: true },
  steward:   { minCards: 1, maxCards: 1, sameChange: true, needsAdjacent: false, crossChange: false },
  merge:     { minCards: 1, maxCards: 1, sameChange: true, needsAdjacent: false, crossChange: false },
});

/** Slot policy defaults — mirrors TIDE_SESSION_MAX_LIVE's shipped value (10). */
export const DEFAULT_SLOTS = Object.freeze({ count: 10, maxConcurrent: 10, harnessPriority: [] });

/** The file the facet board writes through PUT /api/tide/pool-policy. */
export function poolPolicyFilePath({ env = process.env } = {}) {
  if (env.FACET_POOL_POLICY) return env.FACET_POOL_POLICY;
  const root = env.FACET_HOME || homedir();
  return path.join(root, ".facet", "pool-policy.json");
}

const UNKNOWN_ROLE_RULE = Object.freeze({ minCards: 1, maxCards: 1, sameChange: true, needsAdjacent: false, crossChange: false });
const RULE_FLAGS = ["sameChange", "needsAdjacent", "crossChange", "sameWorkflow"];

/**
 * Pure validation of one whole rule table. Deadlock guard: implement batches
 * grow only inside one change's needs chain — aggregating past that boundary
 * hands a task cards that can never legally start together.
 */
export function validateBatchRules(candidate = {}) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { ok: false, code: "batch_rules_invalid", error: "batchRules 必须是对象" };
  }
  const rules = {};
  for (const [role, raw] of Object.entries(candidate)) {
    if (!role) return { ok: false, code: "role_invalid", error: "角色名必须是非空字符串" };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, code: "rule_invalid", error: `角色 ${role} 的规则必须是对象` };
    }
    const rule = { ...(DEFAULT_BATCH_RULES[role] ?? UNKNOWN_ROLE_RULE), ...raw };
    for (const key of ["minCards", "maxCards"]) {
      if (!Number.isInteger(rule[key]) || rule[key] < 1) {
        return { ok: false, code: "cards_count_invalid", error: `${role}.${key} 必须是 ≥1 的整数` };
      }
    }
    if (rule.maxCards > 10) return { ok: false, code: "cards_cap_exceeded", error: `${role}.maxCards 不得超过 10` };
    if (rule.minCards > rule.maxCards) return { ok: false, code: "min_exceeds_max", error: `${role}.minCards 不得大于 maxCards` };
    for (const flag of RULE_FLAGS) {
      if (flag in raw && typeof raw[flag] !== "boolean") {
        return { ok: false, code: "flag_invalid", error: `${role}.${flag} 必须是布尔值` };
      }
    }
    if (role === "implement" && rule.maxCards > 1 && (rule.needsAdjacent !== true || rule.sameChange !== true)) {
      return {
        ok: false,
        code: "implement_needs_boundary",
        error: "implement 批上限>1 必须同 change 且 needs 相邻——跨 needs 边界聚合会死锁",
      };
    }
    rules[role] = Object.freeze(rule);
  }
  return { ok: true, batchRules: Object.freeze(rules) };
}

/**
 * Hot-read the facet config. Missing OR invalid file = built-in defaults
 * (ships-dark): a bad hand-edit must never take the pool builder down.
 * TIDE_TASK_BATCH_RULES keeps precedence over the file's BATCH RULES, but an
 * invalid override falls back to defaults exactly like a bad file — no
 * unvalidated rule reaches the builder. The legacy env never carried slots, so
 * the slots plane keeps hot-reading the file even while it is set.
 */
export function loadPoolPolicy({ file = null, env = process.env } = {}) {
  const f = file || poolPolicyFilePath({ env });
  let doc = null;
  try {
    const parsed = JSON.parse(readFileSync(f, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) doc = parsed;
  } catch { /* missing or unreadable → defaults */ }
  let batchRules = DEFAULT_BATCH_RULES;
  let slots = DEFAULT_SLOTS;
  let source = doc ? "file" : "default";
  let reason = null;
  if (doc?.batchRules && typeof doc.batchRules === "object" && !Array.isArray(doc.batchRules)) {
    const v = validateBatchRules({ ...DEFAULT_BATCH_RULES, ...doc.batchRules });
    if (v.ok) batchRules = v.batchRules;
    else { source = "default"; reason = v.code; }
  }
  if (doc?.slots && typeof doc.slots === "object" && !Array.isArray(doc.slots)) {
    const candidate = { ...DEFAULT_SLOTS, ...doc.slots };
    if (Number.isInteger(candidate.count) && candidate.count >= 1 &&
        Number.isInteger(candidate.maxConcurrent) && candidate.maxConcurrent >= 1 &&
        Array.isArray(candidate.harnessPriority)) {
      slots = Object.freeze(candidate);
    } else { source = "default"; reason = reason ?? "slots_invalid"; }
  }
  // The legacy env only ever carried batch rules; the slots plane keeps
  // hot-reading the file even while it is set.
  const legacy = env?.TIDE_TASK_BATCH_RULES;
  if (typeof legacy === "string" && legacy.trim()) {
    const v = validateBatchRules(parseBatchRules(legacy));
    batchRules = v.ok ? v.batchRules : DEFAULT_BATCH_RULES;
    source = v.ok ? "env" : "default";
    reason = v.ok ? null : v.code;
  }
  return { ok: true, file: f, source, reason, batchRules, slots, policy: { batchRules, slots } };
}

function readPolicyDoc(file) {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  } catch {
    return {};
  }
}

/**
 * Read face for the board. Missing/invalid file is an honest built-in default.
 * `roles` derives from the EFFECTIVE table (not the built-in keys) so a role
 * family added through PUT — the spec's config-only extension path — is listed.
 */
export function readPoolPolicy({ file = null, env = process.env } = {}) {
  const loaded = loadPoolPolicy({ file, env });
  return {
    ok: true,
    file: loaded.file,
    source: loaded.source,
    reason: loaded.reason,
    batchRules: loaded.batchRules,
    slots: loaded.slots,
    roles: Object.keys(loaded.batchRules).map((role) => ({ role, ...loaded.batchRules[role] })),
  };
}

/**
 * Merge ONE candidate update onto the current policy and validate the RESULT.
 * `role` updates that role's rule (partial fields allowed); `slots` updates the
 * slot section. Both may be sent in one PUT. No disk write happens here.
 */
export function validatePoolPolicyUpdate({ role = null, rule = null, slots = null, file = null, env = process.env } = {}) {
  const current = loadPoolPolicy({ file, env });
  const hasRole = role != null && String(role).trim() !== "";
  const hasSlots = slots != null;
  if (!hasRole && !hasSlots) {
    return { ok: false, code: "update_required", error: "PUT 需要 {role, rule} 或 {slots}" };
  }
  let candidateRules = { ...current.batchRules };
  if (hasRole) {
    const r = String(role).trim();
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      return { ok: false, code: "rule_required", error: "role 更新需要 rule 对象" };
    }
    candidateRules[r] = { ...(current.batchRules[r] ?? { ...(DEFAULT_BATCH_RULES[r] ?? UNKNOWN_ROLE_RULE), ...rule }), ...rule };
  }
  const validated = validateBatchRules(candidateRules);
  if (!validated.ok) return validated;

  if (hasSlots && (!slots || typeof slots !== "object" || Array.isArray(slots))) {
    return { ok: false, code: "slots_invalid", error: "slots 必须是对象" };
  }
  let candidateSlots = { ...current.slots, ...(hasSlots ? slots : {}) };
  if (!Number.isInteger(candidateSlots.count) || candidateSlots.count < 1 ||
      !Number.isInteger(candidateSlots.maxConcurrent) || candidateSlots.maxConcurrent < 1 ||
      !Array.isArray(candidateSlots.harnessPriority)) {
    return { ok: false, code: "slots_invalid", error: "slots.count/maxConcurrent 必须是 ≥1 整数，harnessPriority 必须是数组" };
  }
  candidateSlots = Object.freeze(candidateSlots);

  return { ok: true, batchRules: validated.batchRules, slots: candidateSlots, role: hasRole ? String(role).trim() : null };
}

/** Validate, then read-modify-write the whole doc (other planes survive). */
export function applyPoolPolicyUpdate({ role = null, rule = null, slots = null, file = null, env = process.env } = {}) {
  const v = validatePoolPolicyUpdate({ role, rule, slots, file, env });
  if (!v.ok) return v;
  const f = file || poolPolicyFilePath({ env });
  const doc = readPolicyDoc(f);
  doc.batchRules = v.batchRules;
  doc.slots = v.slots;
  if (!doc.schema) doc.schema = "facet-pool-policy/v1";
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(doc, null, 2) + "\n", "utf8");
  try { chmodSync(f, 0o600); } catch { /* best-effort; pre-existing mode */ }
  return {
    ok: true,
    file: f,
    role: v.role,
    rule: v.role ? v.batchRules[v.role] : null,
    slots: v.slots,
  };
}

/** Parse batching rules from JSON string (env TIDE_TASK_BATCH_RULES). */
function parseBatchRules(raw) {
  if (!raw || typeof raw !== "string") return DEFAULT_BATCH_RULES;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_BATCH_RULES;
    const out = { ...DEFAULT_BATCH_RULES };
    for (const [role, rule] of Object.entries(parsed)) {
      if (rule && typeof rule === "object") out[role] = { ...DEFAULT_BATCH_RULES[role], ...rule };
    }
    return Object.freeze(out);
  } catch {
    return DEFAULT_BATCH_RULES;
  }
}

/** Get effective batching rules (facet config → built-in defaults). */
function getBatchRules(env = process.env) {
  return loadPoolPolicy({ env }).batchRules;
}

/** Role family normalization: map ledger kind to batching rule key. */
function roleFamilyOf(task) {
  const kind = task?.kind ?? "implement";
  // Merge tasks: merge kind (highest priority check)
  if (kind === "merge") return "merge";
  // CI fix tasks: implement-kind with special marker; detect via changeId pattern or acceptance
  if (task?.changeId?.startsWith("fix-ci-") || task?.acceptance?.some(a => String(a?.id ?? "").includes("ci"))) return "fix-ci";
  // Steward tasks: review-kind with steward marker
  if (task?.card?.source?.tide?.role === "steward") return "steward";
  if (kind === "implement") return "implement";
  if (kind === "review") return "review";
  if (kind === "verify") return "verify";
  return "implement";
}

/**
 * Ledger `needs` is TEXT: JSON array string (current rows) or `|` list (legacy).
 * Normalize so needs-gating fires on real ledger rows, not just array fixtures.
 */
function needsOf(needs) {
  if (Array.isArray(needs)) return needs.filter(Boolean).map(String);
  if (typeof needs === "string" && needs.trim()) {
    try {
      const parsed = JSON.parse(needs);
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map(String);
    } catch { /* fall through to legacy pipe form */ }
    return needs.split("|").filter(Boolean);
  }
  return [];
}

/** Check if a task is dispatchable (can enter card pool). */
function isDispatchable(task) {
  if (!task) return false;
  const status = task.status;
  // Only active non-blocked states are dispatchable
  if (!TASK_ACTIVE_STATES.includes(status)) return false;
  if (status === "blocked") return false;
  // Needs-gated: a task with unsatisfied needs is not dispatchable yet
  // This is checked at offer-time in wave-ledger, but we defend here too
  const needs = needsOf(task.needs);
  if (needs.length > 0) {
    // Caller must supply needs status map; if not available, assume not dispatchable
    return false;
  }
  return true;
}

/** Filter ledger tasks to card pool (dispatchable cards only). */
function projectCardPool(tasks = [], { needsStatus = {} } = {}) {
  return (tasks ?? [])
    .filter(t => isDispatchableWithNeeds(t, needsStatus))
    .map(t => ({ ...t, roleFamily: roleFamilyOf(t) }));
}

function isDispatchableWithNeeds(task, needsStatus) {
  if (!task) return false;
  const status = task.status;
  if (!TASK_ACTIVE_STATES.includes(status)) return false;
  if (status === "blocked") return false;
  const needs = needsOf(task.needs);
  if (needs.length > 0) {
    for (const needId of needs) {
      const needStatus = needsStatus[needId];
      if (needStatus !== "done") return false; // only done satisfies by default
    }
  }
  return true;
}

/** Build tasks from card pool using batching rules. */
function buildTasksFromPool(cardPool = [], { batchRules = getBatchRules() } = {}) {
  if (!cardPool.length) return [];

  // Group cards by role family
  const byRole = new Map();
  for (const card of cardPool) {
    const role = card.roleFamily;
    if (!byRole.has(role)) byRole.set(role, []);
    byRole.get(role).push(card);
  }

  const tasks = [];
  for (const [role, cards] of byRole) {
    const rule = batchRules[role] ?? DEFAULT_BATCH_RULES.implement;
    const roleTasks = batchCardsByRule(cards, rule);
    tasks.push(...roleTasks);
  }

  // Sort by priority (high first), then createdAt (old first), then taskId
  return tasks.sort((a, b) => {
    const pa = a.priority ?? 0;
    const pb = b.priority ?? 0;
    if (pb !== pa) return pb - pa;
    const ca = a.createdAt ?? 0;
    const cb = b.createdAt ?? 0;
    if (ca !== cb) return ca - cb;
    return String(a.taskId ?? "").localeCompare(String(b.taskId ?? ""));
  });
}

function batchCardsByRule(cards, rule) {
  if (!cards.length) return [];

  const { maxCards, sameChange, needsAdjacent, crossChange, sameWorkflow } = rule;
  const tasks = [];
  let remaining = [...cards].sort((a, b) => {
    const ca = a.changeId ?? "";
    const cb = b.changeId ?? "";
    if (ca !== cb) return ca.localeCompare(cb);
    return (a.createdAt ?? 0) - (b.createdAt ?? 0);
  });

  while (remaining.length > 0) {
    const first = remaining.shift();
    const batch = [first];
    const firstChange = first.changeId;

    if (maxCards <= 1) {
      tasks.push(createTaskFromBatch(batch, first));
      continue;
    }

    // Try to add more cards to this batch
    for (let i = 0; i < remaining.length && batch.length < maxCards; i++) {
      const candidate = remaining[i];
      let canAdd = true;

      if (sameChange && candidate.changeId !== firstChange) canAdd = false;
      if (!crossChange && candidate.changeId !== firstChange) canAdd = false;
      // needs 相邻是传递关系：chain-c needs chain-b、chain-b needs chain-a 时三卡同段。
      // 只与队首比会把链尾拆成新任务，违反 spec「1–3 卡 needs 相邻合成一段」。
      if (needsAdjacent && !batch.some(m => areNeedsAdjacent(m, candidate, firstChange, cards))) canAdd = false;
      if (sameWorkflow && !sameWorkflowGroup(first, candidate)) canAdd = false;

      if (canAdd) {
        batch.push(candidate);
        remaining.splice(i, 1);
        i--;
      }
    }

    tasks.push(createTaskFromBatch(batch, first));
  }

  return tasks;
}

function areNeedsAdjacent(first, candidate, firstChange, allCards) {
  // Two implement cards are needs-adjacent if one's taskId is in the other's needs
  // or they are sequential in the same change (e.g., 2.1 done → 2.2 ready)
  const firstNeeds = new Set(needsOf(first.needs));
  const candidateNeeds = new Set(needsOf(candidate.needs));
  if (firstNeeds.has(candidate.taskId) || candidateNeeds.has(first.taskId)) return true;

  // Check sequential task IDs in same change (e.g., "bl-ch-2.1" → "bl-ch-2.2")
  const firstNum = extractTaskNumber(first.taskId);
  const candNum = extractTaskNumber(candidate.taskId);
  if (firstNum != null && candNum != null && firstChange === candidate.changeId) {
    return Math.abs(firstNum - candNum) === 1;
  }
  return false;
}

function extractTaskNumber(taskId) {
  // Extract numeric suffix like "2.1", "2.2" from task IDs
  const m = taskId?.match(/(\d+(?:\.\d+)?)$/);
  return m ? parseFloat(m[1]) : null;
}

function sameWorkflowGroup(a, b) {
  // CI fix tasks: same workflow = same changeId prefix or same acceptance workflow id
  return a.changeId === b.changeId;
}

function createTaskFromBatch(batch, first) {
  const taskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    taskId,
    cards: batch,
    cardIds: batch.map(c => c.taskId),
    roleFamily: first.roleFamily,
    changeId: first.changeId,
    priority: Math.max(...batch.map(c => c.priority ?? 0)),
    createdAt: Math.min(...batch.map(c => c.createdAt ?? 0)),
    status: "queued", // task queue status, not card status
    canStart: true,
  };
}

/** A control on a change must cover every card in a cross-change batch. */
function taskTouchesChange(task, changeId) {
  if (task?.changeId === changeId) return true;
  return Array.isArray(task?.cards) && task.cards.some(card => card?.changeId === changeId);
}

/** Task Queue: ordered list of tasks with control operations. */
class TaskQueue {
  constructor(tasks = [], { pausedChanges = new Set(), pinnedTasks = new Map() } = {}) {
    this.tasks = [...tasks].sort(this._sortFn);
    this.pausedChanges = new Set(pausedChanges); // changeIds that are paused
    this.pinnedTasks = new Map(pinnedTasks); // taskId -> slotId
    this.promotedTasks = new Set(); // taskIds promoted to front
  }

  _sortFn(a, b) {
    const pa = a.priority ?? 0;
    const pb = b.priority ?? 0;
    if (pb !== pa) return pb - pa; // higher priority first
    const ca = a.createdAt ?? 0;
    const cb = b.createdAt ?? 0;
    if (ca !== cb) return ca - cb; // older first
    return String(a.taskId ?? "").localeCompare(String(b.taskId ?? ""));
  }

  /** Get next startable task (respects pause, pin, promote). */
  nextStartable({ slotId = null } = {}) {
    // First, check pinned tasks for this slot
    if (slotId != null) {
      for (const [taskId, pinnedSlot] of this.pinnedTasks) {
        if (pinnedSlot === slotId) {
          const idx = this.tasks.findIndex(t => t.taskId === taskId);
          if (idx >= 0 && this.tasks[idx].canStart && !this.isPaused(this.tasks[idx])) {
            return { task: this.tasks[idx], index: idx };
          }
        }
      }
    }

    // Then promoted tasks
    for (const taskId of this.promotedTasks) {
      const idx = this.tasks.findIndex(t => t.taskId === taskId);
      if (idx >= 0 && this.tasks[idx].canStart && !this.isPaused(this.tasks[idx])) {
        return { task: this.tasks[idx], index: idx };
      }
    }

    // Then FIFO order
    for (let i = 0; i < this.tasks.length; i++) {
      const task = this.tasks[i];
      if (task.canStart && !this.isPaused(task)) {
        // Skip if pinned to another slot
        const pinnedSlot = this.pinnedTasks.get(task.taskId);
        if (pinnedSlot != null && pinnedSlot !== slotId) continue;
        return { task, index: i };
      }
    }
    return null;
  }

  isPaused(task) {
    for (const changeId of this.pausedChanges) {
      if (taskTouchesChange(task, changeId)) return true;
    }
    return false;
  }

  /** Promote a task to front of queue. */
  promote(taskId) {
    this.promotedTasks.add(taskId);
    return this;
  }

  /** Pause all tasks for a change. */
  pauseChange(changeId) {
    this.pausedChanges.add(changeId);
    return this;
  }

  /** Resume a paused change. */
  resumeChange(changeId) {
    this.pausedChanges.delete(changeId);
    return this;
  }

  /** Pin a task to a specific slot. */
  pin(taskId, slotId) {
    this.pinnedTasks.set(taskId, slotId);
    return this;
  }

  /** Unpin a task. */
  unpin(taskId) {
    this.pinnedTasks.delete(taskId);
    return this;
  }

  /** Reprioritize: move task to new priority (re-sorts queue). */
  reprioritize(taskId, newPriority) {
    const idx = this.tasks.findIndex(t => t.taskId === taskId);
    if (idx >= 0) {
      this.tasks[idx] = { ...this.tasks[idx], priority: newPriority };
      this.tasks.sort(this._sortFn);
    }
    return this;
  }

  /** Remove a task (completed/failed). */
  remove(taskId) {
    this.tasks = this.tasks.filter(t => t.taskId !== taskId);
    this.promotedTasks.delete(taskId);
    this.pinnedTasks.delete(taskId);
    return this;
  }

  /** Drain: remove all tasks carrying a card for a change. */
  drainChange(changeId) {
    this.tasks = this.tasks.filter(t => !taskTouchesChange(t, changeId));
    return this;
  }

  /** Get all tasks (for inspection). */
  all() {
    return [...this.tasks];
  }

  /** Get paused changes. */
  getPausedChanges() {
    return [...this.pausedChanges];
  }

  /** Get pinned tasks. */
  getPinnedTasks() {
    return new Map(this.pinnedTasks);
  }
}

/** Slot Runner interface: event-driven task execution. */
class SlotRunner {
  constructor({ slots = DEFAULT_SLOTS.count, queue, onTaskStart = null, onTaskEnd = null } = {}) {
    this.slots = new Map(); // slotId -> { task, startedAt, status }
    this.freeSlots = new Set();
    this.queue = queue;
    this.onTaskStart = onTaskStart;
    this.onTaskEnd = onTaskEnd;
    this.events = []; // event log for testing

    // Initialize free slots
    for (let i = 1; i <= slots; i++) {
      this.freeSlots.add(i);
    }
  }

  /** Get count of free slots. */
  get freeCount() {
    return this.freeSlots.size;
  }

  /** Get count of busy slots. */
  get busyCount() {
    return this.slots.size;
  }

  /** Event: task ended (success or failure) → slot freed → take next. */
  async onTaskComplete(slotId, { success = true, reason = null } = {}) {
    const slot = this.slots.get(slotId);
    if (!slot) return { ok: false, error: `Slot ${slotId} not busy` };

    const task = slot.task;
    this.slots.delete(slotId);
    this.freeSlots.add(slotId);

    this.events.push({ kind: "task_complete", slotId, taskId: task.taskId, success, reason, at: Date.now() });

    if (this.onTaskEnd) await this.onTaskEnd(task, { success, reason });

    // Immediately try to fill the slot
    return this.fillSlot(slotId);
  }

  /** Event: task failed to start → slot freed immediately. */
  async onTaskStartFailed(slotId, { reason = null } = {}) {
    const slot = this.slots.get(slotId);
    if (!slot) return { ok: false, error: `Slot ${slotId} not busy` };

    const task = slot.task;
    this.slots.delete(slotId);
    this.freeSlots.add(slotId);

    this.events.push({ kind: "task_start_failed", slotId, taskId: task.taskId, reason, at: Date.now() });

    // 启动失败回收：fillSlot 已把任务从队列摘掉，必须放回，否则任务静默丢失。
    this._requeue(task);
    // This tick goes to another queue head (no hot retry of the same task); re-arm after.
    task.canStart = false;
    try {
      return await this.fillSlot(slotId);
    } finally {
      task.canStart = true;
    }
  }

  /** Event: new task added to queue → try to fill free slots. */
  async onTaskEnqueued(task) {
    // Add task to queue first
    this.queue.tasks.push(task);
    this.queue.tasks.sort(this.queue._sortFn);
    this.events.push({ kind: "task_enqueued", taskId: task.taskId, at: Date.now() });
    // Try to fill any free slot
    for (const slotId of this.freeSlots) {
      await this.fillSlot(slotId);
    }
  }

  /** Event: queue reordered (promote/pause/pin) → re-evaluate slots. */
  async onQueueReordered() {
    this.events.push({ kind: "queue_reordered", at: Date.now() });
    // For pinned slots, check if the pinned task is still startable
    for (const [slotId, slot] of this.slots) {
      const pinnedSlot = this.queue.getPinnedTasks().get(slot.task.taskId);
      if (pinnedSlot === slotId) continue; // correctly pinned
      // If the running task is no longer the pinned one for this slot, we could preempt
      // but spec says pin only affects queue order, not running tasks
    }
    // Try to fill free slots
    for (const slotId of this.freeSlots) {
      await this.fillSlot(slotId);
    }
  }

  /** Re-insert a task that fillSlot removed, keeping queue priority/FIFO order. */
  _requeue(task) {
    task.canStart = true;
    this.queue.tasks.push(task);
    this.queue.tasks.sort(this.queue._sortFn);
  }

  /** Fill a specific slot with next startable task. */
  async fillSlot(slotId) {
    if (!this.freeSlots.has(slotId)) return { ok: false, error: `Slot ${slotId} not free` };

    const next = this.queue.nextStartable({ slotId });
    if (!next) {
      this.events.push({ kind: "pool_empty", slotId, at: Date.now() });
      return { ok: true, started: false, reason: "no_startable_task" };
    }

    const { task, index } = next;
    // Remove from queue
    this.queue.tasks.splice(index, 1);
    this.queue.promotedTasks.delete(task.taskId);

    // Assign to slot
    this.slots.set(slotId, { task, startedAt: Date.now(), status: "starting" });
    this.freeSlots.delete(slotId);

    this.events.push({ kind: "task_started", slotId, taskId: task.taskId, at: Date.now() });

    if (this.onTaskStart) {
      try {
        await this.onTaskStart(task, slotId);
        this.slots.get(slotId).status = "running";
      } catch (e) {
        // Start failed, revert: slot free and the task goes back into the queue.
        this.slots.delete(slotId);
        this.freeSlots.add(slotId);
        this._requeue(task);
        throw e;
      }
    }

    return { ok: true, started: true, taskId: task.taskId, slotId };
  }

  /** Fill all free slots. */
  async fillAllFree() {
    const results = [];
    for (const slotId of [...this.freeSlots]) {
      const r = await this.fillSlot(slotId);
      results.push(r);
      // Don't break on "no_startable_task" for this slot - other slots might have pinned tasks
      if (!r.started && r.reason !== "no_startable_task") break;
    }
    return results;
  }

  /** Get slot status. */
  getSlotStatus(slotId) {
    const slot = this.slots.get(slotId);
    if (slot) return { slotId, status: slot.status, taskId: slot.task.taskId, task: slot.task, startedAt: slot.startedAt };
    if (this.freeSlots.has(slotId)) return { slotId, status: "free" };
    return { slotId, status: "unknown" };
  }

  /** Get all slots status. Slot IDs are 1..total; total = busy + free. */
  getAllSlotsStatus() {
    const total = this.slots.size + this.freeSlots.size;
    const out = [];
    for (let i = 1; i <= total; i++) {
      out.push(this.getSlotStatus(i));
    }
    return out;
  }

  /** Get event log. */
  getEvents() {
    return [...this.events];
  }
}

/** High-level: build pool → queue → runner from ledger tasks. */
async function createTaskPoolFromLedger(tasks, options = {}) {
  const { needsStatus = {}, batchRules = getBatchRules(), slots = loadPoolPolicy().slots.count, ...runnerOpts } = options;

  // 1. Project card pool
  const cardPool = projectCardPool(tasks, { needsStatus });

  // 2. Build tasks (a paused change contributes no cards, hence no tasks)
  const paused = new Set(options.pausedChanges ?? []);
  const buildableCards = cardPool.filter(c => !paused.has(c.changeId));
  const builtTasks = buildTasksFromPool(buildableCards, { batchRules });

  // 3. Create queue
  const queue = new TaskQueue(builtTasks, {
    pausedChanges: options.pausedChanges,
    pinnedTasks: options.pinnedTasks,
  });

  // 4. Create runner
  const runner = new SlotRunner({ slots, queue, ...runnerOpts });

  return { cardPool, queue, runner };
}

export {
  TASK_STATES,
  TASK_ACTIVE_STATES,
  DEFAULT_BATCH_RULES,
  parseBatchRules,
  getBatchRules,
  roleFamilyOf,
  isDispatchable,
  projectCardPool,
  buildTasksFromPool,
  batchCardsByRule,
  createTaskFromBatch,
  TaskQueue,
  SlotRunner,
  createTaskPoolFromLedger,
};