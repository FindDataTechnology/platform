// tide inspect 判据（12-12 用户：定期巡检 running 面是机制缺陷）
import test from "node:test";
import assert from "node:assert/strict";
const { planInspection } = await import("./tide-inspect.mjs");

test("orphan-runner：running 卡超 grace 且无 runner → reclaim；负例：runner 活着或龄期内不碰", () => {
  const now = 10_000_000;
  const { reclaim } = planInspection({
    now, graceMs: 60_000,
    runningCards: [
      { taskId: "a", changeId: "ca", updatedAt: now - 120_000, runnerAlive: false }, // orphan
      { taskId: "b", changeId: "cb", updatedAt: now - 120_000, runnerAlive: true },  // alive
      { taskId: "c", changeId: "cc", updatedAt: now - 10_000, runnerAlive: false },  // 龄期内
    ],
  });
  assert.deepEqual(reclaim.map((r) => r.taskId), ["a"]);
});

test("budget-leak：任务终态或该 change 无 runner → 关会话；负例：offered+runner 活着=调度间隙瞬态不碰", () => {
  const now = 10_000_000;
  const { closeBudget } = planInspection({
    now, graceMs: 60_000,
    budgetRows: [
      { sessionId: "s1", taskId: "t-done", openedAt: now - 120_000, taskStatus: "done", runnerAlive: true },      // terminal → close
      { sessionId: "s2", taskId: "t-dead", openedAt: now - 120_000, taskStatus: "offered", runnerAlive: false },   // no runner → close
      { sessionId: "s3", taskId: "t-live", openedAt: now - 120_000, taskStatus: "offered", runnerAlive: true },    // transient → keep
      { sessionId: "s4", taskId: "t-young", openedAt: now - 1_000, taskStatus: "done", runnerAlive: true },        // 龄期内 → keep
    ],
  });
  assert.deepEqual(closeBudget.map((b) => b.sessionId).sort(), ["s1", "s2"]);
});

test("conductor 会话（无 taskId）不判（不是槽泄漏的面）", () => {
  const { closeBudget } = planInspection({ now: 10_000_000, graceMs: 1, budgetRows: [{ sessionId: "host", taskId: "", openedAt: 1, taskStatus: "" }] });
  assert.equal(closeBudget.length, 0);
});

test("over-ceiling: live > maxLive is reported (report-only), within limits is not", async () => {
  const { planInspection } = await import("./tide-inspect.mjs");
  const over = planInspection({ liveSessions: 12, maxLive: 10, now: 1_000_000 });
  assert.equal(over.overCeiling?.over, 2);
  const ok = planInspection({ liveSessions: 10, maxLive: 10, now: 1_000_000 });
  assert.equal(ok.overCeiling, null);
});

test("leak 判据双信号：pgrep 死但 heartbeat 新鲜 → 不判死；双陈旧才判", async () => {
  const { planInspection } = await import("./tide-inspect.mjs");
  const now = 10_000_000;
  const fresh = planInspection({
    budgetRows: [{ sessionId: "s1", taskId: "t1", openedAt: now - 500_000, taskStatus: "running", runnerAlive: false, taskUpdatedAt: now - 10_000 }],
    now, graceMs: 120_000,
  });
  assert.equal(fresh.closeBudget.length, 0, "heartbeat fresh → live lane, not a leak");
  const stale = planInspection({
    budgetRows: [{ sessionId: "s2", taskId: "t2", openedAt: now - 500_000, taskStatus: "running", runnerAlive: false, taskUpdatedAt: now - 400_000 }],
    now, graceMs: 120_000,
  });
  assert.equal(stale.closeBudget.length, 1, "both signals stale → leak");
});

test("node lease 龄期：>40s 判 stale，Ready condition 不算数", async () => {
  const { staleNodeLeases } = await import("./tide-inspect.mjs");
  const now = 10_000_000;
  const leases = [
    { name: "fresh-node", renewTime: new Date(now - 5_000).toISOString() },
    { name: "dead-node", renewTime: new Date(now - 8 * 3600_000).toISOString() },
    { name: "unparseable", renewTime: null },
  ];
  const r = staleNodeLeases({ now, maxAgeMs: 40_000, getLeases: () => leases });
  assert.equal(r.ok, false);
  assert.deepEqual(r.stale.map((s) => s.name), ["dead-node"]);
});
