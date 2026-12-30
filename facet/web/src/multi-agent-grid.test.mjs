// MultiAgentGrid 的验收（openspec: facet-multi-agent-surface 1.2，grid-renders-and-empty-state）。
//
// 组件判据（模型层测试，不跑浏览器）：函数组件无 hooks、纯 props → 元素树，直接
// 当纯函数调用，断言渲染出来的元素树：
//   · 3 个假会话 → 3 卡且字段齐（agent/harness/角色/卡 id/当前工具/时长/最近一行）。
//   · 空输入（[] / null / undefined）→ 空态文案「没有在跑的会话」而非空白。
//   · 卡点击 → onOpenSession 收到该卡，taskId 正确。
//   · 负例：有卡时不得出现空态文案；终态会话经 grid 渲染后只剩空态（终态不成卡）。
//
// 为什么走 registerHooks：node 不能直接 import .tsx（JSX 不转），本机也没有
// esbuild。node 内建 stripTypeScriptTypes 去类型（组件无 JSX，见其文件头），react
// 以 data: URL 桩替换（范式：test/memory-dashboard.test.mjs；组件体只调
// createElement，桩只负责把调用记成树）。零新增依赖，CI 与本机同口径。
//
// Run: node --test facet/web/src/multi-agent-grid.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";

const REACT_STUB =
  "data:text/javascript," +
  encodeURIComponent(
    "export const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) });",
  );

registerHooks({
  resolve(specifier, context, next) {
    // 只换 react 本体；react/jsx-runtime 组件不 import（无 JSX），不桩。
    if (specifier === "react") return { url: REACT_STUB, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    // 传入的 url 是 file:// 形式；stripTypeScriptTypes 去类型后当 ESM 交给 node。
    if (new URL(url).pathname.endsWith(".tsx")) {
      return {
        format: "module",
        source: stripTypeScriptTypes(readFileSync(new URL(url).pathname, "utf8"), { mode: "strip" }),
        shortCircuit: true,
      };
    }
    return next(url, context);
  },
});

const { MultiAgentGrid, EMPTY_TEXT } = await import("./MultiAgentGrid.tsx");

const T0 = 1797000000000;

/** 深度优先收集元素树里 data-testid 匹配的元素。 */
function findAll(node, testId) {
  const hits = [];
  const walk = (n) => {
    if (n == null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      for (const child of n) walk(child);
      return;
    }
    if (n.props?.["data-testid"] === testId) hits.push(n);
    walk(n.children);
  };
  walk(node);
  return hits;
}

/** 一张卡的字段表（data-field → 渲染值）。 */
function fieldsOf(cardEl) {
  const out = {};
  for (const el of cardEl.children) out[el.props?.["data-field"]] = el.children.join("");
  return out;
}

const lanes = [
  {
    sessionId: "fac-aaa",
    taskId: "bl-chip--1.1",
    changeId: "chip",
    agent: "tide-implementer",
    harness: "claude",
    role: "implementer",
    status: "running",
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
    startedAt: T0,
  },
];

const ev = (type, seq, data, dt = 0) => ({ type, seq, time: T0 + dt, data });

const sessionEvents = {
  "fac-aaa": [
    ev("turn/start", 1, { turn: 1 }),
    ev("tool/call", 2, { turn: 1, step: 1, callId: "c1", name: "bash", arguments: "{}" }, 2000),
    ev(
      "assistant/message",
      3,
      {
        turn: 1,
        step: 1,
        message: { role: "assistant", id: "m1", content: [{ type: "text", text: "先跑测试。" }] },
        stream: [],
      },
      1500,
    ),
  ],
};

test("3 个假会话 → 3 卡且字段齐（agent/harness/角色/卡 id/当前工具/时长/最近一行）", () => {
  const tree = MultiAgentGrid({ lanes, sessionEvents, now: T0 + 61_000 });
  const cards = findAll(tree, "facet-multi-agent-card");
  assert.equal(cards.length, 3);
  assert.deepEqual(
    cards.map((c) => c.props["data-session-id"]),
    ["fac-aaa", "fac-bbb", "fac-ccc"],
  );

  const [first, second, third] = cards.map(fieldsOf);
  assert.equal(first.agent, "tide-implementer");
  assert.equal(first.harness, "claude");
  assert.equal(first.role, "implementer");
  assert.equal(first.taskId, "bl-chip--1.1");
  assert.equal(first.currentTool, "bash", "tool/call 未结算 → 当前工具是它");
  assert.equal(first.elapsed, "60s");
  assert.equal(first.lastLine, "先跑测试。");

  assert.equal(second.agent, "tide-reviewer");
  assert.equal(second.taskId, "bl-chip--1.2");
  assert.equal(second.currentTool, "—", "无事件流 → 未知字段是「—」，不编造");
  assert.equal(third.role, "verifier");
  assert.equal(third.elapsed, "61s");

  // 负例：有卡时不得出现空态文案。
  assert.doesNotMatch(JSON.stringify(tree), /没有在跑的会话/);
});

test("空输入 → 空态文案「没有在跑的会话」而非空白", () => {
  for (const empty of [[], null, undefined]) {
    const tree = MultiAgentGrid({ lanes: empty, now: T0 });
    const cards = findAll(tree, "facet-multi-agent-card");
    assert.deepEqual(cards, []);
    const emptyEl = findAll(tree, "facet-multi-agent-empty");
    assert.equal(emptyEl.length, 1, "空态文案必须出，不空白");
    assert.equal(emptyEl[0].children.join(""), EMPTY_TEXT);
    assert.equal(EMPTY_TEXT, "没有在跑的会话");
  }
});

test("卡点击 → onOpenSession 收到正确的 taskId", () => {
  const opened = [];
  const tree = MultiAgentGrid({ lanes, now: T0 + 9000, onOpenSession: (card) => opened.push(card) });
  const cards = findAll(tree, "facet-multi-agent-card");
  cards[1].props.onClick();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].taskId, "bl-chip--1.2", "点第二张卡 → 收到第二张卡");
  assert.equal(opened[0].sessionId, "fac-bbb");
});

test("逐张点每张卡 → 各卡拿到自己的 taskId（闭包按卡绑定）", () => {
  const opened = [];
  const tree = MultiAgentGrid({ lanes, now: T0 + 9000, onOpenSession: (card) => opened.push(card) });
  const cards = findAll(tree, "facet-multi-agent-card");
  for (const cardEl of cards) cardEl.props.onClick();
  assert.deepEqual(
    opened.map((c) => c.taskId),
    ["bl-chip--1.1", "bl-chip--1.2", "bl-chip--1.3"],
    "点第 N 张卡必须收到第 N 张的 taskId，不串卡",
  );
});

test("未传 onOpenSession → 渲染正常、点击不抛（可选回调契约）", () => {
  const tree = MultiAgentGrid({ lanes, now: T0 });
  assert.equal(findAll(tree, "facet-multi-agent-card").length, 3);
  assert.doesNotMatch(JSON.stringify(tree), /没有在跑的会话/);
  const cards = findAll(tree, "facet-multi-agent-card");
  for (const cardEl of cards) cardEl.props.onClick();
  // 无 onOpenSession 时点击不抛即可，无断言。
});

test("负例：全是终态会话 → 网格回落空态（终态不成卡）", () => {
  const tree = MultiAgentGrid({
    lanes: [
      { sessionId: "fac-done", taskId: "t1", status: "done" },
      { sessionId: "fac-dead", taskId: "t2", status: "running", alive: false },
    ],
    now: T0,
  });
  assert.deepEqual(findAll(tree, "facet-multi-agent-card"), []);
  assert.equal(findAll(tree, "facet-multi-agent-empty").length, 1);
});
