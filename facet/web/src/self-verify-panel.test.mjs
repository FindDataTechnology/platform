// 组件库自检面的验收（openspec: facet-multi-agent-surface 1.5，self-verify-panel-pure）。
//
// 判据由执行给出，而不是靠眼看（证据先于断言）：
//   · 每组件读数 {mounted, interactions, errors, emptyStatesShown, lastSeenAt}：
//     mount 计挂载、empty-state 计空态、其余计交互；错误按 status 独立计数。
//   · 零事件组件显式列「未观测」而非缺席；且每个数字位都是「未观测」，不是 0。
//   · 未申报的组件有事件也要露面（上报者存在但不在清单里 = 可见性，不是沉默）。
//   · Markdown/JSON 双渲染字段一致：JSON round-trip 等值；每个已观测组件的
//     Markdown 行由 JSON 读数逐字拼出且必须命中。
//
// Run: node --test facet/web/src/self-verify-panel.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const {
  buildSelfVerifyReport,
  renderSelfVerifyMarkdown,
  renderSelfVerifyJson,
  MOUNT_ACTION,
  EMPTY_STATE_ACTIONS,
} = await import("./self-verify-panel.ts");

const T0 = 1797300000000;
const at = (dt = 0) => T0 + dt;

/** chat-kit telemetry 的真实事件形状（1.4）：{component, action, durationMs, status, at}。 */
const ev = (component, action, status = "ok", dt = 0) => ({
  component,
  action,
  durationMs: 3,
  status,
  at: at(dt),
});

test("每组件读数：mount/交互/空态分桶，错误按 status 计，lastSeenAt 取最大", () => {
  const lanes = ["Composer", "ToolBlock", "PlanPanel"];
  const events = [
    ev("Composer", MOUNT_ACTION, "ok", 0),
    ev("Composer", MOUNT_ACTION, "ok", 1000), // 重挂载也计一次
    ev("Composer", "empty-state", "ok", 1500),
    ev("Composer", "send", "ok", 2000),
    ev("Composer", "send", "ok", 3000),
    ev("Composer", "send", "ok", 4000),
    ev("ToolBlock", "mount", "ok", 500),
    ev("ToolBlock", "toggle", "error", 4500),
    ev("ToolBlock", "toggle", "ok", 2500), // 早于 error 事件；lastSeen 仍是 4500
  ];
  const report = buildSelfVerifyReport(events, lanes, { now: at(9999) });
  assert.equal(report.generatedAt, at(9999));
  assert.equal(report.readings.length, 3, "清单三个组件三行读数，顺序=清单序");
  assert.deepEqual(
    report.readings.map((r) => r.component),
    ["Composer", "ToolBlock", "PlanPanel"],
  );
  const [composer, toolBlock, planPanel] = report.readings;
  assert.deepEqual(composer, {
    component: "Composer",
    mounted: 2,
    interactions: 3,
    errors: 0,
    emptyStatesShown: 1,
    lastSeenAt: at(4000),
    observed: true,
  });
  assert.equal(toolBlock.mounted, 1);
  assert.equal(toolBlock.interactions, 2, "toggle 两条都算交互，错误不吞交互");
  assert.equal(toolBlock.errors, 1);
  assert.equal(toolBlock.lastSeenAt, at(4500), "lastSeenAt 取最大，不是最后一条输入序");
  assert.equal(planPanel.observed, false);
});

test("零事件组件显式列「未观测」而非缺席：Markdown 每个数字位都是未观测，JSON 带 observed:false", () => {
  const report = buildSelfVerifyReport([ev("Composer", "mount")], ["Composer", "PlanPanel"], {
    now: at(1),
  });
  const plan = report.readings.find((r) => r.component === "PlanPanel");
  assert.ok(plan, "清单里的零事件组件必须在读数里（缺席=把没读者藏起来）");
  assert.equal(plan.observed, false);
  assert.equal(plan.mounted, 0);
  assert.equal(plan.lastSeenAt, null);

  const markdown = renderSelfVerifyMarkdown(report);
  assert.ok(
    markdown.includes("| PlanPanel | 未观测 | 未观测 | 未观测 | 未观测 | 未观测 |"),
    "零事件行必须整行写「未观测」，不能拿 0 冒充读数",
  );
  // 数据行数 = 读数行数（既不能吞掉未观测行，也不能重复渲染）。
  const dataRows = markdown.split("\n").filter((line) => line.startsWith("|") && !line.startsWith("|---") && !line.startsWith("| component"));
  assert.equal(dataRows.length, report.readings.length);

  const parsed = JSON.parse(renderSelfVerifyJson(report));
  assert.equal(parsed.readings.find((r) => r.component === "PlanPanel").observed, false);
});

test("Markdown/JSON 字段一致：JSON round-trip 等值，已观测行由 JSON 读数逐字拼出", () => {
  const events = [
    ev("Composer", "mount", "ok", 0),
    ev("Composer", "send", "error", 2000),
    ev("Composer", "empty-state", "ok", 1000),
    ev("ToolBlock", "toggle", "ok", 500),
  ];
  const report = buildSelfVerifyReport(events, ["Composer", "ToolBlock"], { now: at(7) });

  const parsed = JSON.parse(renderSelfVerifyJson(report));
  assert.deepEqual(parsed, report, "JSON 是报告原样序列化（round-trip 等值）");

  const markdown = renderSelfVerifyMarkdown(report);
  for (const r of parsed.readings) {
    const seen = r.lastSeenAt == null ? "—" : new Date(r.lastSeenAt).toISOString();
    const expectedRow = `| ${r.component} | ${r.mounted} | ${r.interactions} | ${r.errors} | ${r.emptyStatesShown} | ${seen} |`;
    assert.ok(markdown.includes(expectedRow), `Markdown 中 ${r.component} 行须与 JSON 读数一致：${expectedRow}`);
  }
  assert.ok(markdown.includes(`生成时间: ${new Date(at(7)).toISOString()}`), "生成时间照 JSON 的 generatedAt");
  assert.ok(
    markdown.includes("| component | mounted | interactions | errors | emptyStatesShown | lastSeenAt |"),
    "表头字段与 JSON 键同名",
  );
});

test("未申报组件的事件也要露面：清单序在前，清单外按首见序追加", () => {
  const report = buildSelfVerifyReport(
    [ev("Composer", "mount"), ev("Ghost", "render", "ok", 10), ev("Ghost", "render", "ok", 20)],
    ["ToolBlock", "Composer"],
  );
  assert.deepEqual(
    report.readings.map((r) => r.component),
    ["ToolBlock", "Composer", "Ghost"],
    "清单外组件不静默消失（上报者存在但不在清单 = 要看得见）",
  );
  const ghost = report.readings[2];
  assert.equal(ghost.observed, true);
  assert.equal(ghost.interactions, 2);
  assert.equal(ghost.lastSeenAt, at(20));
  assert.equal(report.readings[0].observed, false, "清单里没事件仍是未观测");
});

test("错误按 status 计（trim/大小写不敏感）：挂载失败在 mounted 与 errors 两头都记", () => {
  const report = buildSelfVerifyReport(
    [ev("Card", "mount", " Error "), ev("Card", "expand", "ok"), ev("Card", "mount", "errored")],
    ["Card"],
  );
  const card = report.readings[0];
  assert.equal(card.mounted, 2);
  assert.equal(card.errors, 1, "只有 status 语义为 error 才计错误（errored 不算）");
  assert.equal(card.interactions, 1);
});

test("action 归一化：trim/大小写；缺 action 落交互桶；EMPTY_STATE_ACTIONS 含下划线变体", () => {
  assert.ok(EMPTY_STATE_ACTIONS.includes("empty-state"));
  const report = buildSelfVerifyReport(
    [
      ev("A", " MOUNT "),
      ev("A", "Empty-State"),
      ev("A", "empty_state"),
      ev("A", undefined),
      ev("A", "  "),
    ],
    ["A"],
  );
  const a = report.readings[0];
  assert.equal(a.mounted, 1);
  assert.equal(a.emptyStatesShown, 2, "两种拼写都认作空态");
  assert.equal(a.interactions, 2, "缺/空 action 落交互桶（仍是一次真实事件）");
});

test("脏数据不冒充：无组件身份的事件不入读数；无 lanes/events → 空报告；lane 重名去重", () => {
  const report = buildSelfVerifyReport(
    [ev("  ", "mount"), ev(null, "mount"), { action: "mount" }, null],
    [null, "  ", { component: "  " }, "Dup", "Dup", { name: "Named" }],
  );
  assert.deepEqual(
    report.readings.map((r) => r.component),
    ["Dup", "Named"],
    "空白身份不入读数；重名只留一行；{name} 清单行也认",
  );
  assert.ok(report.readings.every((r) => r.observed === false));

  const empty = buildSelfVerifyReport(null, undefined, { now: 5 });
  assert.deepEqual(empty, { generatedAt: 5, readings: [] });
  const markdown = renderSelfVerifyMarkdown(empty);
  assert.ok(markdown.includes("| component |"), "空报告仍渲染表头，不是一个空串");
});

test("lastSeenAt 读 ISO 字符串；有事件但时间不可读 → observed 仍 true、lastSeenAt null、Markdown 渲染 — 而非未观测", () => {
  const iso = buildSelfVerifyReport(
    [{ component: "X", action: "mount", status: "ok", at: new Date(at(3000)).toISOString() }],
    ["X"],
  );
  assert.equal(iso.readings[0].lastSeenAt, at(3000), "ISO 时间照常折算");

  const unreadable = buildSelfVerifyReport(
    [{ component: "Y", action: "mount", status: "ok", at: "not-a-time" }, { component: "Y", action: "send" }],
    ["Y"],
  );
  const y = unreadable.readings[0];
  assert.equal(y.observed, true, "事件存在就是观测到了");
  assert.equal(y.lastSeenAt, null);
  const markdown = renderSelfVerifyMarkdown(unreadable);
  assert.ok(
    markdown.includes("| Y | 1 | 1 | 0 | 0 | — |"),
    "有时间缺位渲染 —；不能整行写成未观测（那会把有证据的组件说成没证据）",
  );
});
