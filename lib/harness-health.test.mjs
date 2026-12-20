// harness 忙闲感知判据（criterion-must-fire-on-real-data）：夹具按 2026-12-15
// 真台账事件形状构造（task.claimed.detail.agent = backlog-doubao；task.settled
// .detail.evidenceRef.rounds[0].reason = turn_timeout | opening_only_no_deliverable），
// 每条判据都有一条负例证明它会红——只证绿不断言红的测试没有判别力。
import test from "node:test";
import assert from "node:assert/strict";
import {
  harnessHealthOf,
  preferHarness,
  busyTimeoutRateFromEnv,
  DEFAULT_BUSY_TIMEOUT_RATE,
  DEFAULT_MIN_N,
  DEFAULT_WINDOW_MS,
} from "./harness-health.js";

const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);

const claimed = (taskId, agent, { attempt = 1, at = NOW - 60_000 } = {}) => ({
  taskId, attempt, kind: "task.claimed", detail: { agent, role: "tide-implementer" }, at,
});
// roundReason = 第一轮 reason（真源）；extraRounds 用于证「只读 rounds[0]」。
const settled = (taskId, roundReason, { attempt = 1, at = NOW - 1_000, extraRounds = [], harness = null } = {}) => ({
  taskId, attempt, kind: "task.settled", at,
  detail: {
    reason: "incomplete", target: "ready",
    ...(harness ? { harness } : {}),
    evidenceRef: {
      rounds: [
        { round: 1, verdict: roundReason === "deliverable_observed" ? "converged" : "not_converged", reason: roundReason },
        ...extraRounds,
      ],
      ...(roundReason === "turn_timeout" ? { turnOutcome: "turn_timeout" } : {}),
    },
  },
});
const legacySettled = (taskId, { attempt = 1, at = NOW - 1_000 } = {}) => ({
  taskId, attempt, kind: "task.settled", at, detail: { reason: "ok", target: "ready" },
});

// 一批真形状事件：doubao 8 个 settle（4 timeout、2 opening、2 ok），claude 2 个 ok。
const realBatch = () => [
  ...Array.from({ length: 4 }, (_, i) => [claimed(`d-t${i}`, "backlog-doubao"), settled(`d-t${i}`, "turn_timeout")]).flat(),
  ...Array.from({ length: 2 }, (_, i) => [claimed(`d-o${i}`, "backlog-doubao"), settled(`d-o${i}`, "opening_only_no_deliverable")]).flat(),
  ...Array.from({ length: 2 }, (_, i) => [claimed(`d-k${i}`, "backlog-doubao"), settled(`d-k${i}`, "deliverable_observed")]).flat(),
  ...Array.from({ length: 2 }, (_, i) => [claimed(`c-k${i}`, "backlog-claude"), settled(`c-k${i}`, "deliverable_observed")]).flat(),
];

// env 隔离：每个吃 env 的判据前后都还原，防止测试之间互相污染。
const withEnv = (value, fn) => {
  const prev = process.env.TIDE_BUSY_TIMEOUT_RATE;
  if (value === undefined) delete process.env.TIDE_BUSY_TIMEOUT_RATE;
  else process.env.TIDE_BUSY_TIMEOUT_RATE = value;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.TIDE_BUSY_TIMEOUT_RATE;
    else process.env.TIDE_BUSY_TIMEOUT_RATE = prev;
  }
};

test("harnessHealthOf：按 claimed.detail.agent 归属，rounds[0].reason 分 timeout/opening", () => {
  const health = harnessHealthOf(realBatch(), { now: NOW });
  assert.deepEqual(Object.keys(health), ["claude", "doubao"]);
  const d = health.doubao;
  assert.equal(d.n, 8, "n = 该 harness 窗口内 settle 数");
  assert.equal(d.timeout, 4);
  assert.equal(d.opening, 2);
  assert.ok(Math.abs(d.timeoutRate - 0.5) < 1e-9);
  assert.ok(Math.abs(d.openingRate - 0.25) < 1e-9);
  assert.equal(health.claude.n, 2);
  assert.equal(health.claude.timeoutRate, 0, "ok 回合不抬高 timeoutRate");
});

test("harnessHealthOf：窗口外 settle 不计入（30min 默认窗口）", () => {
  const events = [
    claimed("old", "backlog-doubao", { at: NOW - DEFAULT_WINDOW_MS - 60_000 }),
    settled("old", "turn_timeout", { at: NOW - DEFAULT_WINDOW_MS - 1 }),
    claimed("new", "backlog-doubao"),
    settled("new", "deliverable_observed"),
  ];
  const health = harnessHealthOf(events, { now: NOW });
  assert.equal(health.doubao.n, 1, "窗口只收近 30min 的 settle");
  assert.equal(health.doubao.timeout, 0, "窗口外的 timeout 不得混进来");
});

test("harnessHealthOf：只读 rounds[0]——后续轮 timeout 不改变峰时归因", () => {
  const events = [
    claimed("t1", "backlog-doubao"),
    settled("t1", "deliverable_observed", { extraRounds: [{ round: 2, verdict: "not_converged", reason: "turn_timeout" }] }),
  ];
  const health = harnessHealthOf(events, { now: NOW });
  assert.equal(health.doubao.timeout, 0, "第一轮就出了活，后续轮超时不是排队归因");
  assert.equal(health.doubao.n, 1);
});

test("harnessHealthOf：attempt 精确归属；无 attempt 退回最新 claim；无 claim 丢弃不猜", () => {
  const events = [
    claimed("t1", "backlog-claude", { attempt: 1 }),
    claimed("t1", "backlog-doubao", { attempt: 2, at: NOW - 30_000 }),
    settled("t1", "turn_timeout", { attempt: 2 }),          // 精确命中 doubao
    claimed("t2", "backlog-claude"),                         // t2 无 attempt 的 settle → 最新 claim
    settled("t2", "turn_timeout", { attempt: null }),
    settled("orphan", "turn_timeout"),                       // 无 claim → 丢弃
  ];
  const health = harnessHealthOf(events, { now: NOW });
  assert.equal(health.doubao.n, 1);
  assert.equal(health.doubao.timeout, 1, "attempt=2 的 settle 归 doubao 不是 claude");
  assert.equal(health.claude.n, 1, "无 attempt 退回最新 claim");
  assert.equal(health.claude.timeout, 1);
  const total = Object.values(health).reduce((s, h) => s + h.n, 0);
  assert.equal(total, 2, "不可归属的 settle 不得进任何 harness 的分母");
});

test("harnessHealthOf：settle 自带 detail.harness 优先于 claim 归属；裸 agent 名与 backlog- 前缀同桶", () => {
  // 换手后的 settle 由已归属的调用方写 detail.harness——不得回头按 claim 记给旧 harness。
  const escalated = [claimed("t1", "backlog-doubao"), settled("t1", "turn_timeout", { harness: "claude" })];
  const h1 = harnessHealthOf(escalated, { now: NOW });
  assert.equal(h1.claude?.n, 1, "settle 已归属 claude 时不得按 claim 记到 doubao");
  assert.equal(h1.claude.timeout, 1);
  assert.equal(h1.doubao, undefined);
  // launcher 两种拼写（裸名 / backlog- 前缀）归同一个 harness 桶。
  const mixed = [
    claimed("b1", "doubao"),
    settled("b1", "deliverable_observed"),
    claimed("b2", "backlog-doubao"),
    settled("b2", "turn_timeout"),
  ];
  const h2 = harnessHealthOf(mixed, { now: NOW });
  assert.equal(h2.doubao.n, 2, "两种拼写必须同桶，否则率的分母被拆成两半");
  assert.equal(h2.doubao.timeout, 1);
});

test("harnessHealthOf：老形状 settle（无 evidenceRef.rounds）计入 n 但不计 timeout/opening", () => {
  const events = [claimed("t1", "backlog-doubao"), legacySettled("t1")];
  const health = harnessHealthOf(events, { now: NOW });
  assert.equal(health.doubao.n, 1);
  assert.equal(health.doubao.timeoutRate, 0);
});

test("harnessHealthOf：空输入 → 空读数（不抛、不造 harness）", () => {
  assert.deepEqual(harnessHealthOf([], { now: NOW }), {});
  assert.deepEqual(harnessHealthOf(undefined, { now: NOW }), {});
});

test("preferHarness：真形状——doubao 8 settle timeoutRate 50% ≥ 40% → claude 提到首位", () => {
  const health = harnessHealthOf(realBatch(), { now: NOW });
  assert.deepEqual(preferHarness(["doubao", "claude"], health, { busyTimeoutRate: 0.4 }), ["claude", "doubao"]);
  assert.deepEqual(preferHarness(["claude", "doubao"], health, { busyTimeoutRate: 0.4 }), ["claude", "doubao"], "已首选 claude 时原样返回");
});

test("preferHarness 负例：n<minN 不偏置（数据不足不瞎猜）", () => {
  const events = [
    ...Array.from({ length: 3 }, (_, i) => [claimed(`t${i}`, "backlog-doubao"), settled(`t${i}`, "turn_timeout")]).flat(),
  ];
  const health = harnessHealthOf(events, { now: NOW });
  assert.equal(health.doubao.n, 3);
  assert.ok(health.doubao.timeoutRate >= 0.4, "率本身过线，被判住的是样本量");
  assert.deepEqual(preferHarness(["doubao", "claude"], health, { busyTimeoutRate: 0.4, minN: DEFAULT_MIN_N }), ["doubao", "claude"]);
});

test("preferHarness 负例：率不到阈值不偏置", () => {
  // 8 settle 里 2 条 timeout（25% < 40%），其余 opening——opening 不是排队证据。
  const events = [
    ...Array.from({ length: 2 }, (_, i) => [claimed(`x${i}`, "backlog-doubao"), settled(`x${i}`, "turn_timeout")]).flat(),
    ...Array.from({ length: 6 }, (_, i) => [claimed(`y${i}`, "backlog-doubao"), settled(`y${i}`, "opening_only_no_deliverable")]).flat(),
  ];
  const health = harnessHealthOf(events, { now: NOW });
  assert.ok(health.doubao.timeoutRate < 0.4);
  assert.ok(health.doubao.openingRate > 0.4, "openingRate 高也不得冒充忙");
  assert.deepEqual(preferHarness(["doubao", "claude"], health, { busyTimeoutRate: 0.4 }), ["doubao", "claude"]);
});

test("preferHarness 负例：空数据 / 空序 原序；两家序主力忙时偏到下一位（不依赖字面量）", () => {
  assert.deepEqual(preferHarness(["doubao", "claude"], {}, {}), ["doubao", "claude"]);
  assert.deepEqual(preferHarness([], harnessHealthOf(realBatch(), { now: NOW }), {}), []);
  // multi-harness：主力 doubao 忙 → 偏到序里的下一位（这里是 qwen，非 claude 也成立）。
  assert.deepEqual(preferHarness(["doubao", "qwen"], harnessHealthOf(realBatch(), { now: NOW }), { busyTimeoutRate: 0.4 }), ["qwen", "doubao"]);
});

test("preferHarness：不改输入数组", () => {
  const order = ["doubao", "claude"];
  const health = harnessHealthOf(realBatch(), { now: NOW });
  preferHarness(order, health, { busyTimeoutRate: 0.4 });
  assert.deepEqual(order, ["doubao", "claude"]);
});

test("默认阈值钉在 40%：无 env 无显式阈值时 50% 触发、20% 不触发（防默认值静默漂移）", () => {
  withEnv(undefined, () => {
    // timeoutRate 0.5：高于默认 0.4 → 触发；默认若静默漂到 ≥0.5，这条先红。
    const high = harnessHealthOf(
      [...Array.from({ length: 5 }, (_, i) => [claimed(`m${i}`, "backlog-doubao"), settled(`m${i}`, i < 2 ? "turn_timeout" : "deliverable_observed")]).flat()],
      { now: NOW },
    );
    assert.ok(Math.abs(high.doubao.timeoutRate - 0.4) < 1e-9); // 2/5
    assert.deepEqual(preferHarness(["doubao", "claude"], high), ["claude", "doubao"]);
    // timeoutRate 0.2：低于默认 → 原序。
    const low = harnessHealthOf(
      [...Array.from({ length: 5 }, (_, i) => [claimed(`n${i}`, "backlog-doubao"), settled(`n${i}`, i < 1 ? "turn_timeout" : "deliverable_observed")]).flat()],
      { now: NOW },
    );
    assert.deepEqual(preferHarness(["doubao", "claude"], low), ["doubao", "claude"]);
  });
});

test("env 覆盖：TIDE_BUSY_TIMEOUT_RATE 生效；坏值/越界退回默认", () => {
  const health = harnessHealthOf(realBatch(), { now: NOW }); // timeoutRate 0.5
  withEnv("0.6", () => {
    assert.deepEqual(preferHarness(["doubao", "claude"], health), ["doubao", "claude"], "env 抬到 60% → 50% 不触发");
  });
  withEnv("0.3", () => {
    assert.deepEqual(preferHarness(["doubao", "claude"], health), ["claude", "doubao"], "env 降到 30% → 50% 触发");
  });
  withEnv("abc", () => assert.equal(busyTimeoutRateFromEnv(), DEFAULT_BUSY_TIMEOUT_RATE));
  withEnv("1.5", () => assert.equal(busyTimeoutRateFromEnv(), DEFAULT_BUSY_TIMEOUT_RATE, "越界值不放大也不静默成 0"));
  withEnv(undefined, () => assert.equal(busyTimeoutRateFromEnv(), DEFAULT_BUSY_TIMEOUT_RATE, "未设置 → 默认 40%"));
});

// ── 接线判据（1.2 dispatch-uses-health-and-fast-escalate）────────────────────
// 这些函数住在 scripts/tide-run-backlog.mjs（已导出），测试从这里动态 import。
// (a) biasHarnessOnBusy 忙时反转 tiered 回落路径吃 health
// (b) escalateOnTimeoutEnabled + timeoutBurnEscalationOf 单次 burn 即换手
// (c) 无证据时派发字节等价

const { biasHarnessOnBusy, escalateOnTimeoutEnabled, timeoutBurnEscalationOf } = await import("../scripts/tide-run-backlog.mjs");

const laneHealth = (lane = "doubao-cdp") => harnessHealthOf(
  [...Array.from({ length: 5 }, (_, i) => [claimed(`lane-${i}`, `backlog-${lane}`), settled(`lane-${i}`, i < 2 ? "turn_timeout" : "deliverable_observed")]).flat()],
  { now: NOW },
);

test("(a) biasHarnessOnBusy：忙时 doubao-cdp tiered 回落被反转到阶梯下一家 doubao-acp(busy-bias)", () => {
  const health = laneHealth(); // doubao-cdp timeoutRate 2/5 = 40% ≥ 40%
  const tieredBase = { harness: "doubao-cdp", via: "tiered" };
  assert.deepEqual(biasHarnessOnBusy(tieredBase, health, { busyTimeoutRate: 0.4 }),
    { harness: "doubao-acp", via: "busy-bias" },
    "doubao-cdp 忙且 tiered 回落 → 阶梯下一家 doubao-acp via busy-bias");
});

test("(a) biasHarnessOnBusy 负例：非 tiered / 非 doubao / 原序 / 空 health → 原样", () => {
  const busyHealth = harnessHealthOf(realBatch(), { now: NOW });
  // declared 不偏置（人的意图不动）
  assert.deepEqual(biasHarnessOnBusy({ harness: "doubao", via: "declared" }, busyHealth, { busyTimeoutRate: 0.4 }),
    { harness: "doubao", via: "declared" }, "declared 路径不吃 busy 偏置");
  // 已 tiered 到 claude，无事可偏
  assert.deepEqual(biasHarnessOnBusy({ harness: "claude", via: "tiered" }, busyHealth, { busyTimeoutRate: 0.4 }),
    { harness: "claude", via: "tiered" }, "/claude 就绪时不偏置");
  // 数据不足 → 原序
  const thinHealth = harnessHealthOf([
    ...Array.from({ length: 2 }, (_, i) => [claimed(`t${i}`, "backlog-doubao"), settled(`t${i}`, "turn_timeout")]).flat(),
  ], { now: NOW });
  assert.deepEqual(biasHarnessOnBusy({ harness: "doubao", via: "tiered" }, thinHealth, { busyTimeoutRate: 0.4 }),
    { harness: "doubao", via: "tiered" }, "n<5 数据不足 → 原序（不瞎猜）");
});

test("(a2) biasHarnessOnBusy：rolePref 指定的 doubao-cdp 忙时也偏置（保满载，2026-12-16）", () => {
  const busyHealth = laneHealth(); // doubao-cdp timeoutRate 40% ≥ 40%
  // 岗位偏好落到主力车道：不再享受「忙也硬跑」——正因它是主档，峰时失败会压垮满载
  assert.deepEqual(biasHarnessOnBusy({ harness: "doubao-cdp", via: "role" }, busyHealth, { busyTimeoutRate: 0.4 }),
    { harness: "doubao-acp", via: "busy-bias" }, "role → doubao-cdp 忙时偏到阶梯下一家 doubao-acp");
  // 空闲时 role 原样
  const idleHealth = harnessHealthOf([], { now: NOW });
  assert.deepEqual(biasHarnessOnBusy({ harness: "doubao-cdp", via: "role" }, idleHealth, { busyTimeoutRate: 0.4 }),
    { harness: "doubao-cdp", via: "role" }, "空闲 → role 原样");
  // declared 仍是人的逐卡明示：忙也不动（负例）
  assert.deepEqual(biasHarnessOnBusy({ harness: "doubao-cdp", via: "declared" }, busyHealth, { busyTimeoutRate: 0.4 }),
    { harness: "doubao-cdp", via: "declared" }, "declared 不吃偏置");
});

test("(c) biasHarnessOnBusy：无证据（null/空/不是 doubao 桶）→ 字节等价", () => {
  const base = { harness: "doubao", via: "tiered" };
  assert.deepEqual(biasHarnessOnBusy(base, null, {}), base, "health=null → 原样");
  assert.deepEqual(biasHarnessOnBusy(base, {}, {}), base, "health={} → 原样");
  assert.deepEqual(biasHarnessOnBusy(base, { doubao: { n: 0, timeoutRate: null, openingRate: null } }, {}), base, "n=0 → 原样");
});

test("(b) escalateOnTimeoutEnabled：缺省开；TIDE_ESCALATE_ON_TIMEOUT=0|off|false|no → 关", () => {
  assert.equal(escalateOnTimeoutEnabled({}), true, "缺省 = 单次 burn 即换手");
  assert.equal(escalateOnTimeoutEnabled({ TIDE_ESCALATE_ON_TIMEOUT: "0" }), false, "0 → 回滚二连语义");
  assert.equal(escalateOnTimeoutEnabled({ TIDE_ESCALATE_ON_TIMEOUT: "off" }), false, "off → 回滚");
  assert.equal(escalateOnTimeoutEnabled({ TIDE_ESCALATE_ON_TIMEOUT: "false" }), false, "false → 回滚");
  assert.equal(escalateOnTimeoutEnabled({ TIDE_ESCALATE_ON_TIMEOUT: "no" }), false, "no → 回滚");
  assert.equal(escalateOnTimeoutEnabled({ TIDE_ESCALATE_ON_TIMEOUT: "1" }), true, "1 → 开");
  assert.equal(escalateOnTimeoutEnabled({ TIDE_ESCALATE_ON_TIMEOUT: "true" }), true, "true → 开");
});

test("(b) timeoutBurnEscalationOf：末轮 turn_timeout 且零进度 → 换手事件（阶梯下一家）", () => {
  const events = [
    { kind: "task.settled", detail: { evidenceRef: { rounds: [{ round: 1, reason: "turn_timeout" }] } } },
  ];
  const result = timeoutBurnEscalationOf({ taskId: "bl-test-1.1", events, baseHarness: "doubao-cdp" });
  assert.ok(result, "末轮 turn_timeout → 非空（该换）");
  assert.equal(result.event.detail.reason, "turn_timeout", "事件 reason = turn_timeout");
  assert.equal(result.event.detail.from, "doubao-cdp", "from = doubao-cdp");
  assert.equal(result.event.detail.to, "doubao-acp", "to = 阶梯下一家 doubao-acp");
});

test("(b) timeoutBurnEscalationOf 负例：末轮非 turn_timeout / baseHarness=claude-acp / 无事件 → null", () => {
  // 末轮是 deliverable_observed → 不该换
  const okEvents = [
    { kind: "task.settled", detail: { evidenceRef: { rounds: [{ round: 1, reason: "deliverable_observed" }] } } },
  ];
  assert.equal(timeoutBurnEscalationOf({ taskId: "bl-ok", events: okEvents, baseHarness: "doubao-cdp" }), null,
    "末轮出了活 → 不换");
  // 末轮是 opening_only → 不该单次换（走二连 escalationFor）
  const openingEvents = [
    { kind: "task.settled", detail: { evidenceRef: { rounds: [{ round: 1, reason: "opening_only_no_deliverable" }] } } },
  ];
  assert.equal(timeoutBurnEscalationOf({ taskId: "bl-open", events: openingEvents, baseHarness: "doubao-cdp" }), null,
    "opening_only 不走单次换手（走二连）");
  // baseHarness 已是阶梯终点 claude-acp → 无事可换
  const timeoutEvents = [
    { kind: "task.settled", detail: { evidenceRef: { rounds: [{ round: 1, reason: "turn_timeout" }] } } },
  ];
  assert.equal(timeoutBurnEscalationOf({ taskId: "bl-c", events: timeoutEvents, baseHarness: "claude-acp" }), null,
    "baseHarness=claude-acp → 无需换");
  // 空事件
  assert.equal(timeoutBurnEscalationOf({ taskId: "bl-empty", events: [], baseHarness: "doubao-cdp" }), null,
    "无事件 → 不换");
});
