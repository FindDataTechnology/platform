// 额度提示是软信号：豆包 ACP 报“本月额度已用完”之后，再发一句「继续」它就接着干。
// 所以一次 run 里不能一撞额度就整轮判死——先在同一个会话里续跑，
// 续跑也拿不到有效回合，才交给内核按冷却重排（见 quota-rearm-no-eta 测试）。
//
// 这些用例把「续跑」钉死成可观测的形状：续跑真的发生在同一个 session 上、
// 提示词是继续语义、续跑成功即 committed、续跑耗尽仍是 quota_exhausted 且可重排。
import test from "node:test";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import {
  createWorkEngine,
  createSessionHarnessExecutor,
  QUOTA_CONTINUE_PROMPT,
  QUOTA_REARM_NO_ETA_MS,
} from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-31T05:00:00.000Z");
const MIN = 60_000;
const QUOTA_TEXT = "本月额度已用完，请稍后再试";

function card(id) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "把分镜脚本写完" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 600 },
    allowed_harnesses: [],
  };
}

// 一个会记住自己被开了几次、每回合收到什么的假会话。
function scriptedSession(script, calls) {
  let index = 0;
  return {
    async turn(prompt, options) {
      calls.turns.push({ prompt, options });
      const step = script[Math.min(index, script.length - 1)];
      index += 1;
      if (step instanceof Error) throw step;
      return step;
    },
    async stop() { calls.stops += 1; },
  };
}

test("quota notice mid-run: continue in the same session instead of failing the card", async () => {
  const calls = { turns: [], stops: 0, sessions: 0 };
  const executor = createSessionHarnessExecutor({
    openSession: async () => {
      calls.sessions += 1;
      return scriptedSession([
        { text: QUOTA_TEXT, stopReason: "end_turn" },
        { text: "已写完第二幕，产物落在 output/act2.md", stopReason: "end_turn" },
      ], calls);
    },
  });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "h1", executors: [executor] });
  engine.declare(card("quota-nudge-ok"), { now: T0 });

  const tick = await engine.tick(T0 + MIN);
  assert.equal(tick.settled[0].state, "committed", "续跑成功后整张卡应当提交，而不是判额度失败");

  const task = store.getTask("quota-nudge-ok");
  assert.equal(task.state, "committed");
  assert.equal(task.failureClass ?? null, null, "成功回合不该留下额度失败标记");
  assert.equal(calls.sessions, 1, "续跑必须复用同一个会话，不重新开会话（否则上下文全丢）");
  assert.equal(calls.turns.length, 2);
  assert.equal(calls.turns[0].prompt, "把分镜脚本写完");
  assert.deepEqual(calls.turns[0].options, { taskId: "quota-nudge-ok" }, "首回合沿用旧形状");
  assert.equal(calls.turns[1].prompt, QUOTA_CONTINUE_PROMPT, "续跑回合发的是继续语义，不是原提示词重放");
  assert.deepEqual(calls.turns[1].options, { taskId: "quota-nudge-ok", continuation: true });
  assert.equal(calls.stops, 1);

  const [ev] = store.listRecords("evidence", { taskId: "quota-nudge-ok" });
  assert.equal(ev.evidence.facts.turns, 2, "证据里要能看出这轮跑了两回合");
  assert.equal(ev.evidence.facts.quotaNudges, 1);
});

test("quota notice persists through every nudge: still quota_exhausted, and the kernel re-arms it", async () => {
  const calls = { turns: [], stops: 0, sessions: 0 };
  const executor = createSessionHarnessExecutor({
    openSession: async () => {
      calls.sessions += 1;
      return scriptedSession([{ text: QUOTA_TEXT, stopReason: "end_turn" }], calls);
    },
  });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "h1", executors: [executor] });
  engine.declare(card("quota-nudge-dry"), { now: T0 });

  await engine.tick(T0 + MIN);
  const task = store.getTask("quota-nudge-dry");
  assert.equal(calls.turns.length, 3, "首回合 + 两次续跑");
  assert.equal(task.lastRunState, "predicate_failed");
  assert.equal(task.failureClass, "quota_exhausted");
  assert.equal(task.state, "pending", "没有恢复时刻时走短冷却重排，不永久判死");
  assert.equal(Date.parse(task.nextAt), T0 + MIN + QUOTA_REARM_NO_ETA_MS);

  const [ev] = store.listRecords("evidence", { taskId: "quota-nudge-dry" });
  assert.equal(ev.evidence.facts.quotaNudges, 2);
  assert.equal(ev.evidence.facts.turns, 3);
});

test("quotaNudgeMax: 0 restores the single-turn behaviour", async () => {
  const calls = { turns: [], stops: 0, sessions: 0 };
  const executor = createSessionHarnessExecutor({
    quotaNudgeMax: 0,
    openSession: async () => scriptedSession([{ text: QUOTA_TEXT, stopReason: "end_turn" }], calls),
  });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "h1", executors: [executor] });
  engine.declare(card("quota-nudge-off"), { now: T0 });

  await engine.tick(T0 + MIN);
  assert.equal(calls.turns.length, 1, "关掉续跑就只跑一回合");
  const task = store.getTask("quota-nudge-off");
  assert.equal(task.failureClass, "quota_exhausted");
});

test("a nudge turn that throws does not upgrade the quota verdict into an infra failure", async () => {
  const calls = { turns: [], stops: 0, sessions: 0 };
  const executor = createSessionHarnessExecutor({
    openSession: async () => scriptedSession([
      { text: QUOTA_TEXT, stopReason: "end_turn" },
      new Error("ACP transport reset while continuing"),
    ], calls),
  });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "h1", executors: [executor] });
  engine.declare(card("quota-nudge-throw"), { now: T0 });

  await engine.tick(T0 + MIN);
  const task = store.getTask("quota-nudge-throw");
  assert.equal(task.failureClass, "quota_exhausted", "仍按额度结论处理，不升级成 infra_failed");
  assert.equal(task.state, "pending");
  const [ev] = store.listRecords("evidence", { taskId: "quota-nudge-throw" });
  assert.match(String(ev.evidence.facts.quotaNudgeError), /transport reset/);
});
