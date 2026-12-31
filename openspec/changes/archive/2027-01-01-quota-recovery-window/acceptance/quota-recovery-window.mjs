// Acceptance for quota-recovery-window: 额度打满不能和真失败长得一样。
//
// 背景（真实账本）：xinru3 的 ACP 卡 `win-xinru3-acp-smoke-2` 在 seq 1951 记录
// `outcome=fail, executor=harness`，output 是"近 7 天免费额度已用完，预计1月5日 04:53 恢复"。
// 修复前：卡就是 predicate_failed，nextAt=null（一次性卡永久判死），没有任何"什么时候会好"
// 的信息。运营无法区分"等 1/5 自己好"和"这里真坏了"。
//
// 本脚本用同一段真实文本驱动内核，断言：
//   1. 一次性卡：failureRetryAt 解析到真实恢复时刻，并按它重排一次（quota_rearm）；
//   2. 循环卡：下一次不早于恢复时刻（quota_backoff），冷却期不空转；
//   3. 真失败（session 直接抛错）：不写 failureRetryAt，不重排（one_shot）；
//   4. parseQuotaResetAt 对绝对时间/月日时钟都能读，超出 7 天窗口的一律不认。
import assert from "node:assert/strict";

const root = new URL("../../../../../", import.meta.url);
const { createWorkStore } = await import(new URL("packages/facet-kernel/src/work-store.js", root));
const { createWorkEngine, createSessionHarnessExecutor, parseQuotaResetAt } = await import(
  new URL("packages/facet-kernel/src/work.js", root)
);

// 真实账本里的原文（截断到与恢复时间相关的部分）。
const REAL_QUOTA_TEXT =
  "近 7 天免费额度已用完，预计1月5日 04:53 恢复。开通订阅畅享更多额度。[开通豆包订阅](https://www.doubao.com/member/subscription?custom_tracing_extra=%7B%22wall_scenario%3Dfree_wait_quota_reset%7Cwindow_limit_type%3D7d%22%7D)";

const T0 = Date.parse("2026-12-31T00:10:00.000+08:00");
// 账本里那句"预计1月5日 04:53 恢复"是在 2026-12-31 说的，最近的未来时刻是 2027-01-05 04:53。
const EXPECTED_RESET = new Date(2027, 0, 5, 4, 53, 0, 0).getTime();

// ── 4. 解析器本身 ───────────────────────────────────────────────────────────
assert.equal(parseQuotaResetAt(REAL_QUOTA_TEXT, { nowMs: T0 }), new Date(EXPECTED_RESET).toISOString(),
  "月日时钟应解析成本地最近一次 2027-01-05 04:53");
assert.equal(parseQuotaResetAt("quota exceeded, resume at 2027-01-02T09:30", { nowMs: T0 }),
  new Date(2027, 0, 2, 9, 30, 0, 0).toISOString(), "绝对时间也要读得出来");
assert.equal(parseQuotaResetAt(REAL_QUOTA_TEXT, { nowMs: T0, maxAheadMs: 2 * 86_400_000 }), null,
  "超出窗口的恢复时间不认（避免把错年份当补救）");
assert.equal(parseQuotaResetAt("just failed, no ETA here", { nowMs: T0 }), null, "没有恢复时间就返回 null，不猜");

// ── 1/2/3：引擎结算 ────────────────────────────────────────────────────────
// store 只暴露 append/getTask，没有"列事件"的读面；这里包一层 append 收集 settlement.reason。
function trackedStore() {
  const store = createWorkStore({ backend: "memory" });
  const reasons = [];
  const append = store.append.bind(store);
  store.append = (kind, row) => { if (kind === "settlement") reasons.push(row?.reason); return append(kind, row); };
  return { store, reasons };
}
function quotaExecutor(text = REAL_QUOTA_TEXT) {
  return createSessionHarnessExecutor({
    openSession: async () => ({
      async turn() { return { text, stopReason: "end_turn" }; },
      async stop() {},
    }),
  });
}
function throwingExecutor() {
  return createSessionHarnessExecutor({
    openSession: async () => ({
      async turn() { throw new Error("ACP initialize failed: transport reset"); },
      async stop() {},
    }),
  });
}

function baseCard(id, cadence) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    ...(cadence ? { cadence } : {}),
  };
}

// 一次性卡 + 额度文本
{
  const { store, reasons } = trackedStore();
  const engine = createWorkEngine({ store, holder: "h1", executors: [quotaExecutor()] });
  engine.declare(baseCard("one-shot-quota"), { now: T0 });
  await engine.tick(T0);
  const task = store.getTask("one-shot-quota");
  assert.equal(task.state, "pending", "撞额度的一次性卡应按恢复时间重排，而不是永久判死");
  assert.equal(task.lastRunState, "predicate_failed");
  assert.equal(task.failureClass, "quota_exhausted");
  assert.equal(task.failureRetryAt, new Date(EXPECTED_RESET).toISOString(), "卡面要写明什么时候恢复");
  assert.equal(Date.parse(task.nextAt), EXPECTED_RESET, "重排时刻 = 恢复时刻");
  assert.equal(reasons.at(-1), "quota_rearm");
}

// 循环卡 + 额度文本：下一次不早于恢复时刻
{
  const { store, reasons } = trackedStore();
  const engine = createWorkEngine({ store, holder: "h2", executors: [quotaExecutor()] });
  engine.declare(baseCard("recurring-quota", { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() }), { now: T0 });
  // 循环卡要等到下一个窗口才到期，这里按 1 分钟后的时刻驱动一次 tick。
  await engine.tick(T0 + 60_000);
  const task = store.getTask("recurring-quota");
  assert.equal(task.lastRunState, "predicate_failed");
  assert.equal(task.failureRetryAt, new Date(EXPECTED_RESET).toISOString());
  assert.equal(Date.parse(task.nextAt), EXPECTED_RESET, "冷却期里不再每分钟空转");
  assert.equal(reasons.at(-1), "quota_backoff");
}

// 真失败：不写恢复时间、不重排
{
  const { store, reasons } = trackedStore();
  const engine = createWorkEngine({ store, holder: "h3", executors: [throwingExecutor()] });
  engine.declare(baseCard("real-failure"), { now: T0 });
  await engine.tick(T0);
  const task = store.getTask("real-failure");
  assert.equal(task.state, "predicate_failed", "真失败保持终态");
  assert.equal(task.failureRetryAt, null, "真失败不该被当额度冷却");
  assert.equal(task.nextAt, null);
  assert.ok(task.failureClass && task.failureClass !== "quota_exhausted");
  assert.equal(reasons.at(-1), "one_shot");
}

console.log("quota-recovery-window: 4/4 scenarios PASS");
