// acp-idle-reclaim/1 的判据测试。
//
// 这些用例守的是三条底线：
//   ① 正在跑一轮的会话绝不被回收（busy/starting 优先于省钱）；
//   ② "空闲"是**时长**判据，不是"看起来没在动"——差 1ms 都不收；
//   ③ 上限触发时，最久没动的先走，且收完就不再超。
import { test } from "node:test";
import assert from "node:assert/strict";
import { planIdleReclaim, idleReclaimConfig, DEFAULT_IDLE_PARK_MS, DEFAULT_RESIDENT_CAP } from "../lib/acp-idle-reclaim.js";

const s = (id, extra = {}) => ({ id, resident: true, busy: false, starting: false, idleMs: 0, ...extra });

test("配置：默认开（10 分钟 / 8 个），0 表示显式关", () => {
  assert.deepEqual(idleReclaimConfig({}), { idleParkMs: DEFAULT_IDLE_PARK_MS, residentCap: DEFAULT_RESIDENT_CAP });
  assert.deepEqual(idleReclaimConfig({ FACET_ACP_IDLE_PARK_MS: "0", FACET_ACP_RESIDENT_CAP: "0" }), { idleParkMs: 0, residentCap: 0 });
  assert.deepEqual(idleReclaimConfig({ FACET_ACP_IDLE_PARK_MS: "1000", FACET_ACP_RESIDENT_CAP: "3" }), { idleParkMs: 1000, residentCap: 3 });
  // 配了垃圾值不该把回收变成"永不回收"，也不该变成"立刻收"——回退到默认。
  assert.deepEqual(idleReclaimConfig({ FACET_ACP_IDLE_PARK_MS: "abc", FACET_ACP_RESIDENT_CAP: "-5" }), { idleParkMs: DEFAULT_IDLE_PARK_MS, residentCap: 0 });
});

test("空闲超时：刚好到线就收，差 1ms 不收", () => {
  const at = planIdleReclaim({ sessions: [s("a", { idleMs: 600_000 })], idleParkMs: 600_000, residentCap: 0 });
  assert.deepEqual(at.park.map((p) => p.id), ["a"]);
  assert.equal(at.park[0].reason, "idle_timeout");
  const under = planIdleReclaim({ sessions: [s("a", { idleMs: 599_999 })], idleParkMs: 600_000, residentCap: 0 });
  assert.deepEqual(under.park, []);
});

test("busy / starting 的会话一律不收（省钱不能杀正在跑的回合）", () => {
  const plan = planIdleReclaim({
    sessions: [
      s("busy-1", { busy: true, idleMs: 10 * 600_000 }),
      s("starting-1", { starting: true, idleMs: 10 * 600_000 }),
      s("idle-1", { idleMs: 10 * 600_000 }),
    ],
    idleParkMs: 60_000,
    residentCap: 0,
  });
  assert.deepEqual(plan.park.map((p) => p.id), ["idle-1"]);
  assert.equal(plan.counts.idleEligible, 1);
});

test("非驻留（已挂起/冷）的会话不算驻留、也不进回收列表", () => {
  const plan = planIdleReclaim({
    sessions: [s("cold", { resident: false, idleMs: 10 * 600_000 }), s("warm", { idleMs: 10 * 600_000 })],
    idleParkMs: 60_000,
    residentCap: 0,
  });
  assert.deepEqual(plan.park.map((p) => p.id), ["warm"]);
  assert.equal(plan.counts.resident, 1);
});

test("驻留上限：超了就按最久没动先收，收到不超为止", () => {
  const plan = planIdleReclaim({
    sessions: [
      s("fresh", { idleMs: 1_000 }),
      s("mid", { idleMs: 50_000 }),
      s("old", { idleMs: 90_000 }),
    ],
    idleParkMs: 0,
    residentCap: 2,
  });
  assert.deepEqual(plan.park.map((p) => p.id), ["old"]);
  assert.equal(plan.park[0].reason, "resident_cap");
});

test("上限与空闲同时命中：同一条只收一次，不重复计入", () => {
  const plan = planIdleReclaim({
    sessions: [
      s("very-old", { idleMs: 9_999_999 }),
      s("b", { idleMs: 10 }),
      s("c", { idleMs: 20 }),
    ],
    idleParkMs: 600_000,
    residentCap: 2,
  });
  const ids = plan.park.map((p) => p.id);
  assert.deepEqual(ids, ["very-old"]); // 空闲先收掉它，容量已回到 2，不该再收别人
  assert.equal(new Set(ids).size, ids.length);
});

test("上限只剩 busy 会话可收时：宁可超上限，也不杀回合", () => {
  const plan = planIdleReclaim({
    sessions: [
      s("busy-1", { busy: true, idleMs: 5 }),
      s("busy-2", { busy: true, idleMs: 6 }),
      s("idle-1", { idleMs: 7 }),
    ],
    idleParkMs: 0,
    residentCap: 1,
  });
  // 只收得掉 idle-1；剩下的两个都在跑，收不了就让它超着。
  assert.deepEqual(plan.park.map((p) => p.id), ["idle-1"]);
});

test("两条判据都关掉时：什么都不收，并明说哪条被关", () => {
  const plan = planIdleReclaim({ sessions: [s("a", { idleMs: 10 * 600_000 })], idleParkMs: 0, residentCap: 0 });
  assert.deepEqual(plan.park, []);
  assert.deepEqual(plan.disabled, ["idle", "cap"]);
});
