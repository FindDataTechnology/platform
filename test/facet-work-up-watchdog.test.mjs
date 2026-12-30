// A resident `facet work up` starts its next tick only after the previous one
// returned, so ONE hung harness turn stops the whole node from serving its lane
// — and SIGTERM cannot even land, because shutdown waits for that same in-flight
// tick. The node keeps heartbeating meanwhile, so the lane looks served while
// nothing runs. Observed live 2026-12-31: a content-lane worker sat wedged with a
// 1-minute cadence plan waiting behind it, and a worker from an older release had
// been "stopping" for 1h50m. These tests pin the watchdog that turns that silent
// death into a logged, supervised exit.
import assert from "node:assert/strict";
import test from "node:test";
import { startTickWatchdog } from "../facet/cli/work-commands.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function harness({ tickTimeoutMs, now }) {
  const logs = [];
  const exits = [];
  const watch = startTickWatchdog({
    tickTimeoutMs,
    trigger: "interval",
    pid: 4242,
    log: (line) => logs.push(String(line)),
    exit: (code) => exits.push(code),
    now,
  });
  return { watch, logs, exits };
}

function parse(logs) {
  return logs.map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

test("watchdog: a tick that never returns logs tick_timeout and exits 1 for the supervisor", async () => {
  const { logs, exits } = harness({ tickTimeoutMs: 40, now: () => Date.parse("2026-12-31T00:00:00.000Z") });
  assert.equal(exits.length, 0, "还没超时就不许退出");
  await sleep(120);
  assert.deepEqual(exits, [1], "以非零码退出，supervisor 才会重启这个节点");
  const ev = parse(logs);
  assert.equal(ev.length, 1, "只写一行可判读的事件，不要刷屏");
  assert.equal(ev[0].event, "tick_timeout");
  assert.equal(ev[0].trigger, "interval");
  assert.equal(ev[0].timeoutMs, 40);
  assert.equal(ev[0].pid, 4242);
  assert.equal(ev[0].at, "2026-12-31T00:00:00.000Z");
  assert.match(String(ev[0].message), /未返回/);
});

test("watchdog: cancel() after a tick settles means a healthy worker never exits", async () => {
  const { watch, logs, exits } = harness({ tickTimeoutMs: 60 });
  await sleep(20);
  watch.cancel();
  await sleep(120);
  assert.deepEqual(exits, [], "tick 正常返回后不许触发看门狗");
  assert.deepEqual(logs, []);
  assert.equal(watch.timeoutMs, 60);
});

test("watchdog: 0 or absent disables it (long cards are a legitimate choice)", async () => {
  for (const tickTimeoutMs of [0, null, undefined, Number.NaN]) {
    const { watch, logs, exits } = harness({ tickTimeoutMs });
    await sleep(50);
    assert.deepEqual(exits, [], `tickTimeoutMs=${String(tickTimeoutMs)} 不该自己退出`);
    assert.deepEqual(logs, []);
    assert.equal(watch.timeoutMs, 0);
  }
});
