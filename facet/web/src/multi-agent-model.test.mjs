// 多智能体网格投影的验收（openspec: facet-multi-agent-surface 1.1，grid-model-pure）。
//
// 判据由执行给出，而不是靠眼看：
//   · 三个活会话 → 三张卡，字段齐（agent/harness/角色/卡 id/工具/时长/最近一行）。
//   · 空输入（无 lane / null）→ []，视图层据此出空态文案。
//   · 终态会话（done/failed/cancelled/…）不成卡；alive=false 即使状态未终态也不成卡。
//   · 负例：同一 task 两段会话 → 两张卡，不静默合并（接力视图是另一层）。
//   · 事件夹具照抄本机真实 session.v4.jsonl 的形状（{type,seq,time,data}），
//     tool/call 已见、tool/result 未到 → currentTool=该工具；结算后 → null。
//
// Run: node --test facet/web/src/multi-agent-model.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { sessionsToAgentCards, TERMINAL_SESSION_STATUSES, isTerminalSessionStatus } = await import("./multi-agent-model.ts");

const T0 = 1797000000000;
const ev = (type, seq, data, dt = 0) => ({ type, seq, time: T0 + dt, data });

/** 一段真实形状的会话事件流：turn 开场 + 一次 bash 调用（未结算/已结算由参数控制）。 */
function sessionEvents({ callId = "call-1", tool = "bash", args = '{"command":"node --test"}', settle = false, assistantText = null } = {}) {
  const events = [
    ev("turn/start", 1, { turn: 1 }),
    ev("step/start", 2, { turn: 1, step: 1 }),
    ev("user/message", 3, { content: [{ type: "text", text: "干活" }], source: { kind: "user" }, role: "user", id: "u1" }, 10),
  ];
  if (assistantText) {
    events.push({
      type: "assistant/message",
      seq: 4,
      time: T0 + 1500,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "assistant",
          id: "msg-1",
          content: [{ type: "text", text: assistantText }],
          source: { kind: "model", provider: "deepseek-official", model: "deepseek-v4-pro" },
        },
        stream: [],
      },
    });
  }
  events.push(ev("tool/call", 5, { turn: 1, step: 1, callId, name: tool, arguments: args }, 2000));
  if (settle) {
    events.push(
      ev(
        "tool/result",
        6,
        {
          turn: 1,
          step: 1,
          message: {
            role: "tool",
            id: "r1",
            content: [{ type: "text", text: "tests passed" }],
            source: { kind: "tool", callId },
            toolCallId: callId,
          },
        },
        2600,
      ),
    );
  }
  return events;
}

test("三个活会话 → 三张卡，字段齐（agent/harness/角色/卡 id/工具/时长/最近一行）", () => {
  const lanes = [
    {
      sessionId: "fac-aaa",
      taskId: "bl-chip--1.1",
      changeId: "chip",
      agent: "tide-implementer",
      harness: "claude",
      role: "implementer",
      status: "running",
      alive: true,
      startedAt: T0 + 1000,
    },
    {
      sessionId: "fac-bbb",
      taskId: "bl-chip--1.2",
      changeId: "chip",
      agent: "tide-reviewer",
      harness: "doubao",
      role: "reviewer",
      status: "running",
      alive: true,
      startedAt: T0 + 4000,
    },
    {
      sessionId: "fac-ccc",
      taskId: "bl-chip--1.3",
      changeId: "chip",
      agent: "tide-verifier",
      harness: "claude",
      role: "verifier",
      status: "running",
      alive: true,
      startedAt: T0,
    },
  ];
  const sessionEventsById = {
    "fac-aaa": sessionEvents({ assistantText: "先跑测试。" }),
    "fac-bbb": sessionEvents({ callId: "call-b", settle: true, assistantText: "看完了，没问题。" }),
    "fac-ccc": sessionEvents({ callId: "call-c", tool: "grep", args: '{"pattern":"TODO"}' }),
  };

  const cards = sessionsToAgentCards(lanes, sessionEventsById, { now: T0 + 61_000 });
  assert.equal(cards.length, 3);
  assert.deepEqual(
    cards.map((c) => c.sessionId),
    ["fac-aaa", "fac-bbb", "fac-ccc"],
    "卡序 = 服务端 lane 序，投影不重排",
  );

  const [first, second, third] = cards;
  assert.equal(first.agent, "tide-implementer");
  assert.equal(first.harness, "claude");
  assert.equal(first.role, "implementer");
  assert.equal(first.taskId, "bl-chip--1.1");
  assert.equal(first.changeId, "chip", "changeId 照 lane 透传（不是硬编码空值）");
  assert.equal(first.currentTool, "bash", "tool/call 未结算 → 当前工具是它");
  assert.equal(first.elapsedMs, 60_000);
  assert.equal(first.lastLine, "先跑测试。", "助手文本是最近一行");

  assert.equal(second.currentTool, null, "tool/result 已到 → 没有在飞的工具");
  assert.equal(second.elapsedMs, 57_000);
  assert.equal(second.lastLine, "看完了，没问题。");

  assert.equal(third.currentTool, "grep");
  // 卡没有显式起跑时间 → 取会话事件流里第一条带 time 的事件。
  assert.equal(third.elapsedMs, 61_000);
  assert.equal(third.lastLine, "grep", "无助手文本、工具未结算时回落到工具名");
});

test("空输入 → []（视图层据此出「没有在跑的会话」空态）", () => {
  assert.deepEqual(sessionsToAgentCards([], {}), []);
  assert.deepEqual(sessionsToAgentCards(null, {}), []);
  assert.deepEqual(sessionsToAgentCards(undefined, undefined), []);
});

test("终态会话不成卡；alive=false 也不成卡；非终态未知状态照常成卡", () => {
  for (const status of TERMINAL_SESSION_STATUSES) {
    const cards = sessionsToAgentCards(
      [{ sessionId: `fac-${status}`, taskId: "t", agent: "a", harness: "h", role: "r", status }],
      {},
    );
    assert.deepEqual(cards, [], `status=${status} 必须不成卡`);
  }
  const dead = sessionsToAgentCards(
    [{ sessionId: "fac-dead", taskId: "t", status: "running", alive: false }],
    {},
  );
  assert.deepEqual(dead, [], "alive=false 即使状态 running 也不成卡");
  const odd = sessionsToAgentCards([{ sessionId: "fac-odd", taskId: "t", status: "mystery" }], {});
  assert.equal(odd.length, 1, "未知状态不静默消失（可见性优先）");
  const noId = sessionsToAgentCards([{ sessionId: "  ", taskId: "t", status: "running" }], {});
  assert.deepEqual(noId, [], "没有会话身份不成卡");
});

test("终态判定按语义认（trim + 大小写不敏感），大写活状态照常成卡", () => {
  // 服务端 status 若带空白或首字母大写（"Done"/" FAILED "），按拼写比会漏掉终态，
  // 把已结束会话混进网格当活会话——这是可见性方向的真 bug（明确的终态才排除）。
  assert.ok(isTerminalSessionStatus(" Done "));
  assert.ok(isTerminalSessionStatus("FAILED"));
  assert.equal(
    sessionsToAgentCards([{ sessionId: "fac-a", taskId: "t", status: " Done " }], {}).length,
    0,
    "带空白的终态不成卡",
  );
  assert.equal(
    sessionsToAgentCards([{ sessionId: "fac-b", taskId: "t", status: " running " }], {}).length,
    1,
    "大写/带空白的活状态照常成卡（只排除明确的终态）",
  );
});

test("负例：同一 task 两段会话 → 两张卡，不静默合并", () => {
  // escalation / rework 让一张卡换过会话；接力时间线是另一层（1.3），网格必须各占一格，
  // 否则「谁在跑」会被合成一格，另一段会话从这里消失。
  const lanes = [
    { sessionId: "fac-first", taskId: "bl-chip--2.1", agent: "tide-implementer", harness: "doubao", role: "implementer", status: "running", startedAt: T0 },
    { sessionId: "fac-second", taskId: "bl-chip--2.1", agent: "tide-implementer", harness: "claude", role: "implementer", status: "running", startedAt: T0 + 5000 },
  ];
  const cards = sessionsToAgentCards(lanes, {}, { now: T0 + 10_000 });
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((c) => c.sessionId), ["fac-first", "fac-second"]);
  assert.deepEqual(cards.map((c) => c.harness), ["doubao", "claude"]);
  assert.ok(
    cards.every((c) => c.taskId === "bl-chip--2.1"),
    "两张卡指着同一张工作卡——合并与否由视图层决定，模型层不替它决定",
  );
});

test("时长与最近一行在未知时是 null，不拿 0/空串冒充事实", () => {
  const cards = sessionsToAgentCards([{ sessionId: "fac-bare", status: "running" }], {});
  assert.equal(cards.length, 1);
  assert.equal(cards[0].elapsedMs, null, "起跑时间不可读 → null");
  assert.equal(cards[0].lastLine, null, "没有输出 → null，不是 ''");
  assert.equal(cards[0].currentTool, null);
  // 每个可选字段的缺省都必须是 null，不能漏 undefined（卡接口签名是 string | null，
  // 视图/序列化按 null 判断；deepEqual 的 undefined-vs-null 缺口在这几个字段上原先是敞的）。
  assert.equal(cards[0].agent, null);
  assert.equal(cards[0].harness, null);
  assert.equal(cards[0].role, null);
  assert.equal(cards[0].taskId, null);
  assert.equal(cards[0].changeId, null);
});

test("最近一行回落链：结算工具 → resultSummary；错误块 → 错误消息（无助手文本时）", () => {
  // 助手文本缺位时卡片不能沉默：结算的工具给出结果摘要；会话死在错误上时
  // 网格必须让人看见「它死于什么」，而不是一张空白卡。
  const settled = sessionsToAgentCards(
    [{ sessionId: "fac-settled", taskId: "t", status: "running" }],
    { "fac-settled": sessionEvents({ settle: true }) },
  );
  assert.equal(settled[0].lastLine, "tests passed", "tool/result 的正文是最近一行回落");
  assert.equal(settled[0].currentTool, null, "结算后无在飞工具");

  const errored = sessionsToAgentCards(
    [{ sessionId: "fac-errored", taskId: "t", status: "running" }],
    {
      "fac-errored": [
        ev("turn/start", 1, { turn: 1 }),
        ev("user/message", 2, { content: [{ type: "text", text: "干活" }], source: { kind: "user" }, role: "user", id: "u1" }, 10),
        ev("turn/end", 3, { turn: 1, reason: { kind: "error", error: { message: "provider 502" } } }, 3000),
      ],
    },
  );
  assert.equal(errored.length, 1);
  assert.equal(errored[0].lastLine, "provider 502", "错误块的消息是最近一行（可见性优先于沉默）");
});

test("startedAt 读 ISO 字符串；起跑时间在未来时 elapsedMs 钳到 0（时钟偏差不冒负时长）", () => {
  const iso = sessionsToAgentCards(
    [{ sessionId: "fac-iso", taskId: "t", status: "running", startedAt: new Date(T0).toISOString() }],
    {},
    { now: T0 + 5000 },
  );
  assert.equal(iso[0].elapsedMs, 5000, "ISO 字符串起跑时间照常折算");

  const skewed = sessionsToAgentCards(
    [{ sessionId: "fac-skew", taskId: "t", status: "running", startedAt: T0 + 9999 }],
    {},
    { now: T0 + 1000 },
  );
  assert.equal(skewed[0].elapsedMs, 0, "startedAt 在未来 → 0，不是负数");
});

test("超长最近一行：折掉空白并截断到 120（不把整段输出塞进卡）", () => {
  const long = "第一步 " + "很长的输出".repeat(40); // 200+ 字符、夹空白
  const cards = sessionsToAgentCards(
    [{ sessionId: "fac-long", taskId: "t", status: "running" }],
    { "fac-long": sessionEvents({ assistantText: long }) },
  );
  assert.equal(cards[0].lastLine.length, 120, "截到 LINE_MAX=120");
  assert.ok(cards[0].lastLine.endsWith("…"), "截断以 … 收尾");
  assert.ok(!cards[0].lastLine.includes("\n"), "单行化折掉换行");
});

test("startedAt 为 0/负数/不可读字符串 → 按不可读处理，回落事件流时间（不冒充起跑时间）", () => {
  // epochOf 的契约是「读不出来就是 null，不猜」：0 与负数不是合法 epoch ms，
  // 字符串非数字也读不出来。守卫若被拆掉（0/负数被当真起跑点），卡会冒出
  // 五十多年的假时长——这条负例就是为它钉的。
  const fallback = (startedAt) =>
    sessionsToAgentCards(
      [{ sessionId: "fac-badts", taskId: "t", status: "running", startedAt }],
      { "fac-badts": [ev("turn/start", 1, { turn: 1 }, 2000)] },
      { now: T0 + 5000 },
    )[0];
  assert.equal(fallback(0).elapsedMs, 3000, "startedAt=0 不可读 → 回落事件流第一条 time");
  assert.equal(fallback(-100).elapsedMs, 3000, "负数 startedAt 不可读 → 同样回落");
  assert.equal(fallback("abc").elapsedMs, 3000, "非数字字符串 → 同样回落");

  const none = sessionsToAgentCards(
    [{ sessionId: "fac-nots", taskId: "t", status: "running", startedAt: "abc" }],
    {},
    { now: T0 + 5000 },
  );
  assert.equal(none[0].elapsedMs, null, "不可读且事件流无时间 → null，不是 0");
});

test("数字字符串 startedAt 照常折算；事件流里不存在的会话被忽略", () => {
  // lane.startedAt 可能是数字字符串（后端序列化），epochOf 应照常折算。
  const numStr = sessionsToAgentCards(
    [{ sessionId: "fac-numstr", taskId: "t", status: "running", startedAt: String(T0) }],
    {},
    { now: T0 + 3000 },
  );
  assert.equal(numStr[0].elapsedMs, 3000, "数字字符串起跑时间照常折算");

  // sessionEvents 里有多余的会话（不在 lanes 里），不应产生额外卡。
  const withOrphanEvents = sessionsToAgentCards(
    [{ sessionId: "fac-real", taskId: "t", status: "running", startedAt: T0 }],
    {
      "fac-real": sessionEvents({ assistantText: "在跑" }),
      "fac-orphan": sessionEvents({ assistantText: "不该出现" }),
    },
    { now: T0 + 5000 },
  );
  assert.equal(withOrphanEvents.length, 1, "只在 lanes 里的会话才成卡");
  assert.equal(withOrphanEvents[0].lastLine, "在跑");
});
