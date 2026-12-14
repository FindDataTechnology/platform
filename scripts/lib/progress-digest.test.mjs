import test from "node:test";
import assert from "node:assert/strict";
import {
  BUCKET_LABELS,
  assembleDigest,
  checkSatisfied,
  classifyGap,
  countDelivered,
  gateMissingIds,
  groupActive,
  latestGate,
  parseDecisions,
  renderDigest,
  summarizeProduct,
  summarizeStuck,
} from "./progress-digest.mjs";

// ── gate 判据：真实形状（server/tide-gate.js 写进 task.gate.detail）──────────

function gate(checks, verdict = "block") {
  return { verdict, checks };
}

const PASS_ALL = gate([
  { id: "file-whitelist", status: "pass" },
  { id: "ci", status: "pass" },
  { id: "acceptance", status: "pass" },
  { id: "openspec", status: "pass" },
], "pass");

const CI_ONLY = gate([
  { id: "file-whitelist", status: "pass" },
  { id: "acceptance", status: "pass" },
  { id: "openspec", status: "pass" },
  { id: "ci", status: "unknown", reason: "lane branch outside snapshot chain" },
], "unknown");

const CI_AND_ACCEPTANCE = gate([
  { id: "file-whitelist", status: "pass" },
  { id: "openspec", status: "pass" },
  { id: "ci", status: "unknown" },
  {
    id: "acceptance",
    status: "fail",
    reason: "1 acceptance item(s) not pass: digest-json-shape",
    evidence: { items: [{ id: "digest-json-shape", status: "fail", evidence: "command-succeeds" }] },
  },
]);

test("只缺 ci 的卡计入「等 CI 判词」，不能计进 acceptance（spec 正例）", () => {
  const gap = classifyGap(CI_ONLY);
  assert.equal(gap.key, "ci");
  assert.equal(gap.label, "等 CI 判词");
  assert.deepEqual(gap.missing, ["ci"]);
  assert.notEqual(gap.key, "acceptance");
});

test("混合 ci+acceptance 归 acceptance，并点名第一个缺失的 acceptance id", () => {
  const gap = classifyGap(CI_AND_ACCEPTANCE);
  assert.equal(gap.key, "acceptance");
  assert.deepEqual(gap.missing, ["ci", "acceptance"]);
  assert.equal(gap.acceptanceId, "digest-json-shape");
});

test("not_applicable 是「已满足」不是缺失项（与 server/tide-gate.js 同词）", () => {
  assert.equal(checkSatisfied("pass"), true);
  assert.equal(checkSatisfied("not_applicable"), true);
  assert.equal(checkSatisfied("fail"), false);
  const detail = gate([
    { id: "file-whitelist", status: "not_applicable" },
    { id: "ci", status: "pass" },
    { id: "acceptance", status: "pass" },
    { id: "openspec", status: "pass" },
  ]);
  assert.deepEqual(gateMissingIds(detail), []);
});

test("负例：无 gate 记录 = 判不出单列，不静默并入任何类别（spec 负例）", () => {
  assert.equal(classifyGap(null).key, "undetermined");
  assert.equal(classifyGap(undefined).key, "undetermined");
  assert.equal(classifyGap({ verdict: "block" }).key, "undetermined", "checks 不是数组也判不出");

  const summary = summarizeStuck([
    { taskId: "bl-a--1.1", changeId: "a", status: "blocked", gate: CI_ONLY },
    { taskId: "bl-b--1.1", changeId: "b", status: "blocked", gate: null },
  ]);
  assert.equal(summary.count, 2);
  assert.equal(summary.undetermined.count, 1);
  assert.equal(summary.undetermined.examples[0].taskId, "bl-b--1.1");
  const bucketTotal = summary.buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  assert.equal(bucketTotal, 1, "判不出的卡不得进四类桶");
  assert.equal(summary.buckets.find((b) => b.key === "ci").count, 1);
});

test("未知 check id 落「其它」并原样带 id，不吞", () => {
  const gap = classifyGap(gate([{ id: "ci", status: "pass" }, { id: "file-whitelist", status: "fail" }]));
  assert.equal(gap.key, "other");
  assert.deepEqual(gap.missing, ["file-whitelist"]);
});

test("gate 在但 checks 全过：其它 + checks 全过说明，不冒充缺 ci", () => {
  const gap = classifyGap(PASS_ALL);
  assert.equal(gap.key, "other");
  assert.equal(gap.note, "checks 全过");
});

test("summarizeStuck 同类合并计数，例子封顶 3 条", () => {
  const cards = ["1", "2", "3", "4"].map((n) => ({
    taskId: `bl-a--${n}`, changeId: "a", status: "blocked", gate: CI_ONLY,
  }));
  cards.push({ taskId: "bl-a--5", changeId: "a", status: "blocked", gate: CI_AND_ACCEPTANCE });
  const summary = summarizeStuck(cards);
  const ci = summary.buckets.find((bucket) => bucket.key === "ci");
  const acceptance = summary.buckets.find((bucket) => bucket.key === "acceptance");
  assert.equal(ci.count, 4);
  assert.equal(acceptance.count, 1);
  assert.equal(ci.examples.length, 3, "例子只留 3 条，计数才是真数");
  assert.equal(summary.count, 5);
});

test("latestGate 取最后一条带 detail 的 task.gate*，后写的事件压过先写的", () => {
  const events = [
    { kind: "task.created", detail: {} },
    { kind: "task.gate", detail: CI_ONLY },
    { kind: "task.transition", detail: { to: "running" } },
    { kind: "task.gate_unknown", detail: CI_AND_ACCEPTANCE },
    { kind: "task.gate", detail: null },
  ];
  assert.deepEqual(latestGate(events).detail, CI_AND_ACCEPTANCE);
  assert.equal(latestGate([{ kind: "task.created", detail: {} }]), null);
});

// ── 在做什么 ────────────────────────────────────────────────────────────────

test("groupActive 按 change 归组，计数是卡数不是 change 数", () => {
  const cards = [
    { taskId: "bl-a--1.1", changeId: "a", kind: "implement", status: "running" },
    { taskId: "bl-a--1.2", changeId: "a", kind: "review", status: "running" },
    { taskId: "bl-b--2.1", changeId: "b", kind: "verify", status: "running" },
  ];
  const active = groupActive(cards);
  assert.equal(active.count, 3);
  assert.equal(active.changes.length, 2);
  assert.deepEqual(active.changes.map((group) => group.changeId), ["a", "b"]);
  assert.equal(active.changes[0].cards.length, 2);
});

// ── 产品面：同源、不重算 ────────────────────────────────────────────────────

test("summarizeProduct 只汇总 buildBoard 的 kpis，不重算 story verdict", () => {
  const boards = [
    { product: { id: "bench" }, kpis: { total: 3, verified: 1, blocked: 0, ready: 1, draft: 1, verifiedRatio: 0.333 } },
    { product: { id: "facet" }, kpis: { total: 5, verified: 2, blocked: 0, ready: 2, draft: 1, verifiedRatio: 0.4 } },
  ];
  const product = summarizeProduct(boards, { deliveredToday: 14, archivedToday: 2 });
  assert.deepEqual(product.totals, {
    stories: 8, verified: 3, blocked: 0, ready: 3, draft: 2, verifiedRatio: 0.375,
  });
  assert.equal(product.deliveredToday, 14);
  assert.equal(product.archivedToday, 2);
  // 逐板原样透传：与 `tide blueprint list --json` 对拍的就是这份
  assert.deepEqual(product.boards, [
    { id: "bench", kpis: boards[0].kpis },
    { id: "facet", kpis: boards[1].kpis },
  ]);
});

// ── 需拍板 ──────────────────────────────────────────────────────────────────

test("parseDecisions 只把未勾选行算 open，勾选行留作历史", () => {
  const text = [
    "# 决断",
    "- [ ] cheap-7 六次事故→加盘否 · 需主理人 · 2026-12-13 · https://example.com/a",
    "- [x] 商汤余额充值否 · 需财务 · 2026-12-12",
    "随便一句话",
  ].join("\n");
  const parsed = parseDecisions(text);
  assert.equal(parsed.open.length, 1);
  assert.deepEqual(parsed.open[0], {
    text: "cheap-7 六次事故→加盘否",
    need: "主理人",
    date: "2026-12-13",
    evidence: "https://example.com/a",
  });
  assert.equal(parsed.done.length, 1);
});

test("parseDecisions 对残缺行不吞：整行当 text 保留", () => {
  const parsed = parseDecisions("- [ ] 没写谁也没写日期");
  assert.equal(parsed.open.length, 1);
  assert.equal(parsed.open[0].text, "没写谁也没写日期");
  assert.equal(parsed.open[0].need, null);
  assert.equal(parsed.open[0].date, null);
});

// ── 今日交付 ────────────────────────────────────────────────────────────────

test("countDelivered 只数近 24h 的 to:done transition", () => {
  const events = [
    { kind: "task.transition", detail: { from: "running", to: "done" }, at: 1000 },
    { kind: "task.transition", detail: { from: "running", to: "done" }, at: 900 },
    { kind: "task.transition", detail: { from: "ready", to: "cancelled" }, at: 950 },
    { kind: "task.settled", detail: { to: "done" }, at: 990 },
    { kind: "task.transition", detail: { from: "running", to: "ready" }, at: 980 },
  ];
  assert.equal(countDelivered(events, 950), 1);
  assert.equal(countDelivered(events, 0), 2);
});

// ── 人读版：行预算与四段头 ──────────────────────────────────────────────────

function worstCaseReport() {
  const activeCards = Array.from({ length: 30 }, (_, i) => ({
    taskId: `bl-change-${i}--1.1`, changeId: `change-${i}`, kind: "implement", status: "running",
  }));
  const stuckCards = [];
  for (const [n, gateDetail] of [CI_ONLY, CI_AND_ACCEPTANCE, gate([{ id: "openspec", status: "fail" }]),
    gate([{ id: "file-whitelist", status: "fail" }]), null].entries()) {
    for (let i = 0; i < 10; i += 1) {
      stuckCards.push({ taskId: `bl-stuck-${n}-${i}--1.1`, changeId: `stuck-${n}`, status: "blocked", gate: gateDetail });
    }
  }
  const decisions = {
    path: "decisions.md",
    present: true,
    open: Array.from({ length: 30 }, (_, i) => ({ text: `拍板项 ${i}`, need: "主理人", date: "2026-12-13", evidence: null })),
  };
  const boards = [{ product: { id: "bench" }, kpis: { total: 79, verified: 5, blocked: 0, ready: 20, draft: 54, verifiedRatio: 0.063 } }];
  return assembleDigest({
    now: new Date("2026-12-13T15:10:00Z"),
    boards,
    deliveredToday: 14,
    archivedToday: 2,
    activeCards,
    stuckCards,
    decisions,
  });
}

test("人读版恰含四个段头，且 ≤30 行（design D4 硬预算）", () => {
  const text = renderDigest(worstCaseReport());
  const lines = text.split("\n");
  assert.ok(lines.length <= 30, `人读版 ${lines.length} 行，超了 30 行预算`);
  for (const header of ["━━ 产品面 ━━", "━━ 在做什么 ━━", "━━ 卡在哪 ━━", "━━ 需拍板 ━━"]) {
    assert.ok(lines.some((line) => line.includes(header)), `缺段头 ${header}`);
  }
});

test("--full 放开明细，不再受 30 行限制（超预算的明细只能藏在这里）", () => {
  const text = renderDigest(worstCaseReport(), { full: true });
  assert.ok(text.split("\n").length > 30);
});

test("renderDigest 产品面读的是 buildBoard 同源数字", () => {
  const text = renderDigest(worstCaseReport());
  assert.match(text, /verified 5\/79/);
});

test("assembleDigest 的 JSON 形状：product.totals + boards 原样 + 判不出单列", () => {
  const report = assembleDigest({
    now: new Date("2026-12-13T15:10:00Z"),
    boards: [{ product: { id: "bench" }, kpis: { total: 3, verified: 1, blocked: 0, ready: 1, draft: 1, verifiedRatio: 0.333 } }],
    deliveredToday: 2,
    archivedToday: 1,
    activeCards: [{ taskId: "bl-a--1.1", changeId: "a", kind: "implement", status: "running" }],
    stuckCards: [{ taskId: "bl-a--1.2", changeId: "a", status: "blocked", gate: null }],
    decisions: { path: "decisions.md", present: true, open: [] },
  });
  assert.equal(report.schema, "progress-digest/v1");
  assert.deepEqual(report.product.totals, {
    stories: 3, verified: 1, blocked: 0, ready: 1, draft: 1, verifiedRatio: 0.333,
  });
  assert.deepEqual(report.product.boards[0].kpis, { total: 3, verified: 1, blocked: 0, ready: 1, draft: 1, verifiedRatio: 0.333 });
  assert.equal(report.stuck.count, 1);
  assert.equal(report.stuck.undetermined.count, 1);
  assert.equal(report.decisions.present, true);
  assert.equal(report.active.count, 1);
});

test("产品面默认行不逐 board 铺开（一眼看完）；--full 才列明细", () => {
  // 实测 10 个 board 全铺在一行是 263 字符，人读版就不再是「一眼看完」
  // （proposal 的人读示意也只有 verified 比/交付/归档三项）。
  const boards = Array.from({ length: 10 }, (_, i) => ({
    product: { id: `board-${i}` },
    kpis: { total: 10, verified: 1, blocked: 0, ready: 4, draft: 5, verifiedRatio: 0.1 },
  }));
  const report = assembleDigest({
    now: new Date("2026-12-13T15:10:00Z"),
    boards,
    deliveredToday: 3,
    archivedToday: 1,
  });
  const productLine = renderDigest(report).split("\n").find((line) => line.includes("━━ 产品面 ━━"));
  assert.ok(!/board-0/.test(productLine), "默认产品面不该逐 board 铺开；明细归 --full");
  assert.ok(productLine.length <= 120, `默认产品面 ${productLine.length} 字符，超出一眼可读宽度`);
  assert.match(renderDigest(report, { full: true }), /board-0 1\/10/);
});

test("BUCKET_LABELS 四类覆盖 ci/acceptance/openspec/其它，判不出独立一档", () => {
  assert.equal(BUCKET_LABELS.ci, "等 CI 判词");
  assert.equal(BUCKET_LABELS.acceptance, "acceptance 真欠");
  assert.equal(BUCKET_LABELS.openspec, "openspec 红");
  assert.equal(BUCKET_LABELS.other, "其它");
  assert.match(BUCKET_LABELS.undetermined, /判不出/);
});
