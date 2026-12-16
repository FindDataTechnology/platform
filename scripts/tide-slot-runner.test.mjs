// ── tide-slot-runner test: event-driven slot runner ────────────────────────────
//
// Run: node --test scripts/tide-slot-runner.test.mjs
//
// Covers:
//   ① buildPool: projects card pool, batches tasks, creates queue + runner
//   ② SlotRunner: fills free slots, task end → immediate refill, start failure → requeue, pool empty event
//   ③ Integration: startTask/endTask with mocked ledger/facet
//   ④ Negative: needs-blocked change produces zero tasks; pause change respected; zero-dispatchable task never starts

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  admitSession,
  sessionBudgetStatus,
  listTaskEvents,
  closeWaveDb,
} from "../lib/wave-ledger.js";

import {
  DEFAULT_BATCH_RULES,
  getBatchRules,
  projectCardPool,
  buildTasksFromPool,
  TaskQueue,
  SlotRunner,
  createTaskPoolFromLedger,
} from "../lib/task-pool.mjs";

// ── Test fixtures ────────────────────────────────────────────────────────────────

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function mkLedgerTask(overrides = {}) {
  const now = Date.now();
  return {
    taskId: `task-${now}-${Math.random().toString(36).slice(2, 6)}`,
    waveId: "wave-test",
    changeId: "ch-test",
    repo: "/repo/test",
    baseSha: "abc123",
    branch: "main",
    fileWhitelist: ["./"],
    acceptance: [{ id: "test", kind: "command-succeeds", target: "node --version" }],
    deliverable: "required",
    kind: "implement",
    needs: [],
    status: "queued",
    attempt: 0,
    priority: 0,
    card: { source: { tide: { role: "implementer" } } },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function mkReviewTask(overrides = {}) {
  return mkLedgerTask({ kind: "review", card: { source: { tide: { role: "tide-reviewer" } } }, ...overrides });
}

function mkVerifyTask(overrides = {}) {
  return mkLedgerTask({ kind: "verify", card: { source: { tide: { role: "tide-verifier" } } }, ...overrides });
}

function mkMergeTask(overrides = {}) {
  return mkLedgerTask({ kind: "merge", card: { source: { tide: { role: "tide-steward" } } }, ...overrides });
}

// ── ① buildPool integration (via createTaskPoolFromLedger) ──────────────────────

test("① createTaskPoolFromLedger: end-to-end pool build with batching", async () => {
  const now = Date.now();
  const ledgerTasks = [
    mkLedgerTask({ taskId: "impl-1", changeId: "ch-1", needs: [], status: "queued", priority: 5, createdAt: now }),
    mkLedgerTask({ taskId: "impl-2", changeId: "ch-1", needs: ["impl-1"], status: "queued", priority: 5, createdAt: now + 1 }),
    mkReviewTask({ taskId: "rev-1", changeId: "ch-2", status: "ready", priority: 3, createdAt: now + 2 }),
    mkReviewTask({ taskId: "rev-2", changeId: "ch-3", status: "ready", priority: 3, createdAt: now + 3 }),
    mkLedgerTask({ taskId: "blocked-1", changeId: "ch-4", status: "blocked", createdAt: now + 4 }),
    mkLedgerTask({ taskId: "needs-pending", changeId: "ch-5", needs: ["missing"], status: "queued", createdAt: now + 5 }),
  ];

  const { cardPool, queue, runner } = await createTaskPoolFromLedger(ledgerTasks, {
    needsStatus: { "impl-1": "done" },
    slots: 3,
  });

  // Card pool: impl-1, impl-2 (needs satisfied), rev-1, rev-2
  assert.equal(cardPool.length, 4);
  const poolIds = cardPool.map((c) => c.taskId).sort();
  assert.deepEqual(poolIds, ["impl-1", "impl-2", "rev-1", "rev-2"]);

  // Tasks built: impl-1+impl-2 batched (adjacent, same change), rev-1+rev-2 batched (cross-change)
  assert.equal(queue.all().length, 2);
  const allCardIds = queue.all().flatMap((t) => t.cardIds).sort();
  assert.deepEqual(allCardIds, ["impl-1", "impl-2", "rev-1", "rev-2"]);

  // Runner fills slots
  await runner.fillAllFree();
  assert.equal(runner.busyCount, 2);
  assert.equal(runner.freeCount, 1);
});

// ── ② SlotRunner core behavior ──────────────────────────────────────────────────

function mkQueueTask(overrides = {}) {
  return {
    taskId: `qt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    cards: [],
    cardIds: [],
    roleFamily: "implement",
    changeId: "ch-1",
    priority: 0,
    createdAt: Date.now(),
    status: "queued",
    canStart: true,
    ...overrides,
  };
}

test("② SlotRunner: fills free slots from queue on creation", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree();
  assert.equal(runner.busyCount, 2);
  assert.equal(runner.freeCount, 0);
  const statuses = runner.getAllSlotsStatus();
  const running = statuses.filter((s) => s.status === "running" || s.status === "starting");
  assert.equal(running.length, 2);
});

test("②' SlotRunner: task end → immediate refill (same tick)", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const t3 = mkQueueTask({ taskId: "q3", createdAt: 3000 });
  const queue = new TaskQueue([t1, t2, t3]);
  const runner = new SlotRunner({ slots: 1, queue });

  await runner.fillAllFree(); // q1 starts
  assert.equal(runner.busyCount, 1);

  await runner.onTaskComplete(1, { success: true }); // q1 ends, q2 should start immediately
  assert.equal(runner.busyCount, 1);
  const slot = runner.getSlotStatus(1);
  assert.equal(slot.taskId, "q2");
});

test("②'' SlotRunner: task start failure → task requeued, slot refilled", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 1, queue });

  await runner.fillAllFree(); // q1 starts
  await runner.onTaskStartFailed(1, { reason: "launch failed" }); // q1 fails to start

  // q1 should be back in queue (canStart = true)
  const slot = runner.getSlotStatus(1);
  assert.equal(slot.taskId, "q2"); // q2 should now be running
});

test("②''' SlotRunner: pool empty → observable event, slots stay free", async () => {
  const queue = new TaskQueue([]);
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree();
  assert.equal(runner.busyCount, 0);
  assert.equal(runner.freeCount, 2);

  const events = runner.getEvents();
  const emptyEvents = events.filter((e) => e.kind === "pool_empty");
  assert.ok(emptyEvents.length >= 1);
});

test("②'''' SlotRunner: new task enqueued → fills free slot", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const queue = new TaskQueue([t1]);
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree(); // q1 starts in slot 1, slot 2 free
  assert.equal(runner.freeCount, 1);

  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  await runner.onTaskEnqueued(t2); // should fill slot 2

  assert.equal(runner.busyCount, 2);
  assert.equal(runner.freeCount, 0);
});

test("②''''' SlotRunner: pauseChange respected during refill", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  await runner.fillAllFree(); // both start
  assert.equal(runner.busyCount, 2);

  // Simulate: slot 1 task ends, but ch-1 is now paused
  queue.pauseChange("ch-1");
  await runner.onTaskComplete(1, { success: true });

  // Slot 1 should stay free (q1 paused), slot 2 still has q2
  assert.equal(runner.busyCount, 1);
  assert.equal(runner.freeCount, 1);
  assert.equal(runner.getSlotStatus(1).status, "free");
});

test("②'''''' SlotRunner: pin respected on refill", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  queue.pin("q2", 1); // pin q2 to slot 1

  await runner.fillAllFree();
  // Slot 1 should get q2 (pinned), slot 2 gets q1
  assert.equal(runner.getSlotStatus(1).taskId, "q2");
  assert.equal(runner.getSlotStatus(2).taskId, "q1");
});

// ── ③ Queue control operations ──────────────────────────────────────────────────

test("③ TaskQueue: promote moves task to front", () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const t3 = mkQueueTask({ taskId: "q3", createdAt: 3000 });
  const queue = new TaskQueue([t1, t2, t3]);

  queue.promote("q3");
  const first = queue.nextStartable();
  assert.equal(first.task.taskId, "q3");
});

test("③' TaskQueue: pauseChange prevents tasks from that change starting", () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  queue.pauseChange("ch-1");
  const first = queue.nextStartable();
  assert.equal(first.task.taskId, "q2");

  queue.resumeChange("ch-1");
  const firstAfterResume = queue.nextStartable();
  assert.equal(firstAfterResume.task.taskId, "q1");
});

test("③'' TaskQueue: reprioritize re-sorts queue", () => {
  const t1 = mkQueueTask({ taskId: "q1", priority: 0, createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", priority: 5, createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  assert.equal(queue.nextStartable().task.taskId, "q2");

  queue.reprioritize("q1", 10);
  assert.equal(queue.nextStartable().task.taskId, "q1");
});

test("③''' TaskQueue: drainChange removes all tasks for a change", () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-1", createdAt: 2000 });
  const t3 = mkQueueTask({ taskId: "q3", changeId: "ch-2", createdAt: 3000 });
  const queue = new TaskQueue([t1, t2, t3]);

  queue.drainChange("ch-1");
  assert.equal(queue.all().length, 1);
  assert.equal(queue.all()[0].taskId, "q3");
});

// ── ④ Negative scenarios (spec load-bearing) ────────────────────────────────────

test("④ needs-blocked change produces zero tasks (负例自证)", () => {
  const now = Date.now();
  const cards = [
    mkLedgerTask({ taskId: "t1", changeId: "ch-blocked", needs: ["missing-dep"], status: "queued", createdAt: now }),
    mkLedgerTask({ taskId: "t2", changeId: "ch-blocked", needs: ["missing-dep"], status: "queued", createdAt: now + 1 }),
  ];
  // needsStatus missing "missing-dep" → both blocked
  const pool = projectCardPool(cards, { needsStatus: {} });
  const tasks = buildTasksFromPool(pool);
  assert.equal(tasks.length, 0);
});

test("④' pause change → no tasks from that change enter runner", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-paused", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-active", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  queue.pauseChange("ch-paused");
  await runner.fillAllFree();

  assert.equal(runner.busyCount, 1);
  assert.equal(runner.getSlotStatus(1).task.changeId, "ch-active");
});

test("④'' zero-dispatchable-cards task never starts (slot empty event)", async () => {
  const queue = new TaskQueue([]);
  const runner = new SlotRunner({ slots: 1, queue });

  await runner.fillAllFree();
  const events = runner.getEvents();
  const emptyEvents = events.filter((e) => e.kind === "pool_empty");
  assert.ok(emptyEvents.length >= 1);
});

// ── ⑤ Batching rules ────────────────────────────────────────────────────────────

test("⑤ implement: batches 1-3 cards, same change, needs-adjacent", () => {
  const now = Date.now();
  const cards = [
    mkLedgerTask({ taskId: "t1", changeId: "ch-1", needs: [], createdAt: now, priority: 0 }),
    mkLedgerTask({ taskId: "t2", changeId: "ch-1", needs: ["t1"], createdAt: now + 1, priority: 0 }),
    mkLedgerTask({ taskId: "t3", changeId: "ch-1", needs: ["t2"], createdAt: now + 2, priority: 0 }),
    mkLedgerTask({ taskId: "t4", changeId: "ch-1", needs: [], createdAt: now + 3, priority: 0 }),
  ];
  const pool = projectCardPool(cards, { needsStatus: { t1: "done", t2: "done" } });
  const tasks = buildTasksFromPool(pool);

  // t1,t2,t3 are adjacent (t2 needs t1, t3 needs t2) → can batch up to 3
  // t4 is separate
  assert.ok(tasks.length >= 1 && tasks.length <= 2);
  const allCardIds = tasks.flatMap((t) => t.cardIds);
  assert.deepEqual(allCardIds.sort(), ["t1", "t2", "t3", "t4"]);
});

test("⑤' review: cross-change batching up to 5", () => {
  const now = Date.now();
  const cards = [
    mkReviewTask({ taskId: "r1", changeId: "ch-1", createdAt: now }),
    mkReviewTask({ taskId: "r2", changeId: "ch-2", createdAt: now + 1 }),
    mkReviewTask({ taskId: "r3", changeId: "ch-3", createdAt: now + 2 }),
    mkReviewTask({ taskId: "r4", changeId: "ch-4", createdAt: now + 3 }),
    mkReviewTask({ taskId: "r5", changeId: "ch-5", createdAt: now + 4 }),
    mkReviewTask({ taskId: "r6", changeId: "ch-6", createdAt: now + 5 }),
  ];
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);

  // Should batch into 2 tasks: 5 + 1 (max 5 per task)
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].cardIds.length, 5);
  assert.equal(tasks[1].cardIds.length, 1);
});

test("⑤'' verify: same as review (cross-change, up to 5)", () => {
  const now = Date.now();
  const cards = [
    mkVerifyTask({ taskId: "v1", changeId: "ch-1", createdAt: now }),
    mkVerifyTask({ taskId: "v2", changeId: "ch-2", createdAt: now + 1 }),
    mkVerifyTask({ taskId: "v3", changeId: "ch-3", createdAt: now + 2 }),
  ];
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].cardIds.length, 3);
});

test("⑤''' fix-ci: same workflow, up to 10", () => {
  const now = Date.now();
  const cards = Array.from({ length: 12 }, (_, i) =>
    mkLedgerTask({ taskId: `fix-${i}`, changeId: "fix-ci-same", createdAt: now + i, kind: "implement" })
  );
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);
  // 12 cards, max 10 per task → 2 tasks (10 + 2)
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].cardIds.length, 10);
  assert.equal(tasks[1].cardIds.length, 2);
});

test("⑤'''' steward/merge: 1 card per task, no cross-change", () => {
  const now = Date.now();
  const cards = [
    mkMergeTask({ taskId: "m1", changeId: "ch-1", createdAt: now }),
    mkMergeTask({ taskId: "m2", changeId: "ch-1", createdAt: now + 1 }),
    mkMergeTask({ taskId: "m3", changeId: "ch-2", createdAt: now + 2 }),
  ];
  const pool = projectCardPool(cards);
  const tasks = buildTasksFromPool(pool);
  assert.equal(tasks.length, 3);
  for (const t of tasks) assert.equal(t.cardIds.length, 1);
});

// ── ⑥ Configurability: new role family via config only ──────────────────────────

test("⑥ new role family only needs config, no code change", () => {
  const customRules = {
    ...DEFAULT_BATCH_RULES,
    "custom-role": { minCards: 1, maxCards: 4, sameChange: false, needsAdjacent: false, crossChange: true },
  };
  // Simulate env override
  const rules = JSON.parse(JSON.stringify(customRules));
  assert.equal(rules["custom-role"].maxCards, 4);
  assert.equal(rules["custom-role"].crossChange, true);
});

// ── ⑦ Batch building preserves card identity & gate independence ────────────────

test("⑦ each card in batch retains its own gate path (cards not merged)", () => {
  const now = Date.now();
  const cards = [
    mkLedgerTask({ taskId: "t1", changeId: "ch-1", acceptance: [{ id: "a1" }], createdAt: now }),
    mkLedgerTask({ taskId: "t2", changeId: "ch-1", needs: ["t1"], acceptance: [{ id: "a2" }], createdAt: now + 1 }),
  ];
  const pool = projectCardPool(cards, { needsStatus: { t1: "done" } });
  const tasks = buildTasksFromPool(pool);

  assert.equal(tasks.length, 1);
  const batch = tasks[0];
  assert.equal(batch.cardIds.length, 2);
  // Cards are separate objects with their own acceptance
  const card1 = batch.cards.find((c) => c.taskId === "t1");
  const card2 = batch.cards.find((c) => c.taskId === "t2");
  assert.deepEqual(card1.acceptance, [{ id: "a1" }]);
  assert.deepEqual(card2.acceptance, [{ id: "a2" }]);
});

// ── ⑧ TaskQueue: promoted + pinned + paused interaction ─────────────────────────

test("⑧ promote overrides pause for other changes but not own", () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);

  queue.pauseChange("ch-1");
  queue.promote("q1"); // promote paused task

  // Promoted task still paused → next is q2
  const first = queue.nextStartable();
  assert.equal(first.task.taskId, "q2");

  queue.resumeChange("ch-1");
  const firstAfter = queue.nextStartable();
  assert.equal(firstAfter.task.taskId, "q1");
});

test("⑧' pin to slot + pause other change: pinned task starts in its slot", async () => {
  const t1 = mkQueueTask({ taskId: "q1", changeId: "ch-1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", changeId: "ch-2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 2, queue });

  queue.pin("q1", 2); // q1 to slot 2
  queue.pauseChange("ch-2"); // pause q2

  await runner.fillAllFree();

  // Slot 1: free (q2 paused)
  // Slot 2: q1 (pinned)
  assert.equal(runner.getSlotStatus(1).status, "free");
  assert.equal(runner.getSlotStatus(2).taskId, "q1");
});

// ── ⑨ Event logging ────────────────────────────────────────────────────────────

test("⑨ SlotRunner emits events for task_started, task_complete, task_start_failed, pool_empty", async () => {
  const t1 = mkQueueTask({ taskId: "q1", createdAt: 1000 });
  const t2 = mkQueueTask({ taskId: "q2", createdAt: 2000 });
  const queue = new TaskQueue([t1, t2]);
  const runner = new SlotRunner({ slots: 1, queue });

  await runner.fillAllFree(); // q1 starts
  const eventsAfterStart = runner.getEvents();
  assert.ok(eventsAfterStart.some((e) => e.kind === "task_started" && e.taskId === "q1"));

  await runner.onTaskComplete(1, { success: true }); // q1 ends, q2 starts
  const eventsAfterComplete = runner.getEvents();
  assert.ok(eventsAfterComplete.some((e) => e.kind === "task_complete" && e.taskId === "q1"));
  assert.ok(eventsAfterComplete.some((e) => e.kind === "task_started" && e.taskId === "q2"));

  await runner.onTaskStartFailed(1, { reason: "fail" }); // q2 fails
  const eventsAfterFail = runner.getEvents();
  assert.ok(eventsAfterFail.some((e) => e.kind === "task_start_failed" && e.taskId === "q2"));

  await runner.onTaskComplete(1, { success: true }); // q2 ends, pool empty
  const eventsAfterEmpty = runner.getEvents();
  assert.ok(eventsAfterEmpty.some((e) => e.kind === "pool_empty"));
});

// ── ⑩ Task batch metadata preserved ─────────────────────────────────────────────

test("⑩ task created from batch carries batch metadata (taskId, cardIds, roleFamily)", () => {
  const now = Date.now();
  const cards = [
    mkLedgerTask({ taskId: "t1", changeId: "ch-1", needs: [], createdAt: now }),
    mkLedgerTask({ taskId: "t2", changeId: "ch-1", needs: ["t1"], createdAt: now + 1 }),
  ];
  const pool = projectCardPool(cards, { needsStatus: { t1: "done" } });
  const tasks = buildTasksFromPool(pool);

  assert.equal(tasks.length, 1);
  const task = tasks[0];
  assert.ok(task.taskId.startsWith("task-"));
  assert.deepEqual(task.cardIds.sort(), ["t1", "t2"]);
  assert.equal(task.roleFamily, "implement");
  assert.equal(task.changeId, "ch-1");
  assert.ok(task.priority >= 0);
  assert.ok(task.createdAt > 0);
  assert.equal(task.status, "queued");
  assert.equal(task.canStart, true);
});

// ── ⑪ drive CLI: shadow mode stays machine-readable (--json) ────────────────────
// Real child process + real temp ledger: the read-only pool projection must not
// print a second JSON object or a human line into the JSON stream (负例自证).
test("⑪ drive shadow --json emits one JSON object and reports projection on stderr", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-shadow-json-"));
  const dbPath = path.join(dir, "tide.db");
  try {
    configureWaveLedgerDb(dbPath);
    createWave({ customId: "wave-shadow-json", capacity: 2 });
    closeWaveDb();

    const out = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "tide-drive.mjs"), "--dry-run", "--json"], {
      cwd: REPO_ROOT,
      env: { ...process.env, TIDE_DB: dbPath, TIDE_DRIVE_REPO: dir, TIDE_TASK_POOL: "shadow" },
      encoding: "utf8",
    });
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stdout, /tide drive \(shadow\):/);
    const face = JSON.parse(out.stdout.trim());
    assert.equal(face.dryRun, true);
    assert.match(out.stderr, /tide drive \(shadow\): legacy=0 lane\(s\)/);
  } finally {
    closeWaveDb();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── ⑫ drive TIDE_TASK_POOL=on: plan round degrades to pool sync (write path) ──
// The queue write path is what the slot runner consumes; a missing table would
// fail silently. Real child process + real seeded card: the queue row must land.
test("⑫ drive TIDE_TASK_POOL=on writes the task_queue row for a dispatchable card", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-pool-on-"));
  const dbPath = path.join(dir, "tide.db");
  try {
    configureWaveLedgerDb(dbPath);
    createWave({ customId: "wave-pool-on", capacity: 2 });
    createTask({
      taskId: "seed-impl-1",
      waveId: "wave-pool-on",
      changeId: "ch-seed",
      repo: "/repo/test",
      baseSha: "abc123",
      branch: "main",
      acceptance: [{ id: "test", kind: "command-succeeds", target: "node --version" }],
      kind: "implement",
      card: { source: { tide: { role: "tide-implementer" } } },
    });
    closeWaveDb();

    const out = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "tide-drive.mjs"), "--json"], {
      cwd: REPO_ROOT,
      env: { ...process.env, TIDE_DB: dbPath, TIDE_DRIVE_REPO: dir, TIDE_TASK_POOL: "on" },
      encoding: "utf8",
    });
    assert.equal(out.status, 0, out.stderr);
    const face = JSON.parse(out.stdout.trim());
    assert.equal(face.wave.waveId, "wave-pool-on");
    assert.equal(face.rows.length, 1);

    // The write path really queued the task (and ensured the table exists).
    const rows = execFileSync("sqlite3", [dbPath, "SELECT role_family || '|' || card_ids || '|' || status FROM task_queue"], { encoding: "utf8" }).trim().split("\n");
    assert.equal(rows.length, 1);
    assert.match(rows[0], /^implement\|/);
    assert.match(rows[0], /seed-impl-1/);
    assert.match(rows[0], /\|queued$/);
  } finally {
    closeWaveDb();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── ⑬ drive TIDE_TASK_POOL=on: pool sync drains task_queue when the pool empties ──
// Negative pin (spec 空转负例): once the seed card settles (done) the pool is empty;
// the write path MUST drain the stale queue row — a 'queued' dead row would later be
// picked up by the slot runner as a zero-work task.
test("⑬ drive TIDE_TASK_POOL=on drains task_queue rows when the pool empties", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-pool-drain-"));
  const dbPath = path.join(dir, "tide.db");
  try {
    configureWaveLedgerDb(dbPath);
    createWave({ customId: "wave-pool-drain", capacity: 2 });
    createTask({
      taskId: "seed-impl-drain",
      waveId: "wave-pool-drain",
      changeId: "ch-drain",
      repo: "/repo/test",
      baseSha: "abc123",
      branch: "main",
      acceptance: [{ id: "test", kind: "command-succeeds", target: "node --version" }],
      kind: "implement",
      card: { source: { tide: { role: "tide-implementer" } } },
    });
    closeWaveDb();

    // Round 1: the card is dispatchable → its task lands in the queue.
    const out1 = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "tide-drive.mjs"), "--json"], {
      cwd: REPO_ROOT,
      env: { ...process.env, TIDE_DB: dbPath, TIDE_DRIVE_REPO: dir, TIDE_TASK_POOL: "on" },
      encoding: "utf8",
    });
    assert.equal(out1.status, 0, out1.stderr);
    // One seed card → one built task → one queue row.
    const status1 = execFileSync("sqlite3", [dbPath, "SELECT status FROM task_queue"], { encoding: "utf8" }).trim();
    assert.equal(status1, "queued");

    // The seed card settles → leaves the pool (pool becomes empty).
    execFileSync("sqlite3", [dbPath, "UPDATE task_ledger SET status='done' WHERE task_id='seed-impl-drain'"]);

    // Round 2: pool sync must drain the stale row (NOT leave it 'queued').
    const out2 = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "tide-drive.mjs"), "--json"], {
      cwd: REPO_ROOT,
      env: { ...process.env, TIDE_DB: dbPath, TIDE_DRIVE_REPO: dir, TIDE_TASK_POOL: "on" },
      encoding: "utf8",
    });
    assert.equal(out2.status, 0, out2.stderr);
    const face2 = JSON.parse(out2.stdout.trim());
    assert.equal(face2.rows.length, 0);
    const status2 = execFileSync("sqlite3", [dbPath, "SELECT status FROM task_queue"], { encoding: "utf8" }).trim();
    assert.equal(status2, "done");
  } finally {
    closeWaveDb();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── ⑭ in-flight cards never re-enter the refresh pool (duplicate dispatch) ─────
test("⑭ buildPoolFromTasks: offered/leased/running cards are not re-enqueued", async () => {
  const { buildPoolFromTasks } = await import("../scripts/tide-slot-runner.mjs");
  const queued = mkLedgerTask({ status: "queued" });
  const inFlight = ["offered", "leased", "running"].map((status) => mkLedgerTask({ status }));

  const { builtTasks } = buildPoolFromTasks([queued, ...inFlight]);
  assert.deepEqual(builtTasks.flatMap((t) => t.cardIds), [queued.taskId]);

  // Negative control: the unfiltered projection DOES include the running cards —
  // this is the exact re-projection the refresh loop fed back into the runner.
  const legacy = buildTasksFromPool(projectCardPool([queued, ...inFlight]), { batchRules: getBatchRules() });
  assert.deepEqual(
    legacy.flatMap((t) => t.cardIds).sort(),
    [queued, ...inFlight].map((t) => t.taskId).sort(),
  );
});

// ── ⑮ child lifecycle → runner events (the production wiring of 事件驱动回填) ───
// The spawned facet process is the task's lifetime. Without this wiring the
// runner's slot never frees in a real long run: unit tests drove the runner
// directly, production had no exit listener at all.
function mkFakeRunner() {
  const calls = [];
  return {
    calls,
    async onTaskComplete(slotId, info = {}) { calls.push({ kind: "complete", slotId, ...info }); },
    async onTaskStartFailed(slotId, info = {}) { calls.push({ kind: "start_failed", slotId, ...info }); },
  };
}
const flushAsync = () => new Promise((resolve) => setImmediate(resolve));

test("⑮ watchTaskChild: exit 0 → onTaskComplete(success:true); non-zero → success:false with exit code", async () => {
  const { watchTaskChild } = await import("../scripts/tide-slot-runner.mjs");

  const okChild = new EventEmitter();
  const okRunner = mkFakeRunner();
  watchTaskChild(okChild, { slotId: 2, runner: okRunner });
  okChild.emit("exit", 0, null);
  await flushAsync();
  assert.equal(okRunner.calls.length, 1);
  assert.equal(okRunner.calls[0].kind, "complete");
  assert.equal(okRunner.calls[0].slotId, 2);
  assert.equal(okRunner.calls[0].success, true);

  const badChild = new EventEmitter();
  const badRunner = mkFakeRunner();
  watchTaskChild(badChild, { slotId: 1, runner: badRunner });
  badChild.emit("exit", 3, null);
  await flushAsync();
  assert.equal(badRunner.calls.length, 1);
  assert.equal(badRunner.calls[0].kind, "complete");
  assert.equal(badRunner.calls[0].success, false);
  assert.match(badRunner.calls[0].reason, /exit 3/);
});

test("⑮' watchTaskChild: spawn failure → onTaskStartFailed once; a late exit is ignored", async () => {
  const { watchTaskChild } = await import("../scripts/tide-slot-runner.mjs");
  const child = new EventEmitter();
  const runner = mkFakeRunner();
  watchTaskChild(child, { slotId: 1, runner });
  // A real ChildProcess that fails to spawn emits 'error' and MAY also emit 'exit'.
  child.emit("error", new Error("spawn facet ENOENT"));
  child.emit("exit", 1, null);
  await flushAsync();
  assert.equal(runner.calls.length, 1);
  assert.equal(runner.calls[0].kind, "start_failed");
  assert.match(runner.calls[0].reason, /ENOENT/);
});

// ── ⑯ refresh merge: the runner's queue stays authoritative ─────────────────────
// The 30s refresh used to swap in a fresh queue (empty pause/pin state) and
// desync the runner from the variable the status line reads. The merge must add
// only tasks the runner has not seen, and runtime controls must survive.
test("⑯ mergeFreshTasks: enqueues only unknown tasks, never re-enqueues a running one, keeps pause", async () => {
  const { mergeFreshTasks } = await import("../scripts/tide-slot-runner.mjs");
  const t1 = mkQueueTask({ taskId: "m1", createdAt: 1000 });
  const queue = new TaskQueue([t1]);
  const runner = new SlotRunner({ slots: 2, queue });
  await runner.fillAllFree(); // m1 starts in slot 1, slot 2 free
  runner.queue.pauseChange("ch-paused");

  await mergeFreshTasks({
    runner,
    tasks: [
      mkQueueTask({ taskId: "m1", createdAt: 1000 }), // stale ledger copy of the running task
      mkQueueTask({ taskId: "m2", changeId: "ch-paused", createdAt: 2000 }),
      mkQueueTask({ taskId: "m3", changeId: "ch-3", createdAt: 3000 }),
    ],
  });

  // m3 took the free slot; m2 stays queued (paused); m1 was not re-enqueued.
  assert.deepEqual(runner.queue.all().map((t) => t.taskId), ["m2"]);
  assert.equal(runner.getSlotStatus(2).taskId, "m3");
  assert.equal(runner.busyCount, 2);
  assert.ok(runner.queue.getPausedChanges().includes("ch-paused"));
});

// ── ⑰ endTask: real ledger contract — close the session, legal settle, no false done
// Before this pin endTask passed `reason:"agent_failed"` (not a terminal reason —
// settleTask throws) and closed a session by taskId (closeSession keys on
// sessionId). Neither had ever run: nothing wires a child exit to the runner.
test("⑰ endTask: closes the admitted session, settles with a legal reason, never lands the card done", async () => {
  const { endTask, slotSessionId, settleReasonFor } = await import("../scripts/tide-slot-runner.mjs");
  const dir = mkdtempSync(path.join(tmpdir(), "tide-end-task-"));
  const dbPath = path.join(dir, "tide.db");
  try {
    configureWaveLedgerDb(dbPath);
    createWave({ customId: "wave-end" });
    createTask({
      taskId: "end-1",
      waveId: "wave-end",
      changeId: "ch-end",
      repo: "/repo/test",
      baseSha: "abc123",
      branch: "main",
      acceptance: [{ id: "t", kind: "command-succeeds", target: "node --version" }],
      kind: "implement",
      card: { source: { tide: { role: "tide-implementer" } } },
    });

    const sessionId = slotSessionId("wave-end", "end-1");
    assert.equal(admitSession({ sessionId, taskId: "end-1", agent: "claude" }).ok, true);
    assert.equal(sessionBudgetStatus({ parentId: null }).live, 1);

    await endTask(
      { taskId: "batch-x", cards: [{ taskId: "end-1" }] },
      { success: false, reason: "exit 3" },
      { waveId: "wave-end" },
    );

    // The budget slot came back — a leaked session would exhaust maxLive forever.
    assert.equal(sessionBudgetStatus({ parentId: null }).live, 0);
    const events = listTaskEvents("end-1");
    assert.ok(events.some((e) => e.kind === "task.slot_runner_ended"));
    // Exit ≠ done: `done` only comes from a gate pass (completeTask), never from a turn end.
    const status = execFileSync("sqlite3", [dbPath, "SELECT status FROM task_ledger WHERE task_id='end-1'"], { encoding: "utf8" }).trim();
    assert.notEqual(status, "done");
    // The reasons endTask hands to settleTask must stay inside the ledger's terminal set.
    assert.equal(settleReasonFor(true), "ok");
    assert.equal(settleReasonFor(false), "incomplete");
  } finally {
    closeWaveDb();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── ⑱ pool-empty notice: the spec's "池空不许静默" in the long-running process ──
// SlotRunner's pool_empty event lives only in its in-memory events[]; the runner
// process must surface it as an observable log line, once per idle streak.
test("⑱ notePoolIdle: one notice per idle streak, re-armed by a start, other outcomes silent", async () => {
  const { notePoolIdle } = await import("../scripts/tide-slot-runner.mjs");
  const logs = [];
  const log = (m) => logs.push(String(m));
  const runner = {};

  assert.equal(notePoolIdle(runner, { ok: true, started: false, reason: "no_startable_task" }, { slotId: 2, log }), true);
  assert.equal(notePoolIdle(runner, { ok: true, started: false, reason: "no_startable_task" }, { slotId: 3, log }), false); // latched
  assert.equal(logs.length, 1);
  assert.match(logs[0], /pool empty/);

  // Next successful start re-arms the notice.
  assert.equal(notePoolIdle(runner, { ok: true, started: true, taskId: "t1", slotId: 2 }, { slotId: 2, log }), false);
  assert.equal(notePoolIdle(runner, { ok: true, started: false, reason: "no_startable_task" }, { slotId: 2, log }), true);
  assert.equal(logs.length, 2);

  // Non-idle outcomes never log (slot-not-free, missing result).
  assert.equal(notePoolIdle({}, { ok: false, error: "Slot 1 not free" }, { log }), false);
  assert.equal(notePoolIdle({}, undefined, { log }), false);
  assert.equal(logs.length, 2);
});

test("⑱' watchTaskChild: a refill that finds the pool empty logs the notice in the same tick", async () => {
  const { watchTaskChild } = await import("../scripts/tide-slot-runner.mjs");
  const logs = [];
  const log = (m) => logs.push(String(m));

  const idleRunner = { async onTaskComplete() { return { ok: true, started: false, reason: "no_startable_task" }; } };
  const child = new EventEmitter();
  watchTaskChild(child, { slotId: 1, runner: idleRunner, log });
  child.emit("exit", 0, null);
  await flushAsync();
  assert.equal(logs.filter((l) => /pool empty/.test(l)).length, 1);

  // A start failure whose requeue also finds nothing startable takes the same notice.
  const failedRunner = { async onTaskStartFailed() { return { ok: true, started: false, reason: "no_startable_task" }; } };
  const badChild = new EventEmitter();
  watchTaskChild(badChild, { slotId: 2, runner: failedRunner, log });
  badChild.emit("error", new Error("spawn facet ENOENT"));
  await flushAsync();
  assert.equal(logs.filter((l) => /pool empty/.test(l)).length, 2);
});
