// Long-running work cards must not be reclaimed as `worker_lost` while they are
// still executing (2027-01-02 多机并行演练的实证).
//
// 背景：`taskTtlMs` 默认 5 分钟，一次 harness 会话常见 10–20 分钟。执行期间不续租
// 时，租约一到点，**别的节点**下一次 tick 的 recoverStaleWorking 就会把这张还在跑
// 的卡判成 `worker_lost: lease expired`。单机看不出来，是因为同一个 `work up` 进程
// 的 tick 被正在执行的任务串行挡住，没人来扫；机器一多，任何一台空下来的节点都会替
// 你把别人的卡收掉——实测 drill-console-1 / drill-fleet-1 / drill-cred-2 三张卡
// 都是这么被收走的，只有一直没人来抢的 drill-verify-2 跑到了 committed。
//
// 断言两件事：
//   1. 执行期间持久化行上的 `leaseExpiresAt` 被续到后面（recover 扫的是行，不是租约表）。
//   2. 另一个节点在执行中途 tick 一次，既不会把卡判成 worker_lost，也不会重复执行。

import test from "node:test";
import assert from "node:assert/strict";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

// 续租用的是真实时钟（setInterval + Date.now），所以这张卡的窗口也必须落在真实
// 时钟上：拿一个假的过去时间点当 T0，卡在第一次 tick 就会因为窗口早已过期判 expired。
const T0 = Date.now();
const DUE = T0 + 500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const msOf = (value) => (typeof value === "number" ? value : Date.parse(value));

function card(id) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "long job" },
    acceptance: [{ id: "said", kind: "output-contains", expect: "done" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    requires: { kinds: ["tool"], capabilities: ["implement"], project: "facet" },
    cadence: { at: new Date(DUE).toISOString() },
  };
}

function node(store, id, executor, extra = {}) {
  return createWorkEngine({
    store,
    space: "s",
    node: id,
    capabilities: ["implement"],
    projects: { facet: "/tmp/facet" },
    executors: [executor],
    slots: 1,
    strictAcceptance: false,
    nodeStaleMs: 120_000,
    ...extra,
  });
}

test("执行期间续租：行上的 leaseExpiresAt 往后推，别的节点中途 tick 不会收走", async () => {
  const store = createWorkStore({ backend: "memory" });
  const taskTtlMs = 1_200;
  let seen = null;
  let executions = 0;
  const slow = {
    name: "slow",
    kind: "tool",
    capabilities: ["implement"],
    async execute(task) {
      executions += 1;
      const before = msOf(store.getTask(task.id).leaseExpiresAt);
      await sleep(1_400);
      const after = msOf(store.getTask(task.id).leaseExpiresAt);
      await sleep(600);
      seen = { before, after };
      return { success: true, output: "done", facts: {}, artifacts: [] };
    },
  };
  const idle = {
    name: "idle",
    kind: "tool",
    capabilities: ["implement"],
    async execute() {
      throw new Error("the idle node must never execute this card");
    },
  };

  const owner = node(store, "node-a", slow, { taskTtlMs });
  const other = node(store, "node-b", idle, { taskTtlMs });
  owner.declare(card("long-card"), { now: T0 });

  const running = owner.tick(DUE);
  // 执行到一半（超过一个 ttl），另一台空下来的节点打一拍：它扫的是共享账本里
  // 那张 `working` 行，若没续租，这里就会把它结算成 worker_lost。
  await sleep(1_500);
  const otherTick = await other.tick(DUE + 1_500);
  const midRow = store.getTask("long-card");
  assert.equal(midRow.state, "working", "中途被别的节点改走状态了");
  assert.equal(String(midRow.leaseHolder), "node-a");
  assert.ok(!(otherTick.recovered ?? []).some((r) => r.taskId === "long-card"), "别的节点把它回收成 worker_lost 了");

  const ticked = await running;
  const settled = store.getTask("long-card");
  assert.ok(["committed", "predicate_failed"].includes(settled.state), `unexpected state ${settled.state}`);
  assert.equal(executions, 1, "同一张卡被执行了不止一次");
  assert.ok(ticked, "owner tick 必须有返回值");
  assert.ok(seen, "executor 没跑");
  assert.ok(
    seen.after > seen.before,
    `执行期间没有续租：before=${new Date(seen.before).toISOString()} after=${new Date(seen.after).toISOString()}`,
  );
  assert.ok(
    seen.after - DUE >= taskTtlMs + 500,
    "续租后的过期时间没有越过首次租期",
  );
});
