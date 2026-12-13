// tide-v2 external slot on the worker pool — ④⑤
// Run: node --test server/tide-slot.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { attachWorkerPool } from "./worker-slots.js";

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

async function pool(cap) {
  process.env.CELL_TASK_WORKER_MAX = String(cap);
  const p = attachWorkerPool({ broadcast() {}, workerSpawnParams: {} });
  return p;
}

test("④ 外部任务占槽：cap=2 时第 3 个等待，释放后立刻进", async () => {
  const p = await pool(2);
  try {
    const gates = [deferred(), deferred(), deferred()];
    const starts = [];
    const running = gates.map((g, i) => p.runExternalInSlot(`job-${i}`, async () => {
      starts.push(i);
      await g.promise;
      return i;
    }));
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(starts, [0, 1], "third must wait for a free slot");
    assert.equal(p.poolStats().busy, 2);
    gates[0].resolve();
    assert.equal(await running[0], 0);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(starts, [0, 1, 2], "freed slot admits the waiter");
    gates[1].resolve();
    gates[2].resolve();
    assert.deepEqual(await Promise.all(running), [0, 1, 2]);
    await p.drain();
    assert.equal(p.poolStats().busy, 0);
  } finally {
    p.shutdown();
    delete process.env.CELL_TASK_WORKER_MAX;
  }
});

test("④ watchdog 到点释放槽位并给 TIDE_SLOT_TIMEOUT；后续任务可进", async () => {
  const p = await pool(1);
  try {
    const slow = deferred();
    const timedOut = p.runExternalInSlot("slow", async () => { await slow.promise; return "late"; }, { timeoutMs: 30 });
    await assert.rejects(timedOut, (e) => e.code === "TIDE_SLOT_TIMEOUT");
    assert.equal(p.poolStats().busy, 0, "watchdog must release the slot even though the body is still parked");
    const quick = await p.runExternalInSlot("quick", async () => "ok", { timeoutMs: 30 });
    assert.equal(quick, "ok");
    slow.resolve();
  } finally {
    p.shutdown();
    delete process.env.CELL_TASK_WORKER_MAX;
  }
});

test("④ 槽位体失败不占槽；drain 等全部外部任务结束", async () => {
  const p = await pool(3);
  try {
    await assert.rejects(p.runExternalInSlot("boom", async () => { throw new Error("boom"); }), /boom/);
    assert.equal(p.poolStats().busy, 0);
    const gate = deferred();
    const one = p.runExternalInSlot("one", async () => { await gate.promise; return 1; });
    let drained = false;
    const drain = p.drain().then(() => { drained = true; });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(drained, false, "drain must wait for the external body");
    gate.resolve();
    assert.equal(await one, 1);
    await drain;
    assert.equal(drained, true);
  } finally {
    p.shutdown();
    delete process.env.CELL_TASK_WORKER_MAX;
  }
});
