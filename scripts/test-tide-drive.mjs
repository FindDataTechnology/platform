// tide drive 规划器判据（criterion-must-fire-on-real-data）：用真实形状样本
// 对拍 planRound 的每条 skip/launch 规则，正负例各一。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const { planRound } = await import("./tide-drive.mjs");

test("已归档 change 绝不出现在计划里（正例：bel 形态）", () => {
  const { launch, skip } = planRound({
    changes: [{ changeId: "tide-browser-evidence-live", archived: "2026-12-12-tide-browser-evidence-live", cards: [{ taskId: "bl-tide-browser-evidence-live--merge", status: "ready", kind: "review" }] }],
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /archived/);
});

test("merge 到期 + admit 过 → steward 模式（不是 pool）", () => {
  const { launch } = planRound({
    changes: [{ changeId: "demo", admitOk: true, cards: [{ taskId: "bl-demo--merge", status: "ready", kind: "review" }] }],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "steward");
});

test("有实施卡在等 → pool 模式（负例：不因 merge 卡 pending 而误判 steward）", () => {
  const { launch } = planRound({
    changes: [{ changeId: "demo", admitOk: false, cards: [
      { taskId: "bl-demo--1.1", status: "ready", kind: "implement" },
      { taskId: "bl-demo--merge", status: "queued", kind: "review" },
    ] }],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "pool");
});

test("只剩 merge 卡但 admit 不过 → skip（等前置/等 ci，不烧槽）", () => {
  const { launch, skip } = planRound({
    changes: [{ changeId: "demo", admitOk: false, cards: [{ taskId: "bl-demo--merge", status: "offered", kind: "review" }] }],
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /steward\/CI/);
});

test("空池 → 空计划（负例：无活可派不是错误）", () => {
  const { launch, skip } = planRound({ changes: [] });
  assert.deepEqual(launch, []);
  assert.deepEqual(skip, []);
});

// ── rework 模式（12-12：打回→返工是机制，不是死端）────────────────────────
test("rework：blocked review 卡触发返工，redo 目标是该 change 的 implement 卡", () => {
  const { launch } = planRound({
    rework: true,
    changes: [{
      changeId: "demo", archived: null,
      cards: [
        { taskId: "bl-demo--1.1", status: "done", kind: "implement" },
        { taskId: "bl-demo--2.1", status: "blocked", kind: "review" },
      ],
      implementIds: ["bl-demo--1.1"],
    }],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "rework");
  assert.deepEqual(launch[0].redo, ["bl-demo--1.1"]);
});

test("rework 负例：只有 blocked implement（无 review/verify 判词）不触发返工", () => {
  const { launch, skip } = planRound({
    rework: true,
    changes: [{ changeId: "demo", cards: [{ taskId: "bl-demo--1.1", status: "blocked", kind: "implement" }], implementIds: ["bl-demo--1.1"] }],
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /no blocked review\/verify/);
});

test("rework 负例：已归档 change 即使有 blocked 判词也不重派", () => {
  const { launch, skip } = planRound({
    rework: true,
    changes: [{ changeId: "demo", archived: "2026-01-01-demo", cards: [{ taskId: "bl-demo--2.1", status: "blocked", kind: "review" }], implementIds: ["bl-demo--1.1"] }],
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /archived/);
});

// ── first_dispatch 模式（12-12 b7：新 change 点火）──────────────────────────
test("first_dispatch：有 tasks.yaml 无台账行 → 派 first_dispatch", () => {
  const { launch } = planRound({
    firstDispatch: true,
    changes: [{ changeId: "demo", neverRegistered: true, archived: null, cards: [], implementIds: [] }],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "first_dispatch");
});

test("first_dispatch 负例：已有台账行或已归档不重派", () => {
  const { launch, skip } = planRound({
    firstDispatch: true,
    changes: [
      { changeId: "a", neverRegistered: false, cards: [] },
      { changeId: "b", neverRegistered: true, archived: "2026-01-01-b", cards: [] },
    ],
  });
  assert.equal(launch.length, 0);
  assert.equal(skip.length, 2);
});

// ── change 级 in-flight 守卫（tide-intra-change-parallel-wiring 1.1 已移除）──
test("in-flight：change 级守卫已移除，同 change 白名单不相交卡可并行派发", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /runningChanges\.has\(changeId\)/, "不得再按 change 整条跳过 in-flight");
  assert.match(src, /heldBack\.push/, "被拦的必须留理由，不得静默");
  assert.match(src, /fleetTag/, "每次派发 fleet 名唯一（死 lane 的 open wave 不再堵住后续）");
});

test("steward 模式：只派 admitOk+mergeDue 的卡，绝不落进 pool 分支（19:17 实测 bug）", () => {
  const { launch, skip } = planRound({
    steward: true,
    changes: [
      { changeId: "ok", admitOk: true, cards: [{ taskId: "bl-ok--merge", status: "ready", kind: "review" }] },
      { changeId: "noAdmit", admitOk: false, cards: [{ taskId: "bl-noAdmit--1.1", status: "ready", kind: "implement" }] },
    ],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].changeId, "ok");
  assert.equal(launch[0].mode, "steward");
  assert.ok(skip.some((s) => s.changeId === "noAdmit" && /admit/.test(s.reason)));
});

test("blocked 判词的 review/verify 卡 → rework 路由，不重跑判官（19:45 实测：74 会话/h 零收获的真因）", () => {
  const { launch } = planRound({
    changes: [{
      changeId: "demo", admitOk: false,
      cards: [], // blocked judgement 已在 main() 从 cards 中摘出
      blockedJudgement: [{ taskId: "bl-demo--review", status: "ready", kind: "review" }],
      implementIds: ["bl-demo--1.1"],
    }],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "rework");
  assert.deepEqual(launch[0].redo, ["bl-demo--1.1"]);
});

test("负例：无 blocked 判词、无非 merge 活 → 仍 skip（steward/CI owns）", () => {
  const { launch, skip } = planRound({
    changes: [{ changeId: "demo", cards: [], blockedJudgement: [], implementIds: [] }],
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /steward\/CI/);
});

// ── orphan reclaim（12-12 21:50 用户：槽泄漏没人收 = 满载幻觉）──────────────
test("orphan reclaim：45 分钟龄的 running 卡 + 无 runner 进程 → 回收；负例：runner 活着不碰", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  assert.match(src, /function reclaimOrphans/, "回收函数在");
  assert.match(src, /task\.orphan_reclaimed/, "回收必须落台账事件（审计）");
  assert.match(src, /tide-run-backlog\\?\.mjs --changes \$\{changeId\}/, "liveness 按 change 的 runner 进程判");
});

// merge 占位卡的 block 是「缺 review/verify 段」，力-redo 实施卡永远修不好（22:00 实锤）
test("负例：只缺 review/verify 段的 merge 占位卡 block → 不触发 rework（不发散死循环）", () => {
  const { launch } = planRound({
    changes: [{
      changeId: "demo", admitOk: false,
      cards: [],
      blockedJudgement: [], // main() 已排除 --merge 卡
      implementIds: ["bl-demo--1.1"],
    }],
  });
  assert.equal(launch.length, 0, "没有 blocked 判词时绝不 rework");
});

test("rework 模式负例：只有 blocked merge 占位卡 → 不触发（第二处 filter 的回归钉）", () => {
  const { launch, skip } = planRound({
    rework: true,
    changes: [{
      changeId: "demo",
      cards: [{ taskId: "bl-demo--merge", status: "blocked", kind: "review" }],
      implementIds: ["bl-demo--1.1"],
    }],
  });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /no blocked review\/verify/);
});

// lane 数量制度：目标是 TIDE_LANE_TARGET，拍满而非等下一轮；上限仍是 maxLive
test("lane 目标制度：--target 与 ceiling 取小；负例 target 低于 live 时不派", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  assert.match(src, /TIDE_LANE_TARGET/, "target env 在");
  assert.match(src, /Math\.max\(0, laneTarget - live\)/, "按目标补差");
  assert.match(src, /Math\.min\(ceiling, want\)/, "目标不越上限");
});

// 预留槽制度（b7 12-12 22:35）：池子宁可不满 2 槽，也不许占掉 merge/rework 的槽
test("预留槽制度：pool 让出 TIDE_RESERVED_SLOTS，steward/rework 不吃预留且不看 target", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  assert.match(src, /TIDE_RESERVED_SLOTS/, "预留 env 在");
  assert.match(src, /— 可合/, "预留按可合张数计费（调度岗巡检缺口 3）");
  assert.match(src, /if \(stewardMode \|\| reworkMode \|\| firstDispatchMode\) return 0;/, "关键路径+点火模式不折减自己的槽");
  assert.match(src, /TIDE_SESSION_MAX_LIVE \|\| maxLiveDefault\) - live - RESERVED/, "池子 ceiling 扣预留（缺省与 SESSION_BUDGET_DEFAULTS 同源，2026-12-16）");
  assert.match(src, /sessionBudgetLimits\(\)\.maxLive/, "缺省值单一真源");
  assert.match(src, /stewardMode \|\| reworkMode \|\| firstDispatchMode \? ceiling/, "steward/rework/first-dispatch 不受 lane target 约束");
});

// 安排任务制度：rework > steward > first_dispatch > pool；同档按待办卡数降序
test("任务排序制度：跨 change 优先级（模式档位）", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  // 档位表单一真源在 lib/tide-pool.js（add-tide-work-pool-ordering 2.2）：
  // drive 只 import，不再自带字面量——与卡判据 mode-rank-single-source 同形。
  assert.match(src, /import \{ MODE_RANK \} from "\.\.\/lib\/tide-pool\.js"/, "档位表从共享模块导入");
  assert.doesNotMatch(src, /const MODE_RANK = \{/, "drive 不自带档位表");
  const pool = (await import("node:fs")).readFileSync(new URL("../lib/tide-pool.js", import.meta.url), "utf8");
  assert.match(pool, /rework:\s*0[\s\S]{0,80}steward:\s*1[\s\S]{0,80}pool:\s*3/, "共享模块里有档位表");
  assert.match(src, /pendingOf\.get\(b\.changeId\)/, "同档按待办数");
});

// verdict-row block（23:48 add-ops 实测）：卡 ready 但 wave_reviews=block 也是 rework
test("rework 触发：卡 ready + wave_reviews verdict=block（卡级 gate 不 block 的形态）", async () => {
  const { planRound } = await import("./tide-drive.mjs");
  const changes = [{
    changeId: "c-verdict-block",
    cards: [{ taskId: "bl-c--2.1", status: "ready", kind: "review" }],
    implementIds: ["bl-c--1.1"],
    reviewVerdict: "block",
  }];
  const { launch } = planRound({ changes, rework: true });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "rework");
  // 负例：pass 判词不触发
  const neg = planRound({ changes: [{ ...changes[0], reviewVerdict: "pass" }], rework: true });
  assert.equal(neg.launch.length, 0);
});

test("rework 正例：判官卡 done + 最新 wave_reviews=block + implement 已 done → 重开 done 实现卡", async () => {
  const { planRound } = await import("./tide-drive.mjs");
  const changes = [{
    changeId: "c-done-judge",
    cards: [
      { taskId: "bl-c-done-judge--1.1", status: "done", kind: "implement" },
      { taskId: "bl-c-done-judge--2.1", status: "done", kind: "review" },
      { taskId: "bl-c-done-judge--merge", status: "blocked", kind: "review" },
    ],
    implementIds: [],
    doneImplementIds: ["bl-c-done-judge--1.1"],
    reviewVerdict: "block",
  }];
  const { launch } = planRound({ changes, rework: true });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "rework");
  assert.deepEqual(launch[0].redo, ["bl-c-done-judge--1.1"]);
  // 负例：最新判词 pass 不触发
  const neg = planRound({ changes: [{ ...changes[0], reviewVerdict: "pass" }], rework: true });
  assert.equal(neg.launch.length, 0);
});

test("rework 负例：blocked 判官卡只因 CI 失败/未知（外部等待）→ 不触发 rework", async () => {
  const { reworkDecisionOf } = await import("./tide-drive.mjs");
  const change = {
    changeId: "c-ci-only-block",
    cards: [{ taskId: "bl-c--review-verify", status: "blocked", kind: "verify", gateVerdict: "block" }],
    blockedJudgement: [{ taskId: "bl-c--review-verify", status: "ready", kind: "verify", gateVerdict: "block" }],
    implementIds: ["bl-c--1.1"],
    reviewVerdict: "block",
  };
  const infraOnlyOf = (taskId) => taskId === "bl-c--review-verify";
  const waiting = reworkDecisionOf(change, { infraOnlyOf });
  assert.equal(waiting.eligible, false, "只有 CI 阻断是外部等待，不得 force-redo 实施卡");
  const actionable = reworkDecisionOf(change, { infraOnlyOf: () => false });
  assert.equal(actionable.eligible, true, "同行有真实 fail 时仍按返工处理");
  assert.deepEqual(actionable.redo, ["bl-c--1.1"]);
});

test("failed 卡可见：失败的实施/判官卡进入 pool；失败 merge 卡在 admit 通过时进入 steward", async () => {
  const { planRound } = await import("./tide-drive.mjs");
  const { launch: poolLaunch } = planRound({
    changes: [{ changeId: "c-failed", cards: [{ taskId: "bl-c-failed--1.1", status: "failed", kind: "implement" }], admitOk: false }],
  });
  assert.equal(poolLaunch.length, 1);
  assert.equal(poolLaunch[0].mode, "pool");
  const { launch: stewardLaunch } = planRound({
    steward: true,
    changes: [{ changeId: "c-merge", admitOk: true, cards: [{ taskId: "bl-c-merge--merge", status: "failed", kind: "review" }] }],
  });
  assert.equal(stewardLaunch.length, 1);
  assert.equal(stewardLaunch[0].mode, "steward");
  const { launch: blockedSteward } = planRound({
    steward: true,
    changes: [{ changeId: "c-merge2", admitOk: true, cards: [{ taskId: "bl-c-merge2--merge", status: "blocked", kind: "review" }] }],
  });
  assert.equal(blockedSteward.length, 1);
  assert.equal(blockedSteward[0].mode, "steward");
});

// b7 23:58：自动轮绝不重开 done 卡；judgement block 而无非 done 实现卡 → 只 requeue 判官
test("pool 分支：blocked judgement 且无非 done implement → 走 pool 不 force-redo", async () => {
  const { planRound } = await import("./tide-drive.mjs");
  const changes = [{
    changeId: "c-judge-only",
    cards: [{ taskId: "bl-c-judge-only--3.1", status: "offered", kind: "verify" }],
    implementIds: [], // 全部 done（构造层已排除 done）
    blockedJudgement: [{ taskId: "bl-c-judge-only--3.1", status: "offered", kind: "verify" }],
  }];
  const { launch } = planRound({ changes });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "pool");
  assert.equal(launch[0].redo, undefined);
});

// ── expedite ordering (user 2026-12-13:「任务池没有加急的概念吗？」) ──────────
test("加急：同一模式带内 priority 高的 change 排前（正例）", async () => {
  const { rankDispatchable } = await import("./tide-drive.mjs");
  const ranked = rankDispatchable([
    { changeId: "normal-a", mode: "pool", priority: 0 },
    { changeId: "urgent-b", mode: "pool", priority: 10 },
    { changeId: "normal-c", mode: "pool", priority: 0 },
  ]);
  assert.equal(ranked[0].changeId, "urgent-b");
});

test("加急不跨模式：rework 永远先于加急的 pool（负例——加急不能破坏返工优先）", async () => {
  const { rankDispatchable } = await import("./tide-drive.mjs");
  const ranked = rankDispatchable([
    { changeId: "urgent-pool", mode: "pool", priority: 99 },
    { changeId: "plain-rework", mode: "rework", priority: 0 },
  ]);
  assert.equal(ranked[0].changeId, "plain-rework");
});

test("降级：负 priority 排在同模式最后", async () => {
  const { rankDispatchable } = await import("./tide-drive.mjs");
  const ranked = rankDispatchable([
    { changeId: "deferred", mode: "pool", priority: -5 },
    { changeId: "normal", mode: "pool", priority: 0 },
  ]);
  assert.equal(ranked[0].changeId, "normal");
});

test("缺 priority 字段按 0 处理（真实旧行都是 DEFAULT 0）", async () => {
  const { rankDispatchable } = await import("./tide-drive.mjs");
  const ranked = rankDispatchable([
    { changeId: "old-row", mode: "pool" },
    { changeId: "expedited", mode: "pool", priority: 3 },
  ]);
  assert.equal(ranked[0].changeId, "expedited");
});

// ── tide-priority-crosses-rank：operator band 跨 MODE_RANK 层 ────────────────
test("priority=200 的 pool 卡越过 rework 卡（跨层正例）", async () => {
  const { rankDispatchable } = await import("./tide-drive.mjs");
  const ranked = rankDispatchable([
    { changeId: "plain-rework", mode: "rework", priority: 0 },
    { changeId: "urgent-pool", mode: "pool", priority: 200 },
  ]);
  assert.equal(ranked[0].changeId, "urgent-pool");
});

test("priority=50 (<floor 100) 不跨层：rework 仍先（回归负例）", async () => {
  const { rankDispatchable } = await import("./tide-drive.mjs");
  const ranked = rankDispatchable([
    { changeId: "near-pool", mode: "pool", priority: 50 },
    { changeId: "plain-rework", mode: "rework", priority: 0 },
  ]);
  assert.equal(ranked[0].changeId, "plain-rework");
});

test("operator band 内按 priority 排序（200 > 0 同 mode 仍成立）", async () => {
  const { rankDispatchable } = await import("./tide-drive.mjs");
  const ranked = rankDispatchable([
    { changeId: "cross-pool", mode: "rework", priority: 0 },
    { changeId: "big-pool", mode: "pool", priority: 200 },
    { changeId: "small-pool", mode: "pool", priority: 100 },
  ]);
  assert.equal(ranked[0].changeId, "big-pool");
  assert.equal(ranked[1].changeId, "small-pool");
});

test("launchLineOf 跨层行带 [cross-rank] 标记", async () => {
  const { launchLineOf } = await import("./tide-drive.mjs");
  assert.match(launchLineOf({ changeId: "x", mode: "pool", priority: 200 }), /\[cross-rank\]$/);
  assert.doesNotMatch(launchLineOf({ changeId: "y", mode: "pool", priority: 50 }), /cross-rank/);
});

test("prioritizeNote 200 报跨层、50 报同层且不含「跨层」", async () => {
  const { prioritizeNote } = await import("./tide-drive.mjs");
  assert.match(prioritizeNote(200), /跨层生效/);
  const near = prioritizeNote(50);
  assert.match(near, /同层提前/);
  assert.doesNotMatch(near, /跨层/);
});

test("tasks.yaml 声明 priority 即可加急（plan → card → ledger 全链）", async () => {
  const { normalizeTaskPlan } = await import("../server/tide-task-plan.js");
  const raw = { tasks: [{ id: "1.1", kind: "implement", role: "tide-implementer", change: "demo", priority: 7, files: ["a.js"], acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] }] };
  const plan = normalizeTaskPlan(raw);
  assert.equal(plan.errors.length, 0, JSON.stringify(plan.errors));
  assert.equal(plan.tasks[0].priority, 7);
});

test("首派 priority：无账本卡时从 tasks.yaml 取 MAX(card.priority)，有卡时账本优先", async () => {
  const { changePriorityOf } = await import("./tide-drive.mjs");
  const plan = { tasks: [{ priority: 120 }, { priority: 200 }, {}] };
  // 无账本卡（neverRegistered 首派）→ 读计划里的最高优先级
  assert.deepEqual(changePriorityOf({ ledgerCount: 0, ledgerPriority: 0, plan }), { priority: 200, source: "plan" });
  // 已有账本卡（哪怕全 0）→ 账本 MAX 权威，不被静态计划覆盖
  assert.deepEqual(changePriorityOf({ ledgerCount: 2, ledgerPriority: 0, plan }), { priority: 0, source: "ledger" });
  assert.deepEqual(changePriorityOf({ ledgerCount: 1, ledgerPriority: 50, plan }), { priority: 50, source: "ledger" });
  // 计划缺失 → 0，不抛
  assert.deepEqual(changePriorityOf({ ledgerCount: 0, ledgerPriority: 0, plan: null }), { priority: 0, source: "plan" });
});

test("未声明 priority 默认 0（旧计划字节不变）", async () => {
  const { normalizeTaskPlan } = await import("../server/tide-task-plan.js");
  const raw = { tasks: [{ id: "1.1", kind: "implement", role: "tide-implementer", change: "demo", files: ["a.js"], acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] }] };
  const plan = normalizeTaskPlan(raw);
  assert.equal(plan.tasks[0].priority, 0);
});

// ── 创建时强制声明（12-13 事故的机制化：用户要求「创建就带 priority 和难度预估」）──
test("负例: implement 卡无 files 被拒（空白名单 = 判不了 + 分档看不见体量）", async () => {
  const { normalizeTaskPlan } = await import("../server/tide-task-plan.js");
  const raw = { tasks: [{ id: "1.1", kind: "implement", change: "demo", files: [], acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] }] };
  const plan = normalizeTaskPlan(raw);
  assert.ok(plan.errors.some((e) => e.code === "files_required"), JSON.stringify(plan.errors));
});

test("负例: priority 非数字被拒（旧注释声称有此校验，实际不存在）", async () => {
  const { normalizeTaskPlan } = await import("../server/tide-task-plan.js");
  const raw = { tasks: [{ id: "1.1", kind: "implement", change: "demo", files: ["a.js"], priority: "urgent", acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] }] };
  const plan = normalizeTaskPlan(raw);
  assert.ok(plan.errors.some((e) => e.code === "priority_invalid"), JSON.stringify(plan.errors));
});

test("负例: 声明未知 harness 被拒（没有 spawn spec 的 harness 起不来）", async () => {
  const { normalizeTaskPlan } = await import("../server/tide-task-plan.js");
  const raw = { tasks: [{ id: "1.1", kind: "implement", change: "demo", files: ["a.js"], harness: "gpt99", acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] }] };
  const plan = normalizeTaskPlan(raw);
  assert.ok(plan.errors.some((e) => e.code === "harness_unknown"), JSON.stringify(plan.errors));
});

test("负例: 跨家族 model 被拒（fable 发给 doubao = 1 秒死，本周两次实证）", async () => {
  const { normalizeTaskPlan } = await import("../server/tide-task-plan.js");
  const raw = { tasks: [{ id: "1.1", kind: "implement", change: "demo", files: ["a.js"], harness: "doubao", model: "fable", acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] }] };
  const plan = normalizeTaskPlan(raw);
  assert.ok(plan.errors.some((e) => e.code === "model_mismatch"), JSON.stringify(plan.errors));
});

test("harness 友好名 claude 在 catalog 派生集合下仍通过（别名不因改名变红）", async () => {
  const { normalizeTaskPlan } = await import("../server/tide-task-plan.js");
  const raw = { tasks: [{ id: "1.1", kind: "implement", change: "demo", files: ["a.js"], harness: "claude", model: "fable", acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] }] };
  const plan = normalizeTaskPlan(raw);
  assert.equal(plan.errors.length, 0, JSON.stringify(plan.errors));
});

test("正例: harness+model+priority 全链进 spec（此前 planCardSpecs 静默丢弃三个字段）", async () => {
  const { validateTaskPlan, planCardSpecs } = await import("../server/tide-task-plan.js");
  const plan = validateTaskPlan({ tasks: [{ id: "1.1", kind: "implement", change: "demo", harness: "codex", model: "smart", priority: 9, files: ["a.js"], acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }] }] }, { changeId: "demo" });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const [spec] = planCardSpecs({ plan, changeId: "demo" });
  assert.equal(spec.harness, "codex");
  assert.equal(spec.model, "smart");
  assert.equal(spec.priority, 9);
});

test("plan-gap 救援：plan 声明但台账缺行的卡触发 first_dispatch（三死锁 change 实测形态）", async () => {
  const { launch, skip } = planRound({
    changes: [
      {
        changeId: "tide-steward-agent-execution",
        // 实现卡 done、merge 卡 blocked、review 卡（2.1）台账里根本没有行。
        cards: [
          { taskId: "bl-tide-steward-agent-execution--1.1", status: "done", kind: "implement" },
          { taskId: "bl-tide-steward-agent-execution--merge", status: "blocked", kind: "review" },
        ],
        planGaps: ["bl-tide-steward-agent-execution--2.1"],
        archived: null,
        admitOk: false,
      },
    ],
  });
  const rescue = launch.find((l) => l.changeId === "tide-steward-agent-execution");
  assert.ok(rescue, `plan-gap change must launch (got ${JSON.stringify({ launch, skip })}): admit can never pass while a declared card has no row, and no other round heals it`);
  assert.equal(rescue.mode, "first_dispatch");
  assert.deepEqual(rescue.planGaps, ["bl-tide-steward-agent-execution--2.1"]);
});

test("plan-gap 负例：无缺行时不走救援分支", async () => {
  const { launch } = planRound({
    changes: [
      {
        changeId: "healthy-change",
        cards: [{ taskId: "bl-healthy-change--1.1", status: "done", kind: "implement" }],
        planGaps: [],
        archived: null,
        admitOk: true,
      },
    ],
  });
  assert.equal(launch.filter((l) => l.changeId === "healthy-change" && l.mode === "first_dispatch").length, 0, "no gap → never first_dispatch");
});

test("rework 轮：陈旧的 blocked implement 卡触发返工（死锁形态：ci 旧红判据钉住）", async () => {
  const old = Date.now() - 2 * 60 * 60 * 1000; // 2h 前 blocked
  const { launch } = planRound({
    rework: true,
    changes: [
      {
        changeId: "add-worktree-lifecycle",
        cards: [
          { taskId: "bl-add-worktree-lifecycle--1.1", status: "blocked", kind: "implement", updatedAt: old },
          { taskId: "bl-add-worktree-lifecycle--2.1", status: "blocked", kind: "review", updatedAt: old },
        ],
        implementIds: [],
        archived: null,
        admitOk: false,
      },
    ],
  });
  const r = launch.find((l) => l.changeId === "add-worktree-lifecycle");
  assert.ok(r, "stale blocked implement card must trigger rework");
  assert.equal(r.mode, "rework");
  assert.ok(r.redo.includes("bl-add-worktree-lifecycle--1.1"), `redo must include the stale implement card (got ${JSON.stringify(r.redo)})`);
});

test("rework 轮负例：刚 blocked（<45min）的 implement 卡不触发返工", async () => {
  const fresh = Date.now() - 5 * 60 * 1000; // 5min 前
  const { launch } = planRound({
    rework: true,
    changes: [
      {
        changeId: "young-change",
        cards: [{ taskId: "bl-young-change--1.1", status: "blocked", kind: "implement", updatedAt: fresh }],
        implementIds: [],
        archived: null,
        admitOk: false,
      },
    ],
  });
  assert.equal(launch.filter((l) => l.changeId === "young-change").length, 0, "a fresh block is not stale yet");
});

test("escalate 负例：无返工史的判词对不许拦截（rework 必须先跑一次）", async () => {
  const old = Date.now() - 3 * 60 * 60 * 1000;
  const { launch } = planRound({
    rework: true,
    changes: [{
      changeId: "add-worktree-lifecycle",
      cards: [{ taskId: "bl-add-worktree-lifecycle--1.1", status: "blocked", kind: "implement", updatedAt: old }],
      implementIds: [],
      archived: null,
      admitOk: false,
      judgementPending: true,
      streak: { taskId: "bl-add-worktree-lifecycle--2.1", verdict: "block", count: 2, firstAt: old, lastAt: old, treeChangedSince: false, reworkAttempted: false },
    }],
  });
  const modes = launch.map((l) => l.mode);
  assert.ok(!modes.includes("escalate"), `must NOT escalate before any rework attempt (got ${JSON.stringify(launch)})`);
  assert.ok(modes.includes("rework"), "the stale-blocked implement rescue must get the round instead");
});

test("escalate 正例：返工过且判词依旧重复 → escalate（原语义保留）", async () => {
  const old = Date.now() - 3 * 60 * 60 * 1000;
  const { launch } = planRound({
    rework: true,
    changes: [{
      changeId: "stuck-change",
      cards: [{ taskId: "bl-stuck-change--1.1", status: "done", kind: "implement", updatedAt: old }],
      implementIds: [],
      archived: null,
      admitOk: false,
      judgementPending: true,
      streak: { taskId: "bl-stuck-change--2.1", verdict: "block", count: 3, firstAt: old, lastAt: old, treeChangedSince: false, reworkAttempted: true },
    }],
  });
  assert.ok(launch.some((l) => l.mode === "escalate"), `repeated verdict AFTER rework must escalate (got ${JSON.stringify(launch)})`);
});

// ── sqlite3-CLI field separators (2026-12-14 实际缺陷：aging 恒为 0) ──────────
// The lastLaunchedOf probe once joined two fields with char(31). The sqlite3
// CLI renders control characters as caret notation, so char(31) arrives as the
// TWO bytes "^_" and `split("\x1f")` never matched: every change read as
// "never launched", aging was a constant, and the pending-count tiebreak gave
// the top slice to the MOST-blocked changes — the three oldest starved cards
// lost every rework round for 9-37h. This test goes through the REAL CLI (a
// better-sqlite3 test would keep passing while production stayed broken).
test("CLI 探针分隔符可切：tab 保留、char(31) 随平台变形（缺陷复现 + 修复判据）", async () => {
  const { execFileSync } = await import("node:child_process");
  const run = (sep) => execFileSync("sqlite3", [":memory:", `SELECT 'a' || char(${sep}) || 'b'`], { encoding: "utf8" }).trimEnd();
  // 修复依赖的唯一判据：tab 经 CLI 原样输出。
  assert.equal(run(9), "a\tb", "tab must survive the CLI verbatim");
  // char(31) 的 CLI 渲染是平台相关的（macOS sqlite 3.51 渲染 `^_`，Ubuntu runner
  // 输出裸 \x1f —— 2026-12-14 CI shard 1 实证）——所以它不是可断言的判据，
  // 只记录「它不稳定」这个事实本身：这正是不能用控制字符做分隔符的原因。
  const ctl = run(31);
  assert.ok(ctl === "a^_b" || ctl === "a\x1fb", `char(31) renders platform-dependently (got ${JSON.stringify(ctl)}) — never use it as a separator`);
});

// ── tide-rework-inline-priority (user 2026-12-15 06:15:「修打回的 priority 该更高」) ──
// MODE_RANK.rework = 0 只在同一轮 rankDispatchable 内生效，而 rework 被拆成
// 独立轮 (3min/limit 10)、主轮 15s 一拍——修旧活比发新活慢 12 倍。
// 判据都落在「主轮真的产出的那个 slice」上：只断言 ranked 数组不算数，截断是
// launcher 自己做的（sliceRound），rework 被截掉就白说。
const REWORK_SHAPE = (id) => ({
  changeId: id,
  archived: null,
  admitOk: false,
  cards: [
    { taskId: `bl-${id}--1.1`, status: "ready", kind: "implement", updatedAt: 0 },
    { taskId: `bl-${id}--2.1`, status: "blocked", kind: "review", updatedAt: Date.now() },
  ],
  implementIds: [`bl-${id}--1.1`],
});
// pool 候选故意带更多待办卡（4 > 2）：按 pending 数排会把 pool 排前面，
// 所以「rework 仍在前」只能是 MODE_RANK 生效，不是碰巧。
const POOL_SHAPE = (id) => ({
  changeId: id,
  archived: null,
  admitOk: false,
  cards: Array.from({ length: 4 }, (_, i) => ({ taskId: `bl-${id}--${i + 1}.1`, status: "ready", kind: "implement", updatedAt: 0 })),
  implementIds: [],
});

test("mixed-rank：rework×2 + pool×3、limit 3 → 主轮 slice 里 rework 全在且全在 pool 之前", async () => {
  const { planRound, rankDispatchable, sliceRound } = await import("./tide-drive.mjs");
  const changes = [REWORK_SHAPE("rw-a"), REWORK_SHAPE("rw-b"), POOL_SHAPE("pl-c"), POOL_SHAPE("pl-d"), POOL_SHAPE("pl-e")];
  const { launch } = planRound({ changes, inlineRework: true });
  assert.equal(launch.filter((l) => l.mode === "rework").length, 2, `主轮必须自己产出 2 个 rework 候选（got ${JSON.stringify(launch)}）`);
  assert.equal(launch.filter((l) => l.mode === "pool").length, 3);
  const ranked = rankDispatchable(launch, {
    pendingOf: new Map(changes.map((c) => [c.changeId, c.cards.length])),
    lastLaunchedOf: new Map(),
    now: Date.now(),
  });
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 3, free: 99 });
  assert.equal(planned.length, 3, "limit 3 就是 3 条 launch");
  assert.deepEqual(planned.slice(0, 2).map((p) => p.mode), ["rework", "rework"], `slice 头两条必须是 rework（got ${JSON.stringify(planned.map((p) => `${p.changeId}|${p.mode}`))}）`);
  const reworkIds = new Set(["rw-a", "rw-b"]);
  assert.deepEqual(new Set(planned.filter((p) => p.mode === "rework").map((p) => p.changeId)), reworkIds, "两个 rework 候选都得进 slice，不许被 pool 的待办数挤掉");
  const lastRework = Math.max(...planned.map((p, i) => (p.mode === "rework" ? i : -1)));
  const firstPool = planned.findIndex((p) => p.mode === "pool");
  assert.ok(lastRework < firstPool, `rework 候选必须全部先于 pool（rework 末位 ${lastRework} vs pool 首位 ${firstPool}）`);
  // 静默失效律：被截掉的 pool 候选必须是具名 skip，不许无声消失。
  assert.equal(capacityDeferred.length, 2);
  for (const d of capacityDeferred) {
    assert.ok(!reworkIds.has(d.changeId), `rework 候选不得落进 capacity skip（got ${d.changeId}）`);
    assert.match(d.reason, /no free slot this round/, `skip 行必须具名（got ${d.reason}）`);
  }
});

test("mixed-rank 负例：判词卡全 done 的 change 只产 pool 候选（不误伤健康 change）", async () => {
  const { planRound } = await import("./tide-drive.mjs");
  const healthy = {
    changeId: "healthy-change",
    archived: null,
    admitOk: false,
    cards: [
      { taskId: "bl-healthy-change--1.1", status: "ready", kind: "implement", updatedAt: 0 },
      { taskId: "bl-healthy-change--2.1", status: "done", kind: "review", updatedAt: 0 },
    ],
    implementIds: ["bl-healthy-change--1.1"],
    reviewVerdict: "pass",
  };
  const { launch } = planRound({ changes: [healthy], inlineRework: true });
  assert.deepEqual(launch.map((l) => l.mode), ["pool"], `无 blocked 判词就只能走 pool（got ${JSON.stringify(launch)}）`);
});

test("mixed-rank：inline 腿与 --rework 轮同一谓词；唯一差别是无 redo 目标时留在 pool 档", async () => {
  const { planRound } = await import("./tide-drive.mjs");
  // ① 有 redo 目标的形状：两轮必须给出同一个 mode 与同一组 redo（一条真源）。
  const withTargets = REWORK_SHAPE("same-pred");
  const dedicated = planRound({ changes: [structuredClone(withTargets)], rework: true }).launch;
  const inline = planRound({ changes: [structuredClone(withTargets)], inlineRework: true }).launch;
  assert.equal(dedicated.length, 1);
  assert.equal(inline.length, 1);
  assert.equal(inline[0].mode, dedicated[0].mode, "同形状 change 两轮必须同判");
  assert.deepEqual(inline[0].redo, dedicated[0].redo);
  // ② 只重跑判官的形状（blocked 判词、无 implement 卡）：rework 轮仍可派，
  //    inline 腿让回 pool 档——这是刻意的 inline-only 差异（b7 23:58：绝不 force-redo
  //    done 卡，重跑判官是 pool 的活），钉住它，免得日后被当成 bug 改掉。
  const judgeOnly = {
    changeId: "judge-only",
    archived: null,
    admitOk: false,
    cards: [{ taskId: "bl-judge-only--3.1", status: "ready", kind: "verify", updatedAt: 0 }],
    implementIds: [],
    blockedJudgement: [{ taskId: "bl-judge-only--3.1", status: "ready", kind: "verify" }],
  };
  assert.equal(planRound({ changes: [structuredClone(judgeOnly)], rework: true }).launch[0].mode, "rework");
  assert.equal(planRound({ changes: [structuredClone(judgeOnly)], inlineRework: true }).launch[0].mode, "pool");
});

test("mixed-rank 接线：main() 主轮开 inline 腿、plan-gap 救援仍压过 rework、截断走 sliceRound", async () => {
  const { planRound } = await import("./tide-drive.mjs");
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  assert.match(src, /const inlineRework = !reworkMode && !stewardMode && !firstDispatchMode/, "主轮（非 --rework/--steward/--first-dispatch）必须开 inline 腿");
  assert.match(src, /planRound\(\{ changes, rework: reworkMode, inlineRework,/, "inline 腿必须真接进 planRound");
  assert.match(src, /sliceRound\(\{ ranked: filtered, limit, free \}\)/, "截断必须走 sliceRound（判据与 launch 同一条路径）");
  assert.match(src, /if \(dispatchStrategy\.publishesPlan && !dryRun\)/, "dry-run 不应写 pull-plan（测试不得污染生产计划文件）");
  assert.match(src, /'ready','queued','offered','blocked'/, "主轮台账清单要能看见只有 blocked 行的 change");
  // plan-gap 救援压过 rework：声明了却没台账行的卡不修永远 admit 不过。
  const { launch } = planRound({
    changes: [{ ...REWORK_SHAPE("gap-and-blocked"), planGaps: ["bl-gap-and-blocked--9.1"] }],
    inlineRework: true,
  });
  assert.equal(launch[0].mode, "first_dispatch", `救援优先于 rework（got ${JSON.stringify(launch)}）`);
});

// ── gate epoch: requeue invalidates the stale verdict (2026-12-15 实测 deepen) ──
test("latestGateEvent: requeue 之后的旧 gate 不再算数（负例：无 requeue 时照常返回）", async () => {
  const { latestGateEvent } = await import("./tide.mjs");
  const gate = { kind: "task.gate", detail: { verdict: "unknown", missing: ["ci"], checks: [] } };
  const requeue = { kind: "task.requeue", detail: { from: "ready", to: "ready", reason: "fix" } };
  // no requeue → gate returned
  assert.deepEqual(latestGateEvent([gate])?.missing, ["ci"]);
  // requeue AFTER gate → null (stale verdict must not suppress dispatch)
  assert.equal(latestGateEvent([gate, requeue]), null);
  // gate AFTER requeue (fresh judgement) → returned
  const gate2 = { kind: "task.gate", detail: { verdict: "pass", missing: [], checks: [] } };
  assert.deepEqual(latestGateEvent([gate, requeue, gate2])?.missing, []);
});

// ── 2026-12-20: deferred pull-plan entries must keep their launch shape ──────
test("sliceRound: 无空槽时 capacityDeferred 保留 rework 的 mode/redo/priority（不静默降级 pool）", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "rw-a", mode: "rework", priority: 120, redo: ["bl-rw-a--1.1"] },
    { changeId: "rw-b", mode: "rework", priority: 80, redo: ["bl-rw-b--2.1", "bl-rw-b--1.2"] },
    { changeId: "pl-c", mode: "pool", priority: 10 },
  ];
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 6, free: 0 });
  assert.equal(planned.length, 0, "free=0 时没有名额");
  assert.equal(capacityDeferred.length, 3);
  const byId = Object.fromEntries(capacityDeferred.map((d) => [d.changeId, d]));
  assert.equal(byId["rw-a"].mode, "rework");
  assert.deepEqual(byId["rw-a"].redo, ["bl-rw-a--1.1"]);
  assert.equal(byId["rw-a"].priority, 120);
  assert.equal(byId["rw-b"].mode, "rework");
  assert.deepEqual(byId["rw-b"].redo, ["bl-rw-b--2.1", "bl-rw-b--1.2"]);
  assert.equal(byId["pl-c"].mode, "pool");
  assert.match(byId["rw-a"].reason, /no free slot this round/);
});

// ── fix-slice-operator-band 1.1（2026-12-20 `tide drive --dry-run --json` 实测）──
// rankDispatchable 已把操作者显式 priority 做成第一键（band-0 越过 mode 层），
// 但 sliceRound 随后按类别重排（rescues → rework → others），band 只在 others
// 内部生效：priority=200 的卡在 free=33 时仍排第 6（前 4 个 plan-gap rescue +
// 2 个 rework）。本组钉住"分名额时不许把 band 丢掉"，顺序 rescue → band-0 →
// rework → 其余。
const OPERATOR_BAND_REASON = /operator_band_out_of_slots/;

test("operator band 名额：priority=200 的 pool 卡排在 rework 之前（越过类别重排）", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "op-urgent", mode: "pool", priority: 200 }, // band-0，ranked 首位
    { changeId: "rw-a", mode: "rework", priority: 0 },
    { changeId: "rw-b", mode: "rework", priority: 0 },
    { changeId: "pl-c", mode: "pool", priority: 0 },
  ];
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 3, free: 99 });
  const opIdx = planned.findIndex((p) => p.changeId === "op-urgent");
  const firstRework = planned.findIndex((p) => p.mode === "rework");
  assert.ok(opIdx >= 0, `band-0 卡必须在 slice 里（got ${JSON.stringify(planned.map((p) => `${p.changeId}|${p.mode}`))}）`);
  assert.ok(firstRework >= 0, "rework 至少保留 1 个名额（不许被 band-0 饿死）");
  assert.ok(opIdx < firstRework, `band-0 必须排在 rework 之前（op@${opIdx} vs rework@${firstRework}）`);
  assert.equal(planned.length, 3, "limit 3 就是 3 条 launch");
  // 名额守恒：planned + deferred 覆盖全部候选，不静默丢
  assert.equal(planned.length + capacityDeferred.length, ranked.length);
});

test("operator band 名额负例：band-0 为空时分配与改动前逐项一致", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "rw-a", mode: "rework", priority: 10 },
    { changeId: "rw-b", mode: "rework", priority: 10 },
    { changeId: "rw-c", mode: "rework", priority: 10 },
    { changeId: "pl-d", mode: "pool", priority: 5 },
    { changeId: "pl-e", mode: "pool", priority: 5 },
  ];
  // 改动前的公式（cap 直接分给 rework/others）：limit 3、share 0.5 →
  // cap=3、poolFloor=floor(3*0.5)=1、reworkCap=min(3, 3-1, 3)=2
  // → planned [rw-a, rw-b, pl-d]、deferred [rw-c, pl-e]。
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 3, free: 99 });
  assert.deepEqual(planned.map((p) => `${p.changeId}|${p.mode}`), ["rw-a|rework", "rw-b|rework", "pl-d|pool"]);
  assert.deepEqual(capacityDeferred.map((p) => p.changeId), ["rw-c", "pl-e"]);
  for (const d of capacityDeferred) assert.match(d.reason, /no free slot this round/);
});

test("operator band 名额：band-0 吃满名额时给 rework 让 1 个，溢出项具名 operator_band_out_of_slots", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "op-a", mode: "pool", priority: 200 },
    { changeId: "op-b", mode: "pool", priority: 150 },
    { changeId: "rw-c", mode: "rework", priority: 0, redo: ["bl-rw-c--1.1"] },
  ];
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 2, free: 99 });
  assert.deepEqual(planned.map((p) => `${p.changeId}|${p.mode}`), ["op-a|pool", "rw-c|rework"], "band-0 吃满 cap 时让出 1 个给 rework，不许把 rework 归零");
  assert.deepEqual(capacityDeferred.map((p) => p.changeId), ["op-b"]);
  assert.match(capacityDeferred[0].reason, OPERATOR_BAND_REASON, `被挤掉的 band-0 必须具名（got ${capacityDeferred[0].reason}）`);
  // deferred 保留 launch 形状（mode/priority），不静默降级成 pool
  assert.equal(capacityDeferred[0].mode, "pool");
  assert.equal(capacityDeferred[0].priority, 150);
});

test("operator band 名额：plan-gap 救援仍压过 band-0（顺序 rescue → band-0 → rework）", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "op-urgent", mode: "pool", priority: 200 },
    { changeId: "gap-x", mode: "first_dispatch", priority: 0, planGaps: ["bl-gap-x--1.1"] },
    { changeId: "rw-y", mode: "rework", priority: 0 },
  ];
  const { planned } = sliceRound({ ranked, limit: 3, free: 99 });
  assert.deepEqual(planned.map((p) => p.changeId), ["gap-x", "op-urgent", "rw-y"], "救火仍是最优先，band-0 只能插在它之后");
});

test("operator band 名额：band-0 里已含 rework 时不再额外让名额（不重复让两次）", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "op-pool", mode: "pool", priority: 200 },
    { changeId: "op-rw", mode: "rework", priority: 150, redo: ["bl-op-rw--1.1"] },
    { changeId: "rw-normal", mode: "rework", priority: 0 },
  ];
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 2, free: 99 });
  // band-0 两条（op-pool + op-rw）吃满 cap=2；因为其中 op-rw 本身就是一个 rework
  // 名额，「给 rework 让 1 个」不该再触发——否则等于让两次，把操作者点名的卡挤掉。
  assert.deepEqual(planned.map((p) => `${p.changeId}|${p.mode}`), ["op-pool|pool", "op-rw|rework"]);
  assert.ok(planned.some((p) => p.mode === "rework"), "rework 没被饿死（band-0 内的 rework 就占了名额）");
  assert.deepEqual(capacityDeferred.map((p) => p.changeId), ["rw-normal"]);
  // 这条是被名额挤掉的普通 rework，不是 band-0 溢出 → 文案不该变成 operator_band_out_of_slots
  assert.match(capacityDeferred[0].reason, /no free slot this round/);
  assert.doesNotMatch(capacityDeferred[0].reason, OPERATOR_BAND_REASON);
});

test("operator band 名额：share=0 时 band-0 非空仍给 rework 保底 1 个", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "op-urgent", mode: "pool", priority: 200 },
    { changeId: "rw-a", mode: "rework", priority: 0, redo: ["bl-rw-a--1.1"] },
  ];
  // reworkShare=0 时原公式 poolFloor=tail → reworkCap=0；band-0 非空必须把
  // rework 下限抬回 1（两个方向都不许饿死），顺序仍是 band-0 → rework。
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 2, free: 99, reworkShare: 0, operatorFloor: 100 });
  assert.deepEqual(planned.map((p) => `${p.changeId}|${p.mode}`), ["op-urgent|pool", "rw-a|rework"]);
  assert.equal(capacityDeferred.length, 0);
});

test("operator band 名额：band-0 小于 cap 时余下名额照旧按 reworkShare 下限保护分配", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "op-urgent", mode: "pool", priority: 200 },
    { changeId: "rw-a", mode: "rework", priority: 0 },
    { changeId: "rw-b", mode: "rework", priority: 0 },
    { changeId: "pl-c", mode: "pool", priority: 0 },
  ];
  // cap=4、band-0 只占 1 → tail=3；share=0.5 → poolFloor=floor(3*0.5)=1、
  // reworkCap=min(2, 3-1)=2、others 再补 1 → 与改动前的份额公式同形。
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 4, free: 99, reworkShare: 0.5, operatorFloor: 100 });
  assert.deepEqual(planned.map((p) => `${p.changeId}|${p.mode}`), ["op-urgent|pool", "rw-a|rework", "rw-b|rework", "pl-c|pool"]);
  assert.equal(capacityDeferred.length, 0);
});

test("operator band 名额：band-0 溢出且无 rework 时吃满 cap，溢出项具名且普通 deferred 文案不变", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "op-a", mode: "pool", priority: 200 },
    { changeId: "op-b", mode: "pool", priority: 150 },
    { changeId: "op-c", mode: "pool", priority: 120 },
    { changeId: "op-d", mode: "pool", priority: 110 },
    { changeId: "pl-x", mode: "pool", priority: 5 },
    { changeId: "pl-y", mode: "pool", priority: 5 },
  ];
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 3, free: 99, reworkShare: 0.5, operatorFloor: 100 });
  assert.deepEqual(planned.map((p) => p.changeId), ["op-a", "op-b", "op-c"], "无 rework 时 band-0 直接吃满 cap，不额外让位");
  const byId = Object.fromEntries(capacityDeferred.map((d) => [d.changeId, d]));
  assert.deepEqual(capacityDeferred.map((p) => p.changeId), ["op-d", "pl-x", "pl-y"]);
  assert.match(byId["op-d"].reason, OPERATOR_BAND_REASON, "被挤掉的 band-0 必须具名 operator_band_out_of_slots");
  assert.equal(byId["op-d"].mode, "pool");
  assert.equal(byId["op-d"].priority, 110);
  assert.match(byId["pl-x"].reason, /no free slot this round/);
  assert.doesNotMatch(byId["pl-x"].reason, OPERATOR_BAND_REASON, "非 band-0 的普通 deferred 不该被打上 band 原因");
  assert.equal(planned.length + capacityDeferred.length, ranked.length, "名额守恒：不静默丢");
});

test("operator band 名额：只剩 1 个名额时 rework 保底优先占它，band-0 具名让出（不饿死 rework）", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "op-only", mode: "pool", priority: 200 },
    { changeId: "rw-only", mode: "rework", priority: 0, redo: ["bl-rw-only--1.1"] },
  ];
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 1, free: 99, reworkShare: 0.5, operatorFloor: 100 });
  // cap=1：band-0 与 rework 下限保护冲突时后者优先（「两个方向都不许饿死」里
  // rework 有保底，band-0 下一拍 aging 仍排前面且本轮具名可见）。
  assert.deepEqual(planned.map((p) => `${p.changeId}|${p.mode}`), ["rw-only|rework"]);
  assert.deepEqual(capacityDeferred.map((p) => p.changeId), ["op-only"]);
  assert.match(capacityDeferred[0].reason, OPERATOR_BAND_REASON, "被名额挤掉的 band-0 必须具名 operator_band_out_of_slots");
  assert.equal(capacityDeferred[0].mode, "pool");
  assert.equal(capacityDeferred[0].priority, 200);
  assert.equal(planned.length + capacityDeferred.length, ranked.length, "名额守恒：不静默丢");
});

test("operator band 名额：低于 floor 的 priority 不进 band-0（floor 边界不被越过）", async () => {
  const { sliceRound } = await import("./tide-drive.mjs");
  const ranked = [
    { changeId: "near-floor", mode: "pool", priority: 99 }, // floor=100：差 1 仍属普通 pool
    { changeId: "rw-a", mode: "rework", priority: 0 },
    { changeId: "rw-b", mode: "rework", priority: 0 },
    { changeId: "pl-c", mode: "pool", priority: 0 },
  ];
  const { planned, capacityDeferred } = sliceRound({ ranked, limit: 3, free: 99, reworkShare: 0.5, operatorFloor: 100 });
  // band-0 为空 → 逐项回到原分配：rework 先吃 2 个、pool 拿 1 个（near-floor 是
  // ranked 首位但 below-floor 不跨层，所以在 others 内部按原顺序拿到 pool 名额，
  // pl-c 与任意 band 具名无关地被普通 deferred）。
  assert.deepEqual(planned.map((p) => `${p.changeId}|${p.mode}`), ["rw-a|rework", "rw-b|rework", "near-floor|pool"]);
  assert.deepEqual(capacityDeferred.map((p) => p.changeId), ["pl-c"]);
  assert.match(capacityDeferred[0].reason, /no free slot this round/);
  assert.doesNotMatch(capacityDeferred[0].reason, OPERATOR_BAND_REASON, "below-floor 落选不打 band 原因");
});

test("planBuildableOf: 没有 openspec/changes/<id> 目录的幽灵 change 被具名拒绝（测试夹具不得派发）", async () => {
  const { planBuildableOf } = await import("./tide-drive.mjs");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tide-drive-buildable-"));
  try {
    const ghost = planBuildableOf("phantom-change", { repo });
    assert.equal(ghost.ok, false);
    assert.match(ghost.reason, /change dir missing from repo/);
    fs.mkdirSync(path.join(repo, "openspec", "changes", "legacy-change"), { recursive: true });
    fs.writeFileSync(path.join(repo, "openspec", "changes", "legacy-change", "tasks.md"), "- [ ] one\n");
    assert.equal(planBuildableOf("legacy-change", { repo }).ok, true);
    // notes-only 残留目录（无 tasks.yaml / tasks.md）不得派发（tide-archive-sweep-durable-push 形态）
    fs.mkdirSync(path.join(repo, "openspec", "changes", "notes-only", "notes"), { recursive: true });
    const notesOnly = planBuildableOf("notes-only", { repo });
    assert.equal(notesOnly.ok, false);
    assert.match(notesOnly.reason, /neither tasks\.yaml nor tasks\.md/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("planRound: PG JSON needs 的阻塞前置（含传递闭包）触发 skip，tree 变化或无关 needs 则放行", () => {
  const cards = [
    { taskId: "bl-demo--1.1", status: "done", kind: "implement", needs: [] },
    { taskId: "bl-demo--1.2", status: "blocked", kind: "implement", needs: '["bl-demo--1.1"]' },
    { taskId: "bl-demo--3.1", status: "queued", kind: "implement", needs: '["bl-demo--1.2"]' },
    { taskId: "bl-demo--3.2", status: "queued", kind: "implement", needs: '["bl-demo--3.1"]' },
    { taskId: "bl-demo--merge", status: "queued", kind: "review", needs: '["bl-demo--3.2"]' },
  ];
  const change = {
    changeId: "demo",
    cards,
    blockedTaskIds: ["bl-demo--1.2"],
    treeChangedSince: false,
  };
  const blocked = planRound({ changes: [change] });
  assert.equal(blocked.launch.length, 0);
  assert.match(blocked.skip[0].reason, /blocked on blocked prerequisites/);

  const moved = planRound({ changes: [{ ...change, cards: structuredClone(cards), treeChangedSince: true }] });
  assert.equal(moved.launch.length, 1);
  assert.equal(moved.launch[0].mode, "pool");

  const ready = planRound({ changes: [{
    changeId: "ready-demo",
    cards: [
      { taskId: "bl-ready-demo--1.1", status: "blocked", kind: "implement", needs: '[]' },
      { taskId: "bl-ready-demo--2.1", status: "ready", kind: "implement", needs: '[]' },
    ],
    blockedTaskIds: ["bl-ready-demo--1.1"],
    treeChangedSince: false,
  }] });
  assert.equal(ready.launch.length, 1, "无阻塞 needs 的 ready 卡照常开工");
});

test("supersededCombinedJudgeIds: combined 判官计划里旧的分卡 review/verify id 被识别为过期行", async () => {
  const { supersededCombinedJudgeIds } = await import("./tide-drive.mjs");
  const plan = {
    reviewVerify: "combined",
    tasks: [
      { id: "1.1", kind: "implement" },
      { id: "2.1", kind: "review" },
      { id: "3.1", kind: "verify" },
    ],
  };
  assert.deepEqual([...supersededCombinedJudgeIds({ changeId: "demo", plan })].sort(), [
    "bl-demo--2.1",
    "bl-demo--3.1",
  ]);
  assert.equal(supersededCombinedJudgeIds({ changeId: "demo", plan: { tasks: plan.tasks } }).size, 0);
});

test("pull slot worker 起 lane 前必须合并 origin/main（不得跑钉死旧代码的 worktree）", () => {
  const slot = fs.readFileSync(new URL("./tide-slot-worker.mjs", import.meta.url), "utf8");
  assert.match(slot, /"merge", "origin\/main", "--no-edit", "-q"/, "复用 worktree 前必须 merge origin/main");
  assert.match(slot, /"stash", "push", "-u", "-q"/, "运行时脏文件需先 stash -u（fail-closed）");
  assert.match(slot, /tide-quarantine/, "merge 冲突必须隔离旧 HEAD（不得继续跑钉死旧代码）");
});

// ── 2026-12-22: 全 env-gated 的 change 在任何轮次都不得开工 ─────────────────
//
// 实测形态：platform-single-node-unpin 4/4 卡 cls=env-gated，12h 内被 rework
// 领了 351 次、开了 70 个波（68 个空波）、烧 ~25 槽时，零进展。worker 唯一诚实
// 答复是 BLOCKED（真机/真集群判据拿不到）。正确消费面是 `tide env-round`。
test("envGatedOnly: rework 轮也不得重派（正例：全 env-gated 的 change）", () => {
  const { launch, skip } = planRound({
    rework: true,
    changes: [{
      changeId: "platform-single-node-unpin",
      envGatedOnly: true,
      cards: [{ taskId: "bl-platform-single-node-unpin--review-verify", status: "blocked", kind: "review" },
              { taskId: "bl-platform-single-node-unpin--1.1", status: "blocked", kind: "implement" }],
      implementIds: ["bl-platform-single-node-unpin--1.1"],
    }],
  });
  assert.equal(launch.length, 0, "全 env-gated 不许在 rework 轮开工");
  assert.match(skip[0].reason, /environment-gated/);
  assert.match(skip[0].reason, /tide env-round/);
});

test("envGatedOnly 负例：有 codeable 卡的 change 照常进 rework（不误伤）", () => {
  const { launch } = planRound({
    rework: true,
    changes: [{
      changeId: "component-library-base-ui",
      envGatedOnly: false,
      cards: [{ taskId: "bl-component-library-base-ui--review-verify", status: "blocked", kind: "review" }],
      implementIds: ["bl-component-library-base-ui--1.2"],
    }],
  });
  assert.equal(launch.length, 1);
  assert.equal(launch[0].mode, "rework");
});

test("env-gated ready judge card is not re-dispatched as pool work (env-round owns it)", async () => {
  const { planRound } = await import("./tide-drive.mjs");
  const changes = [{
    changeId: "c-env-ready",
    cards: [
      { taskId: "bl-c-env-ready--1.1", status: "done", kind: "implement" },
      { taskId: "bl-c-env-ready--3.1", status: "ready", kind: "verify", gateVerdict: "env_gated_pending" },
    ],
    envGatedPendingJudgement: true,
  }];
  const { launch, skip } = planRound({ changes });
  assert.equal(launch.length, 0);
  assert.match(skip[0].reason, /env-gated pending/);
});

test("planBuildableOf allowArchived: steward 回合对已归档 change 放行（ghost 目录也回退 archive），其他轮仍拒", async () => {
  const { planBuildableOf } = await import("./tide-drive.mjs");
  const os = await import("node:os");
  const path = await import("node:path");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tide-drive-archived-"));
  try {
    fs.mkdirSync(path.join(repo, "openspec", "changes", "archive", "2026-12-23-arch-demo"), { recursive: true });
    fs.writeFileSync(path.join(repo, "openspec", "changes", "archive", "2026-12-23-arch-demo", "tasks.md"), "- [x] done\n");
    // 非 steward 轮：已归档 change 照旧 unbuildable（archived 不该被派发）
    const plain = planBuildableOf("arch-demo", { repo });
    assert.equal(plain.ok, false);
    // steward 轮：从 archive/<date>-<id> 找回计划 → buildable
    assert.equal(planBuildableOf("arch-demo", { repo, allowArchived: true }).ok, true);
    // 活跃面只剩 ghost notes/（无 tasks.yaml/tasks.md）也回退 archive
    fs.mkdirSync(path.join(repo, "openspec", "changes", "arch-demo", "notes"), { recursive: true });
    assert.equal(planBuildableOf("arch-demo", { repo, allowArchived: true }).ok, true);
    // 红对照：没有 archive 的 change，allowArchived 也不放行
    assert.equal(planBuildableOf("ghost-demo", { repo, allowArchived: true }).ok, false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
