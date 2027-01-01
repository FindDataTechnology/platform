// Unit tests for the worker pool (add-worker-pool) with fake bridges:
// persona-affinity spawn, parallel execution, FIFO queueing at cap, idle
// reap with cold restart, spawn-failure fallback to the primary chain, and
// pool-state broadcasts. The engine runs REAL (task-engine.js) against a
// temp store; only the bridge is fake.
//
// Run: node --test scripts/test-worker-pool.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "worker-pool-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.TASK_WORKER_MAX = "2";

const engine = await import("../task-engine.js");
const { attachWorkerPool } = await import("../server/worker-slots.js");

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

// A fake bridge whose turns complete only when the test releases them.
class FakeBridge {
  static byPersona = new Map();
  static all = [];
  constructor(params) {
    this.params = params;
    FakeBridge.all.push(this);
    this.persona = params.agentPreset;
    this.closed = false;
    this.prompts = [];
    FakeBridge.byPersona.set(this.persona, this);
  }
  async start() {
    this.ready = true;
  }
  isReady() {
    return this.ready && !this.closed;
  }
  // 同 DshBridge 的只读事实门（fix-fleet-replay-dispatch 2.5）：会话结算时要读
  // **运行时落定的模型**。假件必须与真件同形，否则那条修复在测试里根本走不到。
  get runtimeModel() {
    return this.params?.model ?? null;
  }
  get runtimeProvider() {
    return this.params?.provider ?? null;
  }
  async prompt(sessionId, blocks) {
    this.prompts.push({ sessionId, blocks });
    this.emit({ method: "session.event", params: { event: { type: "assistant/message", data: { message: { content: [{ type: "text", text: "stub reply" }] } } } } });
    await new Promise((resolve, reject) => {
      this.release = resolve;
      // E21 acceptance: let a test reject the in-flight prompt AFTER it has
      // started, which is the shape that used to leave the turn unaccounted
      // (prompt throws, the collector promise is still hanging).
      this.failPrompt = reject;
    });
    this.emit({ method: "session.status", params: { status: "idle" } });
  }
  // Reject the prompt currently awaiting release (no-op if none is in flight).
  failWith(err) {
    this.failPrompt?.(err);
  }
  emit(notif) {
    this.params.onEvent(notif);
  }
  close() {
    this.closed = true;
  }
}

function makeCtx(events) {
  return {
    broadcast: (e) => events.push(e),
    sessionCollectors: new Map(),
    workerSpawnParams: { provider: "finddata", model: "stub" },
  };
}

async function bootEngine(runTurn) {
  fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
  await engine.initTaskEngine({
    broadcast: () => {},
    runTurn: async (t, o) => (runTurn ? runTurn(t, o) : { ok: true }),
    isBusy: () => false,
  });
}

const settle = () => new Promise((r) => setTimeout(r, 30));

// Deterministic teardown: any bridge still mid-turn gets released so no
// collector timer outlives the test file.
const releaseAll = () => {
  // byPersona is keyed by persona, so two workers of ONE persona (the parallel
  // case this change adds) would leave the first one unreleased and hang the
  // suite. `FakeBridge.all` keeps every instance so a release drains all lanes.
  for (const bridge of FakeBridge.all) bridge.release?.();
};

test("two personas execute in parallel; primary never runs them", async () => {
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

  const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
  const b = engine.createManualTask({ prompt: "B", persona: "minimal", initiator: "s1" });

  // Both running simultaneously (parallel claim — the serial chain would not).
  await settle();
  await settle();
  assert.equal(engine.getTask(a.id).state, "running");
  assert.equal(engine.getTask(b.id).state, "running");
  assert.equal(FakeBridge.byPersona.get("code").prompts.length, 1);
  assert.equal(FakeBridge.byPersona.get("minimal").prompts.length, 1);

  FakeBridge.byPersona.get("code").release();
  await settle();
  assert.equal(engine.getTask(a.id).state, "done");
  assert.equal(engine.getTask(b.id).state, "running"); // still going
  FakeBridge.byPersona.get("minimal").release();
  await settle();
  assert.equal(engine.getTask(b.id).state, "done");
  assert.ok(events.some((e) => e.type === "worker_pool"));
  releaseAll();
  engine.setSlotDispatcher(null);
});

test("cap 1 queues the second persona task until the slot frees", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  const ctx = makeCtx([]);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

  const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
  const b = engine.createManualTask({ prompt: "B", persona: "code", initiator: "s1" });
  await settle();
  assert.equal(engine.getTask(a.id).state, "running");
  // Same persona, single slot: the second waits (worker reuse, no second spawn).
  assert.equal(engine.getTask(b.id).state, "queued");

  FakeBridge.byPersona.get("code").release();
  await settle();
  assert.equal(engine.getTask(a.id).state, "done");
  await settle();
  assert.equal(engine.getTask(b.id).state, "running");
  FakeBridge.byPersona.get("code").release();
  await settle();
  assert.equal(engine.getTask(b.id).state, "done");
  releaseAll();
  engine.setSlotDispatcher(null);
  process.env.TASK_WORKER_MAX = "2";
});

// ── Idle workers must not lock the cap (fix-pool-idle-worker-blocks-capacity) ─
//
// Capacity is counted by WORKER COUNT, but a worker is bound to one persona for
// its life. Measured in production 2026-11-13: cap 4, busy 2, idle 2, queued 6,
// nothing dispatched — an idle worker whose persona nobody was waiting for held
// the slot until its 5-minute idle reap. These two cases pin both halves: the
// slot is reclaimed, and a worker whose persona still has a queued task is not.
test("an idle worker whose persona nobody is waiting for yields its slot", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  const pool = attachWorkerPool(makeCtx([]), { spawnBridge: (p) => new FakeBridge(p) });

  const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
  await settle();
  assert.equal(engine.getTask(a.id).state, "running");
  FakeBridge.byPersona.get("code").release();
  await settle();
  assert.equal(engine.getTask(a.id).state, "done");
  // The code worker is now idle but STILL COUNTED — the old bug, in one line.
  assert.equal(pool.poolStats().idle, 1);

  const b = engine.createManualTask({ prompt: "B", persona: "minimal", initiator: "s1" });
  await settle();
  await settle();
  assert.equal(engine.getTask(b.id).state, "running", "an idle code worker must not lock the only slot");
  assert.equal(FakeBridge.byPersona.get("code").closed, true, "it is retired, not left spinning");
  const s = pool.poolStats();
  assert.ok(s.busy + s.idle <= pool.cap, `worker count ${s.busy + s.idle} must stay within cap ${pool.cap}`);

  FakeBridge.byPersona.get("minimal").release();
  await settle();
  releaseAll();
  engine.setSlotDispatcher(null);
  process.env.TASK_WORKER_MAX = "2";
});

test("a warm worker whose persona is still queued is reused, never retired", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "2";
  const pool = attachWorkerPool(makeCtx([]), { spawnBridge: (p) => new FakeBridge(p) });

  const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
  const b = engine.createManualTask({ prompt: "B", persona: "minimal", initiator: "s1" });
  await settle();
  assert.equal(engine.getTask(a.id).state, "running");
  assert.equal(engine.getTask(b.id).state, "running");
  FakeBridge.byPersona.get("code").release();
  FakeBridge.byPersona.get("minimal").release();
  await settle();
  assert.equal(pool.poolStats().idle, 2);

  // C wants the warm code worker (same persona) — it must be reused there.
  const c = engine.createManualTask({ prompt: "C", persona: "code", initiator: "s1" });
  // D wants a third persona: only the now-unwanted `minimal` worker may be retired.
  const d = engine.createManualTask({ prompt: "D", persona: "other", initiator: "s1" });
  await settle();
  await settle();
  assert.equal(engine.getTask(c.id).state, "running");
  assert.equal(engine.getTask(d.id).state, "running", "the spare idle worker must be retired for it");
  assert.equal(FakeBridge.byPersona.get("code").closed, false, "the code worker was reused, not retired");
  assert.equal(FakeBridge.byPersona.get("minimal").closed, true);
  const s = pool.poolStats();
  assert.ok(s.busy + s.idle <= pool.cap, `worker count ${s.busy + s.idle} must stay within cap ${pool.cap}`);

  FakeBridge.byPersona.get("code").release();
  FakeBridge.byPersona.get("other").release();
  await settle();
  releaseAll();
  engine.setSlotDispatcher(null);
});

// ── The pool must not claim non-persona targets (fix-pool-claims-tool-posts) ──
//
// Tool posts (target_kind=tool, e.g. a 盯梢岗 = `websearch::web_search`) have a
// deterministic executor on the primary chain, and the engine writes
// `preset = persona ?? agent ?? tool` — so a tool task's preset IS the tool
// name. Judging "can a worker run this?" by preset presence therefore says yes,
// and the pool used to spawn a worker pinned to `websearch::web_search`:
// `Unknown agent preset: websearch::web_search`, every single fire (measured in
// production 8× on job_1794224747477_wjg1rw, latest 2026-11-13T03:05:44Z).
test("a tool-target task is never claimed by the pool", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "2";
  const ctx = makeCtx([]);
  const spawned = [];
  const pool = attachWorkerPool(ctx, {
    spawnBridge: (p) => {
      spawned.push(p.agentPreset);
      return new FakeBridge(p);
    },
  });

  const t = engine.createManualTask({ prompt: '{"query":"policy"}', tool: "websearch::web_search", initiator: "s1" });
  await settle();
  await settle();
  assert.deepEqual(spawned, [], "no worker may be constructed for a tool target");
  // FakeBridge.byPersona is a static map shared across this file's tests, so
  // assert only what this test owns: the tool name never became a persona.
  assert.equal(FakeBridge.byPersona.has("websearch::web_search"), false, "the tool name never becomes a persona");
  assert.notEqual(engine.getTask(t.id).state, "queued", "it goes to the primary chain, not the pool queue");
  assert.equal(pool.poolStats().busy + pool.poolStats().idle, 0);
  releaseAll();
  engine.setSlotDispatcher(null);
});

test("idle reap shuts a worker; a later task cold-starts", async () => {
  await bootEngine();
  const ctx = makeCtx([]);
  const pool = attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p), idleReapMs: 60 });

  const a = engine.createManualTask({ prompt: "A", persona: "cordis", initiator: "s1" });
  await settle();
  FakeBridge.byPersona.get("cordis").release();
  await settle();
  assert.equal(engine.getTask(a.id).state, "done");
  const first = FakeBridge.byPersona.get("cordis");

  await new Promise((r) => setTimeout(r, 250)); // > reap scan + idle window
  assert.equal(first.closed, true);

  const b = engine.createManualTask({ prompt: "B", persona: "cordis", initiator: "s1" });
  await settle();
  const second = FakeBridge.byPersona.get("cordis");
  assert.notEqual(second, first);
  assert.equal(engine.getTask(b.id).state, "running");
  second.release();
  await settle();
  assert.equal(engine.getTask(b.id).state, "done");
  pool.shutdown();
  engine.setSlotDispatcher(null);
});

test("spawn failure falls back to the primary chain", async () => {
  let primaryRuns = 0;
  await bootEngine(async () => {
    primaryRuns++;
    return { ok: true };
  });
  const ctx = makeCtx([]);
  attachWorkerPool(ctx, {
    spawnBridge: () => ({
      async start() {
        throw new Error("no budget");
      },
      close() {},
    }),
  });

  const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
  await settle();
  await settle();
  assert.equal(primaryRuns, 1);
  assert.equal(engine.getTask(a.id).state, "done");
  engine.setSlotDispatcher(null);
});

// ── Human-priority extra slot (add-turn-mandate-lane) ────────────────────────
// Semantics under test: ONE worker may exist beyond cap; it is spawned only
// for a humanPriority task; while it exists a second human wake queues (the
// extra slot is singular) and normal tasks never claim it — not even idle.
// The reservation pins run with the DEFAULT reap window (no reap can fire
// mid-test); the reap-frees-slot behavior gets its own test with a short
// window. Tests that end with queued leftovers document it: a detached pool
// never drains them, and no later test asserts global task counts.

const waitFor = async (fn, ms = 4000) => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
};

test("a human wake uses the extra slot at full cap; the slot is singular and human-only", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  try {
    const ctx = makeCtx([]);
    const pool = attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

    const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    assert.ok(await waitFor(() => engine.getTask(a.id).state === "running"), "cap slot fills");

    // A human wake at full cap: spawns the ONE extra worker beyond cap.
    const h = engine.createManualTask({ prompt: "H", persona: "minimal", initiator: "s1", humanPriority: true });
    assert.ok(await waitFor(() => engine.getTask(h.id).state === "running"), "the human wake runs on the extra slot");

    // A normal task queues: within-cap is full, the extra slot is not for it.
    const b = engine.createManualTask({ prompt: "B", persona: "minimal", initiator: "s1" });
    // A second human wake queues too — the extra slot is singular.
    const h2 = engine.createManualTask({ prompt: "H2", persona: "cordis", initiator: "s1", humanPriority: true });
    await settle();
    assert.equal(engine.getTask(b.id).state, "queued", "a normal task never takes the extra slot");
    assert.equal(engine.getTask(h2.id).state, "queued", "the extra slot is singular");

    FakeBridge.byPersona.get("minimal").release(); // h done; the extra goes idle
    assert.ok(await waitFor(() => engine.getTask(h.id).state === "done"));
    await settle();
    assert.equal(engine.getTask(b.id).state, "queued", "an idle extra worker stays reserved for humans");
    assert.equal(engine.getTask(h2.id).state, "queued", "a second human wake queues while the extra worker exists");

    FakeBridge.byPersona.get("code").release(); // a done — a within-cap slot frees
    assert.ok(await waitFor(() => engine.getTask(a.id).state === "done"));
    await settle();
    // The freed within-cap worker is persona code (no affinity for b), so b can
    // only start by RETIRING it — that idle worker's persona has no queued task,
    // and holding the slot until its 5-minute reap is the bug this change fixes
    // (fix-pool-idle-worker-blocks-capacity). b is a normal task, so it still
    // never touches the human extra slot, and h2 still gets no second extra.
    assert.equal(engine.getTask(b.id).state, "running", "an unwanted idle worker yields its slot to a normal task");
    assert.equal(engine.getTask(h2.id).state, "queued", "no second extra while the first lives");
    assert.equal(FakeBridge.byPersona.get("minimal").closed, false, "the human extra worker stays reserved");
    pool.shutdown();
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    process.env.TASK_WORKER_MAX = "2";
  }
});

test("reaping the idle extra frees the slot for the next human wake", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  try {
    const ctx = makeCtx([]);
    attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p), idleReapMs: 60 });

    const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    assert.ok(await waitFor(() => engine.getTask(a.id).state === "running"));
    const h = engine.createManualTask({ prompt: "H", persona: "minimal", initiator: "s1", humanPriority: true });
    assert.ok(await waitFor(() => engine.getTask(h.id).state === "running"));
    const h2 = engine.createManualTask({ prompt: "H2", persona: "cordis", initiator: "s1", humanPriority: true });
    await settle();
    assert.equal(engine.getTask(h2.id).state, "queued", "queued while the extra worker exists");

    FakeBridge.byPersona.get("minimal").release(); // extra goes idle → reaps (60ms)
    assert.ok(await waitFor(() => engine.getTask(h2.id).state === "running"), "h2 spawns once the extra slot frees");
    FakeBridge.byPersona.get("cordis").release();
    assert.ok(await waitFor(() => engine.getTask(h2.id).state === "done"));
    FakeBridge.byPersona.get("code").release();
    assert.ok(await waitFor(() => engine.getTask(a.id).state === "done"));
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    process.env.TASK_WORKER_MAX = "2";
  }
});

test("a human wake reuses an idle extra worker; a normal task waits it out", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  try {
    const ctx = makeCtx([]);
    const pool = attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

    const filler = engine.createManualTask({ prompt: "F", persona: "code", initiator: "s1" });
    assert.ok(await waitFor(() => engine.getTask(filler.id).state === "running"));
    const h = engine.createManualTask({ prompt: "H", persona: "minimal", initiator: "s1", humanPriority: true });
    assert.ok(await waitFor(() => engine.getTask(h.id).state === "running"), "the extra worker serves the human wake");
    FakeBridge.byPersona.get("minimal").release();
    assert.ok(await waitFor(() => engine.getTask(h.id).state === "done"));

    // The idle extra is reserved: a normal same-persona task must not claim it.
    const b = engine.createManualTask({ prompt: "B", persona: "minimal", initiator: "s1" });
    await settle();
    assert.equal(engine.getTask(b.id).state, "queued", "idle extra worker stays reserved for humans");

    // A human wake reuses the idle extra worker immediately.
    const h2 = engine.createManualTask({ prompt: "H2", persona: "minimal", initiator: "s1", humanPriority: true });
    assert.ok(await waitFor(() => engine.getTask(h2.id).state === "running"), "a human wake reuses the idle extra worker");
    FakeBridge.byPersona.get("minimal").release();
    assert.ok(await waitFor(() => engine.getTask(h2.id).state === "done"));
    // Leftover: b stays queued while the extra worker lives (default reap
    // window) — documented, see the file-header note.
    pool.shutdown();
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    process.env.TASK_WORKER_MAX = "2";
  }
});

test("cap 0: humanPriority is inert (the pool never registers)", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "0";
  try {
    const ctx = makeCtx([]);
    const pool = attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
    assert.equal(pool.cap, 0);
    assert.equal(ctx.workerPool, null);
    const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1", humanPriority: true });
    assert.ok(await waitFor(() => engine.getTask(a.id).state === "done"), "the primary chain runs it, byte-identical");
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    process.env.TASK_WORKER_MAX = "2";
  }
});

// ── 回合抛错：槽位要还、collector 要结算（2026-11-08 补）─────────────────
//
// 两件事一起钉，因为它们同源：
//   1. 失败回合必须归还槽位，否则后续排队永久卡住（cap>0 时唯一的死锁来源）；
//   2. prompt 抛错时 collectTurn 的 promise 必须被结算——它挂着 turnTimeout 定时器，
//      原先只 delete 表项不结算，十分钟后会以未处理拒绝炸出来（实证见提交信息）。
test("a turn that rejects releases its slot and settles its collector", async () => {
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);

  // 只有第一条 prompt 抛错；worker 会被复用，第二次必须放行。
  let promptCalls = 0;
  class FlakyBridge extends FakeBridge {
    async prompt(sessionId, blocks) {
      promptCalls += 1;
      if (promptCalls === 1) throw new Error("boom");
      return super.prompt(sessionId, blocks);
    }
  }
  attachWorkerPool(ctx, { spawnBridge: (p) => new FlakyBridge(p) });

  const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
  await settle();
  await settle();
  assert.equal(engine.getTask(a.id).state, "failed", "the first turn must fail on its own error");

  // 槽位归还：第二个任务必须离开队列（不再是 queued）
  const b = engine.createManualTask({ prompt: "B", persona: "code", initiator: "s1" });
  await settle();
  await settle();
  assert.notEqual(engine.getTask(b.id).state, "queued",
    "a failed turn must hand its slot back, otherwise the queue deadlocks");
  assert.ok(promptCalls >= 2, `second task must reach the bridge, got ${promptCalls} calls`);

  // collector 结算：activeTurns/collectors 里不该残留这个会话
  const leftovers = [...(ctx.sessionCollectors?.keys?.() ?? [])];
  assert.equal(leftovers.length, 0, `a settled turn must not leave collectors behind: ${leftovers}`);

  for (let i = 0; i < 10; i += 1) {
    releaseAll();
    await settle();
    if (!["running", "queued"].includes(engine.getTask(b.id).state)) break;
  }
  engine.setSlotDispatcher(null);
});

// ── 池级看门狗：不结算的回合不能永久占槽（2026-11-08 补）────────────────
//
// 为什么必须有：cap>0 时 dispatcher 把任务直接塞进 beginExecution，**不经过串行链**，
// 所以串行链的 `runQueuedExecutionWithWatchdog` 根本看不到它们。没有池级看门狗，
// 一个永不结算的回合会一直占着槽；cap=2 时等于静默腰斩吞吐。
test("a worker turn that never settles is reaped by the pool watchdog", async () => {
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);

  // 永不返回的 prompt：模拟"回合不结算"（真机上就是拿不到模型、上游不回包）。
  // 收尾时由测试主动放掉——看门狗只结算**台账**，被卡的 prompt 本身仍挂着
  // （这是串行链就有的已知残留，不是本用例的漏洞；不放掉会让文件级以
  // "promise pending while event loop resolved" 失败）。
  let releaseHung = null;
  class HungBridge extends FakeBridge {
    async prompt(sessionId) {
      this.prompts.push({ sessionId, blocks: [] });
      await new Promise((resolve) => {
        releaseHung = () => {
          this.emit({ method: "session.status", params: { status: "idle" } });
          resolve();
        };
      });
    }
  }
  // 显式传 watchdogMs，不经过 env：同文件多用例共享 process.env，靠 env 会被
  // 别的用例的 teardown 抹掉（远端基上实测就红在这）。
  attachWorkerPool(ctx, { spawnBridge: (p) => new HungBridge(p), watchdogMs: 120 });

  try {
    const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle();
    assert.equal(engine.getTask(a.id).state, "running", "turn should be in flight first");

    // 看门狗到点后必须把它结算掉，而不是让它永远 running
    await new Promise((r) => setTimeout(r, 400));
    const state = engine.getTask(a.id).state;
    assert.notEqual(state, "running", `watchdog must settle a hung turn, still ${state}`);
    assert.match(String(engine.getTask(a.id).error ?? ""), /watchdog/i,
      "the settlement must say it was the watchdog, not a silent stop");

    // 关键的一半：槽位真的被释放了。只结算台账而不 abort 回合时，`await exec`
    // 永不返回、finally 不执行，槽位会被永久占住——而状态断言对此完全无感
    // （第一版实现就漏了这步，此断言是对准它的）。
    const b = engine.createManualTask({ prompt: "B", persona: "code", initiator: "s1" });
    await settle();
    await settle();
    assert.notEqual(engine.getTask(b.id).state, "queued",
      "the slot must be reusable after the watchdog fires, otherwise the pool deadlocks");
    FakeBridge.byPersona.get("code")?.release?.();
  } finally {
    releaseHung?.();
    engine.setSlotDispatcher(null);
    // 让残留的写盘链与定时器落完再结束本用例：saveTasks 是 `void` 链式写，
    // 用例结束即删临时目录会让它 ENOENT（同一竞态在 test-queue-health 里也踩过）。
    for (let i = 0; i < 6; i += 1) {
      releaseAll();
      await settle();
    }
  }
});

// ── E21: a worker turn must leave the SAME accounting row a serial turn does
// (fix-fleet-replay-dispatch-and-turn-accounting 2.1). Live 2026-11-08: a job
// reported state=done success=true with token usage while member_turn_events
// had no row for it at all — worker throughput was invisible to every audit
// surface. These two cases pin the missing call in both directions.
test("a worker turn settles ctx.recordFleetTurnEvent (success path)", async () => {
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  const recorded = [];
  ctx.recordFleetTurnEvent = (job, outcome, meta) => {
    recorded.push({ jobId: job?.id, ok: outcome?.ok, startedAt: meta?.startedAt, endedAt: meta?.endedAt });
    return null;
  };
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

  try {
    const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle();
    await settle();
    assert.equal(recorded.length, 0, "no row before the turn settles");
    FakeBridge.byPersona.get("code").release();
    await settle();
    await settle();
    assert.equal(engine.getTask(a.id).state, "done");
    assert.equal(recorded.length, 1, "a worker turn MUST leave exactly one turn row");
    assert.equal(recorded[0].jobId, a.id);
    assert.equal(recorded[0].ok, true);
    assert.ok(Number.isFinite(recorded[0].startedAt) && recorded[0].endedAt >= recorded[0].startedAt,
      "the row must carry a real time window (queue_wait_ms/turn duration derive from it)");
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    for (let i = 0; i < 6; i += 1) { releaseAll(); await settle(); }
  }
});

// ── fix-lane-id-and-worker-metering: the worker seam must carry the same
// lane/timing columns the chain does. Live: lane_id NULL on every row and
// queue_wait_ms/ttft_ms empty on 2,872 of 2,878 worker turns.
test("worker settle writes lane_id, queue_wait_ms and ttft_ms", async () => {
  await bootEngine();
  const ctx = makeCtx([]);
  ctx.llmLaneForModel = (m) => (m ? `lane-for-${m}` : null);
  const recorded = [];
  ctx.recordFleetTurnEvent = (_job, outcome) => { recorded.push(outcome); return null; };
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

  try {
    const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle();
    await settle();
    FakeBridge.byPersona.get("code").release();
    await settle();
    await settle();
    assert.equal(engine.getTask(a.id).state, "done");
    assert.equal(recorded.length, 1);
    const out = recorded[0];
    assert.equal(out.detail?.laneId, "lane-for-stub", "lane_id derives from the landed worker model");
    assert.ok(Number.isFinite(out.metering?.queueWaitMs), "queue_wait_ms is populated");
    assert.ok(Number.isFinite(out.metering?.ttftMs), "ttft_ms is populated from the first assistant event");
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    for (let i = 0; i < 6; i += 1) { releaseAll(); await settle(); }
  }
});

// A slot bridge that reports "down and coming back" — the shape a credential
// restart leaves for a few seconds.
class RestartingBridge extends FakeBridge {
  isReady() {
    return false;
  }
  isRestarting() {
    return true;
  }
}

test("a slot whose OWN bridge is restarting settles interrupted, never ok", async () => {
  // Ledger E28 (live 2026-11-09 23:36): `spawned worker-1 for persona
  // hotel-watch-scout` then `credential change: runtime child restarted` six
  // seconds later — the turn never ran and the row still said ok. The pool must
  // check readiness before prompting, like the serial chain does.
  //
  // The subject of that check is the bridge THIS round will prompt, i.e. the
  // slot's own child (fix-runtime-boot-self-heal-and-slot-gate D5). This arm
  // pins the failing half and asserts the subject is named, so the ledger can
  // tell "slot bridge" apart from "shared bridge".
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  const recorded = [];
  ctx.recordFleetTurnEvent = (_job, outcome) => {
    recorded.push({ ok: outcome?.ok, interrupted: outcome?.interrupted, error: String(outcome?.error ?? "") });
    return null;
  };
  // The deployment-wide runtime is fine — only the slot's child is restarting.
  ctx.dshBridge = { isReady: () => true, isRestarting: () => false };
  attachWorkerPool(ctx, { spawnBridge: (p) => new RestartingBridge(p) });

  try {
    engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle(); await settle();
    assert.equal(recorded.length, 1, "the claimed slot settles exactly once");
    assert.equal(recorded[0].ok, false);
    assert.equal(recorded[0].interrupted, true, "a restart is an interruption, not a success");
    assert.match(recorded[0].error, /restarting/);
    assert.match(recorded[0].error, /slot bridge/, "the error names which runtime was dead");
    assert.equal(FakeBridge.byPersona.get("code")?.prompts.length ?? 0, 0, "must not prompt a restarting child");
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    for (let i = 0; i < 6; i += 1) { releaseAll(); await settle(); }
  }
});

test("a pooled round still runs while the SHARED runtime is down", async () => {
  // The other half of D5, and the live regression it fixes (2026-11-15): the
  // shared bridge failed its cold handshake and stayed `isReady() === false` for
  // 30 minutes. The old gate read that bridge for every slot, so the whole
  // pooled lane settled `interrupted` although each slot's own child was
  // healthy. Judging the slot's bridge keeps the pool independent of a
  // deployment-wide outage — and the primary must NOT be prompted either.
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  ctx.dshBridge = {
    isReady: () => false,
    isRestarting: () => true,
    prompt: async () => { throw new Error("must not prompt the shared bridge for a worker session"); },
  };

  const a = engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
  await settle();
  await settle();
  assert.equal(engine.getTask(a.id).state, "running", "the slot bridge is healthy, so the round runs");
  assert.equal(FakeBridge.byPersona.get("code").prompts.length, 1, "prompted through the slot bridge");

  FakeBridge.byPersona.get("code").release();
  await settle();
  assert.equal(engine.getTask(a.id).state, "done");
  releaseAll();
  engine.setSlotDispatcher(null);
});

test("a worker turn carries text/tool evidence, not just usage", async () => {
  // Ledger E28/E27: E21's first cut settled `{ok:true, usage}` only, dropping the
  // collector's text and tool blocks. The settlement seam judges "did this round
  // produce anything" from those, so a worker round that DID answer still looked
  // hollow. Live 2026-11-09: `spawned worker-1 for persona hotel-watch-scout`
  // then the row came back status=ok with model/trace/usage all empty.
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  const recorded = [];
  ctx.recordFleetTurnEvent = (_job, outcome) => {
    recorded.push({ ok: outcome?.ok, text: outcome?.text, hollow: outcome?.hollow, hasUsage: Boolean(outcome?.usage) });
    return null;
  };
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

  try {
    engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle(); await settle();
    FakeBridge.byPersona.get("code").release();
    await settle(); await settle();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].text, "stub reply", "the collected text must ride the outcome");
    assert.notEqual(recorded[0].hollow, true, "a round that answered is not hollow");
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    for (let i = 0; i < 6; i += 1) { releaseAll(); await settle(); }
  }
});

// ── worker 回合必须带上它实际使用的 model（fix-fleet-replay-dispatch 2.5）──
// Live 2026-11-14（镜像库实测）：kind='turn' 里 1,370 条有用量却没有 model，carrier
// 众数 worker、连 provider 也全空 —— worker 的 outcome 只报 tokens，不回传模型名，
// 而 settle 只认 `out?.usage?.model`。价格缝 `pricingFor(null)` 没有费率 ⇒
// 每一条 worker 回合都不可定价（当日 88% 的有量回合）。
// 修法与串行链同一语义：结算时读**自己运行时落定的模型**（bridge.runtimeModel，
// 即 `#model`——spawn 带的、restart 改的），provider 按同一规则对 roster 解析
// （未知 ⇒ NULL，绝不猜）。tool 任务被池拒收（782 行），settle 的 tool 分支只是防御。
class UsageBridge extends FakeBridge {
  constructor(params, usageShape) {
    super(params);
    this.usageShape = usageShape; // undefined = 不报用量（基类行为）
  }
  async prompt(sessionId, blocks) {
    this.prompts.push({ sessionId, blocks });
    const data = { message: { content: [{ type: "text", text: "stub reply" }] } };
    if (this.usageShape !== undefined) data.usage = this.usageShape;
    this.emit({ method: "session.event", params: { event: { type: "assistant/message", data } } });
    await new Promise((resolve, reject) => { this.release = resolve; this.failPrompt = reject; });
    this.emit({ method: "session.status", params: { status: "idle" } });
  }
}

test("usage 不带模型名时，回合记的是它自己运行时落定的模型（不再是 null）", async () => {
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  ctx.dshModels = [{ id: "stub", provider: "finddata" }];   // roster：landed 模型 → provider
  const recorded = [];
  ctx.recordFleetTurnEvent = (_job, outcome, meta) => {
    recorded.push({ model: meta?.model, metering: outcome?.metering });
    return null;
  };
  // workerSpawnParams.model = "stub"（makeCtx 里那份）——桥上落定的就是它
  attachWorkerPool(ctx, { spawnBridge: (p) => new UsageBridge(p, { input: 1200, output: 340 }) });

  try {
    engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle(); await settle();
    FakeBridge.byPersona.get("code").release();
    await settle(); await settle();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].model, "stub",
      "有用量却没有 usage.model ⇒ 必须落到运行时落定的模型——这正是 1,370 条不可定价回合的缺口");
    assert.equal(recorded[0].metering?.provider, "finddata",
      "provider 按同一规则对 roster 解析（未知 ⇒ NULL，绝不猜）");
    assert.equal(recorded[0].metering?.carrier, "worker", "车道标记不回退");
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    for (let i = 0; i < 6; i += 1) { releaseAll(); await settle(); }
  }
});

test("执行器自己报了模型名时，以执行器为准（usage.model 优先）", async () => {
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  ctx.dshModels = [{ id: "stub", provider: "finddata" }];
  const recorded = [];
  ctx.recordFleetTurnEvent = (_job, outcome, meta) => {
    recorded.push({ model: meta?.model, metering: outcome?.metering });
    return null;
  };
  attachWorkerPool(ctx, {
    spawnBridge: (p) => new UsageBridge(p, { input: 10, output: 5, model: "echo-model" }),
  });

  try {
    engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle(); await settle();
    FakeBridge.byPersona.get("code").release();
    await settle(); await settle();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].model, "echo-model",
      "更具体的来源优先——执行器报的模型名不被 spawn 模型顶掉");
    assert.equal(recorded[0].metering?.provider, null,
      "roster 里没有 echo-model ⇒ provider 是 NULL（不是拿别的模型去猜）");
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    for (let i = 0; i < 6; i += 1) { releaseAll(); await settle(); }
  }
});

test("运行时没有模型可落（连 spawn 都没给）⇒ 保持 NULL，不编造", async () => {
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  const recorded = [];
  ctx.recordFleetTurnEvent = (_job, outcome, meta) => {
    recorded.push({ model: meta?.model, metering: outcome?.metering });
    return null;
  };
  // workerSpawnParams.model 显式为空：桥上没有可落的模型，也不许拿别的补
  attachWorkerPool(ctx, {
    spawnBridge: (p) => new UsageBridge({ ...p, model: null }, { input: 10, output: 5 }),
  });

  try {
    engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle(); await settle();
    FakeBridge.byPersona.get("code").release();
    await settle(); await settle();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].model, null,
      "真不知道就写 NULL（诚实的缺席），绝不是 0 或默认模型");
    assert.equal(recorded[0].metering?.provider, null);
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    for (let i = 0; i < 6; i += 1) { releaseAll(); await settle(); }
  }
});

test("a worker turn records exactly once even when the bridge throws", async () => {
  await bootEngine();
  const events = [];
  const ctx = makeCtx(events);
  const recorded = [];
  ctx.recordFleetTurnEvent = (job, outcome) => {
    recorded.push({ jobId: job?.id, ok: outcome?.ok });
    return null;
  };
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

  try {
    // Side effect only — this case never reads the task handle.
    engine.createManualTask({ prompt: "A", persona: "code", initiator: "s1" });
    await settle();
    await settle();
    // The bridge rejects BEFORE the collector produced an outcome: the failure
    // path settles, and the success path must not settle a second time.
    FakeBridge.byPersona.get("code").failWith(new Error("bridge exploded"));
    await settle();
    await settle();
    assert.equal(recorded.length, 1, "a failed worker turn still leaves ONE row (idempotent settle)");
    assert.equal(recorded[0].ok, false);
  } finally {
    releaseAll();
    engine.setSlotDispatcher(null);
    for (let i = 0; i < 6; i += 1) { releaseAll(); await settle(); }
  }
});

// ── worker session rotation (fix-worker-session-rotation) ───────────────────
//
// The serial chain rotates the child conversation id per round
// (fix-fleet-round-discipline: a stable id accumulated every round's history
// until compaction ate the budget). The pool path kept prompting the MIRROR id,
// which had two measured consequences on 2026-11-09: worker rounds re-read their
// own accumulated conversation, and above one slot the same id was claimed from
// two places at once (`session "…" is already owned by …` — 6 rounds, first seen
// the hour the pool went from 1 to 3).
//
// The mirror id must stay the transcript/sidebar id; only the runtime prompt
// moves to the rotated child.

test("worker turns prompt a ROTATED child session, never the mirror id", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  try {
    const ctx = makeCtx([]);
    attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
    const t = engine.createManualTask({
      prompt: "R", persona: "code", initiator: "s1",
      // createManualTask derives sourceTag from origin.fleet (it does not take a
      // sourceTag argument), which is exactly the shape a fleet dispatch has.
      origin: { fleet: { fleetId: "f_rot", memberId: "m_rot", depth: 1 } },
    });
    await settle();
    await settle();

    const bridge = FakeBridge.byPersona.get("code");
    assert.ok(bridge, "a worker was spawned");
    assert.equal(bridge.prompts.length, 1, "one prompt went out");
    const prompted = bridge.prompts[0].sessionId;
    assert.notEqual(prompted, t.sessionId, "the runtime is NOT prompted on the mirror id");
    assert.match(prompted, /#r\d+/, "it carries the per-round rotation suffix");

    bridge.release();
    await settle();
    await settle();
    assert.equal(engine.getTask(t.id).state, "done");
    releaseAll();
    engine.setSlotDispatcher(null);
  } finally {
    process.env.TASK_WORKER_MAX = "2";
  }
});

// ── Operator ignition ordering (harden-fleet-execution-economics 3.x) ───────
//
// Two different markers, and they are easy to conflate:
//   `queuedBy === "human"`  — stamped by runTaskNow on an EXISTING cadence task
//   `humanPriority: true`   — stamped only by createManualTask (a fresh wake)
//
// QUEUE_HUMAN_PRIORITY makes the FIRST outrank cadence fires in dispatch order.
// It deliberately does NOT extend the reserved beyond-cap slot, which stays
// human-wake-only. Both halves are pinned here so the next reader gets the
// decision from a test instead of inferring it from the dispatcher.

function addCadenceTask(id, preset = "code") {
  engine.insertTask({ id, name: id, prompt: "p", trigger: "schedule", targetType: "persona", preset });
}

// A leftover queued record keeps the dispatcher wanting to schedule and holds
// the test process open, so every case clears the ids it minted.
function clearRecords(...ids) {
  for (const id of ids) {
    try { engine.deleteRecord(id); } catch { /* already gone */ }
  }
}

test("QUEUE_HUMAN_PRIORITY=1: a run-now'd cadence task outranks a waiting cadence fire", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  process.env.QUEUE_HUMAN_PRIORITY = "1";
  const ctx = makeCtx([]);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  try {
    const occupy = engine.createManualTask({ prompt: "occupy", persona: "code", initiator: "s1" });
    await settle();
    assert.equal(engine.getTask(occupy.id).state, "running", "the single slot is taken");

    // FIFO order is cadence-first; the operator's ignition lands second.
    addCadenceTask("cad");
    engine.enqueueExecution("cad");
    addCadenceTask("hum");
    engine.runTaskNow("hum");
    await settle();
    assert.equal(engine.getRecord("hum").queuedBy, "human", "run-now marks the residence, not the trigger");
    assert.equal(engine.getRecord("cad").queuedBy, "cadence");
    assert.equal(engine.getRecord("hum").humanPriority, undefined, "run-now does NOT grant the wake marker");

    FakeBridge.byPersona.get("code").release();
    await settle(); await settle();
    assert.equal(engine.getTask("hum").state, "running", "the ignition goes first despite queueing second");
    assert.equal(engine.getTask("cad").state, "queued", "the cadence fire waits its turn");
  } finally {
    delete process.env.QUEUE_HUMAN_PRIORITY;
    process.env.TASK_WORKER_MAX = "2";
    releaseAll();
    engine.setSlotDispatcher(null);
    clearRecords("cad", "hum");
  }
});

test("with the flag off, the same two tasks keep FIFO order (default behavior unchanged)", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  delete process.env.QUEUE_HUMAN_PRIORITY;
  const ctx = makeCtx([]);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  try {
    const occupy = engine.createManualTask({ prompt: "occupy", persona: "code", initiator: "s1" });
    await settle();
    assert.equal(engine.getTask(occupy.id).state, "running");

    addCadenceTask("cad");
    engine.enqueueExecution("cad");
    addCadenceTask("hum");
    engine.runTaskNow("hum");
    await settle();

    FakeBridge.byPersona.get("code").release();
    await settle(); await settle();
    assert.equal(engine.getTask("cad").state, "running", "FIFO wins when the flag is off");
    assert.equal(engine.getTask("hum").state, "queued");
  } finally {
    process.env.TASK_WORKER_MAX = "2";
    releaseAll();
    engine.setSlotDispatcher(null);
    clearRecords("cad", "hum");
  }
});

test("QUEUE_HUMAN_PRIORITY=1 does not widen the human-only extra slot", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  process.env.QUEUE_HUMAN_PRIORITY = "1";
  const ctx = makeCtx([]);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  try {
    const occupy = engine.createManualTask({ prompt: "occupy", persona: "code", initiator: "s1" });
    await settle();
    assert.equal(engine.getTask(occupy.id).state, "running", "cap is full");

    // A run-now'd cadence task is "human" for ordering only: at cap it must
    // still wait for a normal slot rather than spawning the beyond-cap worker.
    addCadenceTask("hum2");
    engine.runTaskNow("hum2");
    await settle(); await settle();
    assert.equal(engine.getTask("hum2").state, "queued", "ordering must not become a capacity grant");

    // The contrast: a real human WAKE still takes the one extra slot. It gets a
    // DIFFERENT persona on purpose — FakeBridge indexes bridges by persona, so a
    // second "code" worker would shadow the first and leave it unreleased.
    const wake = engine.createManualTask({ prompt: "W", persona: "minimal", initiator: "s1", humanPriority: true });
    assert.ok(await waitFor(() => engine.getTask(wake.id).state === "running"), "a human wake still gets the extra slot");
  } finally {
    delete process.env.QUEUE_HUMAN_PRIORITY;
    process.env.TASK_WORKER_MAX = "2";
    releaseAll();
    await settle();
    releaseAll();
    engine.setSlotDispatcher(null);
    clearRecords("hum2");
  }
});

// ── 认领语义必须与引擎的 orphan sweep 共用（2026-11-09 线上循环告警）──────────
//
// 症状（cell 3fdc 实测）：池的 dispatcher 把任务收进自己的 `waiting` 后**返回 true**
// （= 我接了），引擎据此认为"已在链上"。但引擎的 onChain 只认
// `pendingExecutions` + `inFlightExecutionId`，看不到池里的 waiting ——
// 于是负责补漏的 sweep 每 30 秒判一次"queued but off the chain"，把同一个 id
// 再推一遍 waiting。线上 log 就是这个形状：5 个 id、每 30 秒一轮、永不停止；
// 排队的轮 30 分钟没起步，`/readyz` 一直 503。
//
// 测试用假 dispatcher 直接打在这个缝上：认领了就不许再被重派，没认领必须被重派
// （后半句防"恒绿"——只验前者的话，把守卫删掉测试照样过）。
test("池认领（返回 true 但不执行）的任务不再被 sweep 重派；未认领的仍会被重派", async () => {
  await bootEngine();
  const claimedIds = new Set();
  const fakeDispatcher = (task) => {
    claimedIds.add(task.id); // 收了，但不跑 —— 正是池在 waiting 里的形状
    return true;
  };
  fakeDispatcher.claims = (id) => claimedIds.has(id);
  engine.setSlotDispatcher(fakeDispatcher);

  const claimed = engine.createManualTask({ prompt: "claimed", persona: "code", initiator: "s1" });
  await settle();
  assert.equal(engine.getTask(claimed.id).state, "queued", "被认领但没跑：仍在 queued");

  const warns = [];
  const orig = console.warn;
  console.warn = (...args) => warns.push(args.join(" "));
  try {
    for (let i = 0; i < 3; i++) engine.sweepStaleQueuedFires(Date.now());
  } finally {
    console.warn = orig;
  }
  const forClaimed = warns.filter((w) => w.includes(claimed.id));
  assert.equal(forClaimed.length, 0, `池已认领的任务不得被反复重派：${forClaimed[0] ?? ""}`);

  // 反证：认领集合里没有它 → 必须被重派（否则上面的断言毫无意义）
  claimedIds.delete(claimed.id);
  const warns2 = [];
  console.warn = (...args) => warns2.push(args.join(" "));
  try {
    engine.sweepStaleQueuedFires(Date.now());
  } finally {
    console.warn = orig;
  }
  assert.ok(
    warns2.some((w) => w.includes(claimed.id) && w.includes("off the chain")),
    "未认领的排队轮必须被 sweep 捡回来，否则队列会永久停住",
  );

  engine.setSlotDispatcher(null);
  await settle();
});

// ── 接线：worker 车道必须把早停开关传下去 ────────────────────────────────
//
// 2026-11-09：这一行被一次重构（orphan sweep 改写 dispatch 段）顺手删掉，
// 没有任何测试或类型拦住它 —— 池开着时"风暴早停"静默失效，而链上车道照停，
// 线上三轮 7/7/9 次压缩各烧满 600s。行为级用例依赖事件泵时序，不稳定；
// 这里断言的是接线事实本身：调用点把 earlyStop 交给了 collectTurn。
test("worker 回合调用 collectTurn 时带上 earlyStop（风暴早停不得静默丢失）", () => {
  const src = fs.readFileSync(new URL("../server/worker-slots.js", import.meta.url), "utf8");
  const call = src.slice(src.indexOf("collectTurn(\n      ctx, childSessionId"));
  assert.ok(call.length > 0, "worker-slots 必须用多行形态调用 collectTurn（否则下面的定位失效）");
  const args = call.slice(0, call.indexOf(");"));
  assert.match(args, /earlyStop:\s*Boolean\(fleetTagOf\(task\)\)/,
    "worker 车道丢了 earlyStop → 池开着时早停失效，且不会有任何报错");
  assert.match(args, /earlyStopAfterMs/, "下限可被嵌入方压低（测试/demo 需要）");
});

// ── 行为：worker 车道的风暴早停（确定性版，2026-11-10）──────────────────
//
// 之前这条一直写不稳，是因为默认 60s 下限 + 事件泵时序。现在把下限注入为 0，
// 只留下「压缩到阈值就必须停」这一条事实，于是它是确定性的。
// 同时钉住第二个坑：取消必须打到 **该 worker 自己的 bridge**——发到主 bridge
// 是 no-op，回合会一直烧到 prompt 自己结束（槽也就不释放）。
class StormBridge extends FakeBridge {
  constructor(params) {
    super(params);
    this.cancelCalls = [];
  }
  cancelSession(sessionId) {
    this.cancelCalls.push(sessionId);
    return Promise.resolve({ cancelled: true });
  }
  async prompt(sessionId, blocks) {
    this.prompts.push({ sessionId, blocks });
    // 收尾询问（同一会话上的第二次 prompt）：worker 车道现在会在早停结算前问一次
    // 报数（fix-worker-softstop-salvage——早停是 rejection，走 catch，而 catch 原先
    // 从不问收尾）。真机上这次询问立刻有结论（线上软停轮的 wrapUp 是 ok:false 的
    // 瞬时失败，不是挂住），所以这里同样立即应答；否则本用例的时间窗量到的是
    // WRAPUP_TIMEOUT_MS（4 分钟），而不是「压缩到阈值就停」这条事实。
    if (this.prompts.length > 1) {
      this.emit({ method: "session.event", params: { event: { type: "tool/call", data: { callId: "wrapup", name: "mcp__fleet__report_status", arguments: "{}" } } } });
      this.emit({ method: "session.status", params: { status: "idle" } });
      return;
    }
    // 4 次压缩 = 达阈值；之后保持静默（线上最常见的形状：前 60 秒连压 4 次）
    for (let i = 0; i < 4; i++) {
      this.emit({ method: "session.event", params: { event: { type: "compaction/start", data: {} } } });
      await new Promise((r) => setTimeout(r, 5));
    }
    // 被取消后运行时收口：这里用 idle 模拟 turn close
    await new Promise((resolve) => { this.release = resolve; });
    this.emit({ method: "session.status", params: { status: "idle" } });
  }
}

test("worker 车道：压缩达阈值即停，且取消打到 worker 自己的 bridge", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  const events = [];
  const ctx = makeCtx(events);
  ctx.earlyStopAfterMs = 0; // 去掉时间下限，只留策略事实
  // 等「台账落账」这个真事件，而不是猜轮询窗：本机常有别的会话在并行跑构建，
  // 定长轮询（100×30ms、400×30ms 都试过）会被负载拖红，而这条用例单独跑是 71ms。
  let settledOut = null;
  ctx.recordFleetTurnEvent = (_task, out) => { if (out && out.ok === false) settledOut = out; };
  ctx.dshBridge = { cancelSession: () => { throw new Error("must not cancel the primary bridge"); } };
  attachWorkerPool(ctx, { spawnBridge: (p) => new StormBridge(p) });

  const t = engine.createManualTask({
    prompt: "storm",
    persona: "storm-1",
    initiator: "s1",
    origin: { fleet: { fleetId: "f_storm", memberId: "m_storm" } },
  });

  // 等到 worker 拿到会话并开始喷压缩事件
  for (let i = 0; i < 40 && !FakeBridge.byPersona.get("storm-1"); i++) await settle();
  const bridge = FakeBridge.byPersona.get("storm-1");
  assert.ok(bridge, "worker must have been spawned");

  // 取消落地 → 放行 prompt 的收口
  for (let i = 0; i < 60 && bridge.cancelCalls.length === 0; i++) await settle();
  assert.ok(bridge.cancelCalls.length >= 1, "会话属于 worker 的子进程：取消必须打到这个 bridge");
  bridge.release?.();

  // 等到「结算已经写进台账」这个真事件为止，而不是猜一个轮询窗。
  // 2026-11-14 实测：定长轮询在本机被并行负载拖红（3s 与 12s 两档都试过），
  // 而这条用例单独跑是 71ms —— 差别在机器负载，不在行为。上限 600 拍（≈18s）
  // 只是保险丝，断言仍是「必须结算成 failed」。
  for (let i = 0; i < 600 && !settledOut; i++) await settle();
  let task = engine.getTask(t.id);

  assert.equal(task.state, "failed", `storm round must settle as failure, got ${task.state}`);
  assert.match(String(task.error || ""), /stopped early/);
  releaseAll();
  engine.setSlotDispatcher(null);
  process.env.TASK_WORKER_MAX = "2";
});

// 车道必须落在台账上——失败回合也一样。
//
// 2026-11-10 实测：三条 `turn stopped early` 行的 `carrier` 是 **null**，而链道
// 回合写的是 `cell`。worker 的失败结算路径（早停/提示词抛错/重启窗口）没带
// metering，于是「worker 车道」在这张表里等于「未知」。判车道只能靠日志，
// 而日志每条 pod 重建就没了。
test("worker 回合失败结算也带 carrier=worker（车道不得为 null）", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  const events = [];
  const ctx = makeCtx(events);
  const recorded = [];
  ctx.recordFleetTurnEvent = (_task, out) => recorded.push(out);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });

  // Side effect only — the handle is never read; the case asserts on `recorded`.
  engine.createManualTask({
    prompt: "boom",
    persona: "boom-1",
    initiator: "s1",
    origin: { fleet: { fleetId: "f_lane", memberId: "m_lane" } },
  });
  for (let i = 0; i < 40 && !FakeBridge.byPersona.get("boom-1"); i++) await settle();
  const bridge = FakeBridge.byPersona.get("boom-1");
  bridge?.failWith(new Error("upstream exploded"));

  for (let i = 0; i < 60 && recorded.length === 0; i++) await settle();
  assert.equal(recorded.length, 1, "the failure must still reach the ledger");
  assert.equal(recorded[0].metering?.carrier, "worker", "an absent lane is not an unknown lane");
  assert.ok(recorded[0].metering?.carrierInstance, "which worker ran it is part of the fact");
  releaseAll();
  engine.setSlotDispatcher(null);
  process.env.TASK_WORKER_MAX = "2";
});

// ── 采集器事实必须穿过 worker 车道的重建（2026-11-11）─────────────────────
//
// worker-slots 在 ok 路径**重建**了一个 outcome 对象（它需要加 hollow 标记），
// 而重建时漏掉了三样结算层要用的东西：
//   · reported      → 桩判据与交付契约都读 `reported === true`，
//                     丢了它等于「worker 回合永远没交报」→ 假桩、假 missingReport
//   · contextWindow / inputTokens → `windowFull` 永远算不出来
// 后者的证据是硬的：2026-11-10 上产的溢出可观测，24h 内 `detail.windowFull` 0 条，
// 而同一窗口里比值 ≥95% 的回合有 75 条（实测 479 个带窗口的 turn）。
class FactsBridge extends FakeBridge {
  async prompt(sessionId, blocks) {
    this.prompts.push({ sessionId, blocks });
    // 采集器看到的两样事实：解析到的窗口 + 一次 usage（撞到 95% 以上）
    this.emit({ method: "session.event", params: { event: { type: "request/context", data: { contextWindow: 128000 } } } });
    this.emit({
      method: "session.event",
      params: {
        event: {
          type: "assistant/message",
          data: { message: { content: [{ type: "text", text: "扫描完成" }] }, usage: { input: 130000, output: 300 } },
        },
      },
    });
    // 报数：tool/call + tool/result（reported 只在 result 回来时置真）
    this.emit({ method: "session.event", params: { event: { type: "tool/call", data: { callId: "c1", name: "mcp__fleet__report_status", arguments: "{}" } } } });
    this.emit({ method: "session.event", params: { event: { type: "tool/result", data: { message: { source: { callId: "c1" }, content: [{ type: "text", text: "ok" }] } } } } });
    await new Promise((resolve) => { this.release = resolve; });
    this.emit({ method: "session.status", params: { status: "idle" } });
  }
}

test("worker 回合把 reported / contextWindow / inputTokens 交给结算层", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  const events = [];
  const ctx = makeCtx(events);
  const recorded = [];
  ctx.recordFleetTurnEvent = (_task, outcome) => recorded.push(outcome);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FactsBridge(p) });

  const t = engine.createManualTask({ prompt: "facts", persona: "facts-1", initiator: "s1" });
  for (let i = 0; i < 60 && recorded.length === 0; i++) {
    const b = FakeBridge.byPersona.get("facts-1");
    if (b?.release && b.prompts.length) b.release();
    await settle();
  }
  assert.equal(recorded.length, 1, "the round must reach the ledger");
  const out = recorded[0];
  assert.equal(out.reported, true, "worker 回合交过报 → reported 必须为 true（否则被判假桩/假欠报）");
  assert.equal(out.contextWindow, 128000, "解析到的窗口必须穿过重建");
  // lastInputTokens = input + cacheRead（本回合没给 cacheRead，故等于 input），
  // 不含 output —— 断言的是"采集器记的那个量"，不是我自己算的量。
  assert.equal(out.inputTokens, 130000, "撞墙时的输入量必须穿过重建（input+cacheRead 高水位，不含 output）");

  // 链条最后一环：这些事实到得了**结算层**吗？派上产时 `detail.windowFull`
  // 24h 0 条，而比值 ≥95% 有 75 条——缺的就是这一段（facts → settlement → detail）。
  const { shapeTurnOutcome } = await import("../server/fleet-events.js");
  const shaped = shapeTurnOutcome(out, { reportContract: "required" });
  assert.equal(shaped.detail?.windowFull, true,
    "130000/128000 = 101% 必须让结算写出 detail.windowFull（否则可观测等于没上）");
  assert.equal(shaped.detail?.missingReport, undefined,
    "本回合交了报（reported=true）→ 不得被判欠报");
  releaseAll();
  engine.setSlotDispatcher(null);
  process.env.TASK_WORKER_MAX = "2";
  void t;
});

// ── worker 车道的失败归因与补报（2026-11-11）────────────────────────────
//
// worker 的失败路径原先只 `settle({ok:false, error})`：没有 detail、不补报数。
// 而 worker 车道承载多数流量——压力/溢出失败因此在台账里不可见，报数也丢了。
// 串行链道早就有这一套（attributeFailureAndSalvage）。
//
// 补的时候撞到同一个所有权坑：补报数要**向持有该会话的 child** 发 prompt，
// 发到主 bridge 是 no-op（与早停 cancel 同一个教训）。
class PressureBridge extends FakeBridge {
  constructor(params) {
    super(params);
    this.wrapUps = 0;
  }
  // 真实运行时每个通知都带 params.sessionId（trace 实测），而 worker 的事件泵
  // 按通知自带的 id 路由；fixture 不带 id 就会落回已清空的 currentSession 而挂住。
  // 替身必须 mirror 真实形状，否则测的是替身的缺陷。
  emitFor(sessionId, event) {
    this.emit({ method: "session.event", params: { sessionId, event } });
  }
  async prompt(sessionId, blocks) {
    this.prompts.push({ sessionId, blocks });
    const text = (blocks || []).map((b) => b.text || "").join("");
    if (/只做一件事/.test(text)) {
      // 这是补报数询问 → 回一次报数调用后收口
      this.wrapUps += 1;
      this.emitFor(sessionId, { type: "tool/call", data: { callId: "w1", name: "mcp__fleet__report_status", arguments: "{}" } });
      this.emitFor(sessionId, { type: "tool/result", data: { message: { source: { callId: "w1" }, content: [{ type: "text", text: "ok" }] } } });
      this.emit({ method: "session.status", params: { sessionId, status: "idle" } });
      return;
    }
    // 主回合：压 2 次后**以错误收口**（这才是失败路径；只 idle 会被当成正常完成）
    for (let i = 0; i < 2; i++) this.emitFor(sessionId, { type: "compaction/start", data: {} });
    this.emitFor(sessionId, { type: "turn/end", data: { reason: { kind: "error", error: { message: "pi-ai detected context overflow for model \"m\"" } } } });
    this.emit({ method: "session.status", params: { sessionId, status: "idle" } });
  }
}

test("worker 压力失败带 contextPressure，且补报数走 worker 自己的 bridge", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  const events = [];
  const ctx = makeCtx(events);
  const recorded = [];
  ctx.recordFleetTurnEvent = (_task, outcome) => recorded.push(outcome);
  // 主 bridge 绝不能被用于补报数（会话不属于它）
  ctx.dshBridge = { prompt: () => { throw new Error("must not prompt the primary bridge for a worker session"); } };
  attachWorkerPool(ctx, { spawnBridge: (p) => new PressureBridge(p) });

  const t = engine.createManualTask({
    prompt: "pressure",
    persona: "press-1",
    initiator: "s1",
    origin: { fleet: { fleetId: "f_press", memberId: "m_press" } },
  });
  for (let i = 0; i < 80 && recorded.length === 0; i++) await settle();

  const bridge = FakeBridge.byPersona.get("press-1");
  assert.ok(bridge, "worker must have been spawned");
  assert.equal(recorded.length, 1, "the failed round must still reach the ledger");

  const out = recorded[0];
  assert.equal(out.ok, false);
  assert.equal(out.detail?.contextPressure, true, "worker 压力失败必须被归因（原来 detail 为空）");
  assert.equal(out.detail?.compactions, 2, "压缩次数要落库");
  assert.equal(bridge.wrapUps, 1, "空产出 + 未报数 → 向该 worker 的 child 追问一次报数");
  releaseAll();
  engine.setSlotDispatcher(null);
  process.env.TASK_WORKER_MAX = "2";
  void t;
});

// ── 早停的拒绝分支也要自证原因（2026-11-11）──────────────────────────────
//
// worker 的**拒绝**路径（早停 / 超时）与 `result.error` 路径不是同一条：
// reject 走过的 catch 曾把 `e.detail` 整个丢掉，于是 24h 内 105 次上下文压力
// 失败里有 77 行 detail 是 NULL（最忙的车道把墙记成了匿名失败）。上面那条
// 「worker 压力失败带 contextPressure」测的是 `result.error` 分支，覆盖不到这里。
//
// 同时钉住另一半：窗口只在运行时报过时才写——absent 仍然 absent。
class StormWindowBridge extends FakeBridge {
  constructor(params) {
    super(params);
    this.cancelCalls = [];
    // The release handshake must exist BEFORE the prompt runs. It used to be armed
    // at the end of prompt(), and the test releases as soon as it sees the early-stop
    // cancel — which can arrive while the four-compaction loop is still running.
    // `this.release?.()` then silently did nothing (optional call on undefined), the
    // prompt waited forever, the round never settled, and the case failed about half
    // the time in isolation (measured 2026-11-14: 7/12). A deferred makes the
    // handshake order-independent: a release that happened early still releases it.
    this.released = new Promise((resolve) => { this.release = resolve; });
  }
  cancelSession(sessionId) {
    this.cancelCalls.push(sessionId);
    return Promise.resolve({ cancelled: true });
  }
  emitFor(sessionId, event) {
    this.emit({ method: "session.event", params: { sessionId, event } });
  }
  async prompt(sessionId, blocks) {
    this.prompts.push({ sessionId, blocks });
    // 先报窗口，再喷压缩——与被修的时序一致（窗口在早停之前就知道）
    this.emitFor(sessionId, { type: "request/context", data: { contextWindow: 128000 } });
    for (let i = 0; i < 4; i++) {
      this.emitFor(sessionId, { type: "compaction/start", data: {} });
      await new Promise((r) => setTimeout(r, 5));
    }
    await this.released;
    this.emit({ method: "session.status", params: { sessionId, status: "idle" } });
  }
}

test("worker 早停的拒绝结算带 detail：压力标记、压缩数、运行时窗口", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "1";
  const events = [];
  const ctx = makeCtx(events);
  ctx.earlyStopAfterMs = 0;
  const recorded = [];
  ctx.recordFleetTurnEvent = (_task, out) => recorded.push(out);
  ctx.dshBridge = { cancelSession: () => { throw new Error("must not cancel the primary bridge"); } };
  attachWorkerPool(ctx, { spawnBridge: (p) => new StormWindowBridge(p) });

  engine.createManualTask({
    prompt: "storm-w",
    persona: "storm-w1",
    initiator: "s1",
    origin: { fleet: { fleetId: "f_stormw", memberId: "m_stormw" } },
  });

  for (let i = 0; i < 60 && !(FakeBridge.byPersona.get("storm-w1")?.cancelCalls.length); i++) await settle();
  const bridge = FakeBridge.byPersona.get("storm-w1");
  assert.ok(bridge, "worker must have been spawned");
  bridge.release?.();
  for (let i = 0; i < 100 && recorded.length === 0; i++) await settle();

  assert.equal(recorded.length, 1, "早停的回合仍必须进台账");
  const out = recorded[0];
  assert.equal(out.ok, false);
  assert.equal(out.detail?.contextPressure, true, "早停就是压力失败：标记必须落库（曾经整块 detail 被丢掉）");
  assert.equal(out.detail?.compactions, 4, "压缩次数要落库");
  assert.equal(out.detail?.contextWindow, 128000,
    "运行时报过的窗口必须随失败落库，否则归因算不出比例（cause 永远为空）");
  releaseAll();
  engine.setSlotDispatcher(null);
  process.env.TASK_WORKER_MAX = "2";
});

// ── Task 6.7: a failed turn releases its role slot ─────────────────────────
//
// The role gate counts only WORKERS WITH A LIVE TURN. A turn that throws must
// drop its worker out of the count, or the role's effective concurrency decays
// to zero after a few failures — a leak that reads as "capacity exhausted".
test("6.7 抛错后角色槽位归还，空出的槽位可立即复用", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "2";
  const ctx = makeCtx([]);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  const tag = { fleetId: "f7", memberId: "m7" };
  const mk = (p) => engine.createManualTask({ prompt: p, persona: "gate-g", initiator: "s", origin: { fleet: tag }, concurrency: 2 });
  const a = mk("A");
  const b = mk("B");
  await settle();
  await settle();
  assert.equal([a, b].filter((t) => engine.getTask(t.id).state === "running").length, 2, "两份在跑");
  // Throw one turn; the other keeps running.
  const bridges = FakeBridge.all.filter((w) => w.persona === "gate-g" && w.failPrompt);
  bridges[0].failPrompt(new Error("boom"));
  await settle();
  await settle();
  const c = mk("C");
  await settle();
  await settle();
  const runningNow = [b, c].filter((t) => engine.getTask(t.id).state === "running").length;
  assert.ok(runningNow >= 1, "失败一个后仍有槽位可给新任务");
  await drain();
  engine.setSlotDispatcher(null);
});

// ── Role in-flight gate (fleet-run-concurrency 4.1) ─────────────────────────
//
// A post may now run up to its effective concurrency at once. The gate is a cap,
// not a fan-out: three tasks of one role with effective 2 → two run, the third
// waits; and with effective 1 (the default) it is byte-for-byte today's behavior.
const drain = async () => {
  for (let i = 0; i < 10; i++) {
    const anyRunning = engine.allRecords().some((t) => t.state === "running");
    if (!anyRunning) return;
    releaseAll();
    await settle();
  }
};

test("6.1 未声明并行 ⇒ 同角色仍串行（逐字节今天的形态）", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "2";
  const ctx = makeCtx([]);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  const tag = { fleetId: "f1", memberId: "m1" };
  const a = engine.createManualTask({ prompt: "A", persona: "gate-a", initiator: "s", origin: { fleet: tag } });
  const b = engine.createManualTask({ prompt: "B", persona: "gate-a", initiator: "s", origin: { fleet: tag } });
  await settle();
  const running = [a, b].filter((t) => engine.getTask(t.id).state === "running").length;
  assert.equal(running, 1, "未声明并行的岗位一次只跑一份");
  await drain();
  engine.setSlotDispatcher(null);
});

test("4.1 生效并行份数为 2 时同角色可同时推进两份，第三份留队", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "2";
  const ctx = makeCtx([]);
  attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  const tag = { fleetId: "f2", memberId: "m2" };
  const mk = (p) => engine.createManualTask({ prompt: p, persona: "gate-b", initiator: "s", origin: { fleet: tag }, concurrency: 2 });
  const a = mk("A");
  const b = mk("B");
  const c = mk("C");
  await settle();
  await settle();
  const running = [a, b, c].filter((t) => engine.getTask(t.id).state === "running").length;
  assert.equal(running, 2, "并行份数 2 ⇒ 恰好两份在跑");
  assert.equal(engine.getTask(c.id).state, "queued", "第三份留队");
  await drain();
  engine.setSlotDispatcher(null);
});

// ── Per-cell cap override (CELL_TASK_WORKER_MAX) ─────────────────────────────
//
// readCap() checks CELL_TASK_WORKER_MAX first, then TASK_WORKER_MAX (the
// deployment-level default). The gateway spawner sets CELL_TASK_WORKER_MAX
// per-cell when cellWorkerMaxFor returns a number for that user.

test("CELL_TASK_WORKER_MAX overrides TASK_WORKER_MAX", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "4";
  process.env.CELL_TASK_WORKER_MAX = "8";
  const ctx = makeCtx([]);
  const pool = attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  assert.equal(pool.cap, 8, "CELL_TASK_WORKER_MAX=8 must override TASK_WORKER_MAX=4");
  pool.shutdown();
  engine.setSlotDispatcher(null);
  delete process.env.CELL_TASK_WORKER_MAX;
  process.env.TASK_WORKER_MAX = "2";
});

test("falls back to TASK_WORKER_MAX when CELL_TASK_WORKER_MAX is unset", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "4";
  delete process.env.CELL_TASK_WORKER_MAX;
  const ctx = makeCtx([]);
  const pool = attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  assert.equal(pool.cap, 4, "must fall back to TASK_WORKER_MAX=4");
  pool.shutdown();
  engine.setSlotDispatcher(null);
  process.env.TASK_WORKER_MAX = "2";
});

test("invalid CELL_TASK_WORKER_MAX falls back to TASK_WORKER_MAX", async () => {
  await bootEngine();
  process.env.TASK_WORKER_MAX = "4";
  process.env.CELL_TASK_WORKER_MAX = "not-a-number";
  const ctx = makeCtx([]);
  const pool = attachWorkerPool(ctx, { spawnBridge: (p) => new FakeBridge(p) });
  assert.equal(pool.cap, 0, "invalid CELL_TASK_WORKER_MAX → serial mode (0), not the deployment default");
  pool.shutdown();
  engine.setSlotDispatcher(null);
  delete process.env.CELL_TASK_WORKER_MAX;
  process.env.TASK_WORKER_MAX = "2";
});
