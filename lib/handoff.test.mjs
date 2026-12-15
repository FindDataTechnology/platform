// handoff 纯构造器的红绿对照（tide-role-handoff 1.1）。
//
// 挡的形态（proposal Why 四条洞）：打回原因不进重做 prompt、交付摘要无结构化
// 通道、会话交接无出口、proposal 未决不进卡。负例纪律：无判词/无该节 → null，
// 不产空节；TIDE_HANDOFF=0 → 全部 null（字节等价开关）。
//
// Run: node --test lib/handoff.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const {
  buildReworkHandoff, buildDeliverySummary, buildSessionHandoff,
  buildUpstreamOpenQuestions, handoffFileName,
  HANDOFF_ENV_FLAG, SESSION_SECTIONS, REWORK_HEADING, DELIVERY_HEADING,
} = await import("./handoff.js");

function withSwitchOff(fn) {
  return async () => {
    const prev = process.env[HANDOFF_ENV_FLAG];
    process.env[HANDOFF_ENV_FLAG] = "0";
    try { return await fn(); } finally {
      if (prev === undefined) delete process.env[HANDOFF_ENV_FLAG];
      else process.env[HANDOFF_ENV_FLAG] = prev;
    }
  };
}

// ── A. 打回原因 ──────────────────────────────────────────────────────────────

test("rework: BLOCK 判词 → verdict 与 reasons 原文（逐条 文件:行号）进节", () => {
  const out = buildReworkHandoff({
    reviewer: "tide-reviewer", verdict: "block", round: 2,
    reasons: ["lib/handoff.js:12 拼写与 spec 不符", "scripts/tide-run-backlog.mjs:3201 未注入"],
    taskId: "bl-x--1.1", at: 1000,
  });
  assert.ok(out.startsWith(REWORK_HEADING));
  assert.match(out, /verdict|判词：block/);
  assert.match(out, /tide-reviewer/);
  assert.match(out, /round=2/);
  assert.ok(out.includes("lib/handoff.js:12 拼写与 spec 不符"), "reasons 原文必须逐字出现");
  assert.ok(out.includes("scripts/tide-run-backlog.mjs:3201 未注入"));
});

test("rework: pass / 无判词 / reasons 空 → null（不产空节）", () => {
  assert.equal(buildReworkHandoff(null), null);
  assert.equal(buildReworkHandoff(undefined), null);
  assert.equal(buildReworkHandoff({ verdict: "pass", reasons: [] }), null);
  // pass 行即使带了 reasons，也不是「打回原因」——只有 block 才产节
  assert.equal(buildReworkHandoff({ verdict: "pass", reasons: ["旧理由"] }), null);
  assert.equal(buildReworkHandoff({ verdict: "block", reasons: [] }), null);
  assert.equal(buildReworkHandoff({ verdict: "block", reasons: ["  ", ""] }), null);
});

// ── B. 交付摘要 ──────────────────────────────────────────────────────────────

const GATE_EVENTS = [
  { kind: "task.created", at: 1, detail: {} },
  { kind: "task.gate", at: 2, detail: {
    byRole: "implementer", verdict: "pass",
    checks: [
      { id: "file-whitelist", status: "pass" },
      { id: "ci", status: "unknown", reason: "no CI run" },
      { id: "acceptance", status: "pass" },
    ],
    evidence: { changedFiles: ["lib/handoff.js", "lib/handoff.test.mjs"] },
  } },
  { kind: "task.convergence", at: 3, detail: { round: 1, verdict: "converged", reason: "deliverable_observed", deliverable: { files: ["lib/handoff.js"] } } },
];

test("delivery: task.gate evidence → changedFiles + 闸检汇总 + 收敛声明", () => {
  const out = buildDeliverySummary(GATE_EVENTS);
  assert.ok(out.startsWith(DELIVERY_HEADING));
  assert.match(out, /gate：pass/);
  assert.ok(out.includes("lib/handoff.js"), "changedFiles 必须在摘要里");
  assert.ok(out.includes("lib/handoff.test.mjs"));
  assert.match(out, /file-whitelist=pass/);
  assert.match(out, /ci=unknown（no CI run）/, "未过的闸检要带 reason");
  assert.match(out, /1 轮，最终 deliverable_observed/);
});

test("delivery: 多条 task.gate 只取最新一条", () => {
  const events = [
    { kind: "task.gate", at: 1, detail: { byRole: "implementer", verdict: "block", checks: [{ id: "acceptance", status: "fail", reason: "old" }], evidence: { changedFiles: ["old.js"] } } },
    { kind: "task.gate", at: 9, detail: { byRole: "implementer", verdict: "pass", checks: [{ id: "acceptance", status: "pass" }], evidence: { changedFiles: ["new.js"] } } },
  ];
  const out = buildDeliverySummary(events);
  assert.ok(out.includes("new.js"));
  assert.ok(!out.includes("old.js"), "旧 gate 的 changedFiles 不能混入");
});

test("delivery: 无 gate 也无 convergence → null（不产空节）", () => {
  assert.equal(buildDeliverySummary([]), null);
  assert.equal(buildDeliverySummary([{ kind: "task.created", at: 1, detail: {} }]), null);
  assert.equal(buildDeliverySummary(null), null);
});

// ── C. 会话交接 ──────────────────────────────────────────────────────────────

test("session: 任一 settle 都产四节 markdown（做了什么/未决/下一步/动过文件）", () => {
  const out = buildSessionHandoff({
    changeId: "tide-role-handoff", taskId: "bl-x--1.1", role: "tide-implementer",
    events: GATE_EVENTS, at: 1797315000000,
  });
  assert.ok(out.includes("bl-x--1.1"));
  for (const name of SESSION_SECTIONS) assert.ok(out.includes(`## ${name}`), `必须含「${name}」节`);
  assert.ok(out.includes("lib/handoff.js"));
  assert.match(out, /gate 判词：pass/);
});

test("session: BLOCKED 回合也产出，未决里逐条点名 gate 未过项与打回原因", () => {
  const blocked = [
    { kind: "task.gate", at: 1, detail: {
      byRole: "implementer", verdict: "block", missing: ["ci"],
      checks: [{ id: "acceptance", status: "fail", reason: "handoff-pure-builders" }],
      evidence: { changedFiles: ["lib/handoff.js"] },
    } },
    { kind: "task.convergence", at: 2, detail: { round: 2, verdict: "not_converged", reason: "opening_only_no_deliverable" } },
  ];
  const out = buildSessionHandoff({
    changeId: "c", taskId: "bl-y--2.1", role: "tide-implementer", events: blocked,
    review: { verdict: "block", reasons: ["lib/handoff.js:40 错了"] },
  });
  assert.match(out, /gate:acceptance = fail（handoff-pure-builders）/);
  assert.match(out, /gate missing：ci/);
  assert.ok(out.includes("收敛未达成：opening_only_no_deliverable"));
  assert.ok(out.includes("打回原因：lib/handoff.js:40 错了"));
});

test("session: 无任何台账证据时仍落四节，空的部分如实写（无），不伪造进展", () => {
  const out = buildSessionHandoff({ changeId: "c", taskId: "bl-z--1.1", events: [] });
  for (const name of SESSION_SECTIONS) assert.ok(out.includes(`## ${name}`));
  assert.ok(out.includes("台账无可读证据"));
  assert.ok(out.includes("（无）"));
});

// ── D. 上游未决 ──────────────────────────────────────────────────────────────

test("open-questions: 取 ## Open Questions 整节，到下一个 ## 标题为止", () => {
  const md = [
    "# Proposal: x", "", "## Why", "正文", "",
    "## Open Questions", "", "- 交接在哪个阶段落盘？", "- 蓝图兑现状态谁写？", "",
    "## Impact", "文件清单",
  ].join("\n");
  const out = buildUpstreamOpenQuestions(md);
  assert.ok(out.startsWith("## Open Questions"));
  assert.ok(out.includes("- 交接在哪个阶段落盘？"));
  assert.ok(out.includes("- 蓝图兑现状态谁写？"));
  assert.ok(!out.includes("## Impact"), "不能越过下一个标题吞整份文档");
  assert.ok(!out.includes("文件清单"));
});

test("open-questions: 无该节 / 空节 → null（无该节时 prompt 字节等价）", () => {
  assert.equal(buildUpstreamOpenQuestions("# P\n\n## Why\n正文\n"), null);
  assert.equal(buildUpstreamOpenQuestions("# P\n\n## Open Questions\n\n## Next\n正文"), null);
  assert.equal(buildUpstreamOpenQuestions(""), null);
  assert.equal(buildUpstreamOpenQuestions(null), null);
  // 子串不算标题：`### Open Questions` 与行内提及都不命中
  assert.equal(buildUpstreamOpenQuestions("### Open Questions\n- x"), null);
});

// ── 字节等价开关 ─────────────────────────────────────────────────────────────

test("TIDE_HANDOFF=0：四个构造器全部返回 null", withSwitchOff(() => {
  assert.equal(buildReworkHandoff({ verdict: "block", reasons: ["a"] }), null);
  assert.equal(buildDeliverySummary(GATE_EVENTS), null);
  assert.equal(buildSessionHandoff({ taskId: "t", events: GATE_EVENTS }), null);
  assert.equal(buildUpstreamOpenQuestions("## Open Questions\n- q"), null);
}));

test("开关只在 '0' 时关闭：未设 / 其他值照常产出", () => {
  const prev = process.env[HANDOFF_ENV_FLAG];
  try {
    process.env[HANDOFF_ENV_FLAG] = "1";
    assert.ok(buildDeliverySummary(GATE_EVENTS));
    delete process.env[HANDOFF_ENV_FLAG];
    assert.ok(buildDeliverySummary(GATE_EVENTS));
  } finally {
    if (prev === undefined) delete process.env[HANDOFF_ENV_FLAG];
    else process.env[HANDOFF_ENV_FLAG] = prev;
  }
});

// ── 文件名 ───────────────────────────────────────────────────────────────────

test("handoff 文件名：handoff-<taskId>-<ts>.md，路径分隔符不逃出 notes/", () => {
  assert.equal(handoffFileName("bl-x--1.1", 1797315000000), "handoff-bl-x--1.1-1797315000000.md");
  assert.equal(handoffFileName("a/../b", 5), "handoff-a_.._b-5.md");
});
