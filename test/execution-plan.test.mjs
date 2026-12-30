import test from "node:test";
import assert from "node:assert/strict";
import {
  validateExecutionPlan,
  normalizeExecutionPlan,
  autoClusterCards,
  computeCardWaves,
  planSchedule,
  summarizeExecutionPlan,
  derivePlanState,
} from "../lib/execution-plan.js";

function basePlan(over = {}) {
  return {
    schema: "execution-plan/1",
    planId: "demo-plan",
    goalId: "demo-goal",
    title: "Demo plan",
    objective: "Ship the feature",
    acceptance: ["npm test passes"],
    executionMode: "multi_session",
    roles: [
      {
        id: "implementer",
        kind: "implementer",
        capabilities: ["edit-code"],
        permissions: [{ resource: "repo:src", actions: ["read", "update"] }],
        budget: { maxRounds: 3 },
      },
      {
        id: "reviewer",
        kind: "reviewer",
        permissions: [{ resource: "repo:src", actions: ["read"] }],
      },
      {
        id: "steward",
        kind: "steward",
        permissions: [{ resource: "repo:all", actions: ["read", "create", "update", "delete"] }],
      },
    ],
    cards: [
      {
        id: "c1", title: "part 1", kind: "implement", role: "implementer",
        approach: "edit src/a.js", files: ["src/a.js"],
        acceptance: [{ id: "a1", kind: "command-succeeds", target: "node --test" }],
        needs: [], priority: 0,
      },
      {
        id: "c2", title: "part 2", kind: "implement", role: "implementer",
        approach: "edit src/b.js", files: ["src/b.js"],
        acceptance: [{ id: "a2", kind: "command-succeeds", target: "node --test" }],
        needs: [], priority: 0,
      },
    ],
    merge: { mode: "none" },
    budget: { maxConcurrent: 2, maxRounds: 5 },
    ...over,
  };
}

test("valid multi-session plan normalizes, clusters and schedules", () => {
  const raw = basePlan({
    merge: {
      mode: "auto", role: "steward", after: ["c1", "c2"],
      acceptance: [{ id: "m1", kind: "command-succeeds", target: "node --test" }],
    },
  });
  const v = validateExecutionPlan(raw, { now: 1000 });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.plan.schema, "execution-plan/1");
  assert.equal(v.plan.cards[0].cluster, "cluster-1");
  assert.equal(v.plan.cards[1].cluster, "cluster-2");
  assert.equal(v.plan.roles[0].permissions[0].actions.join(","), "read,update");
  const schedule = planSchedule(v.plan);
  assert.equal(schedule.waves.length, 1);
  assert.deepEqual(schedule.waves[0].cards, ["c1", "c2"]);
  assert.equal(schedule.merge.wave, 2);
  assert.deepEqual(schedule.merge.after, ["c1", "c2"]);
  const summary = summarizeExecutionPlan(v.plan);
  assert.equal(summary.cards, 2);
  assert.equal(summary.estimatedSessions, 3);
  assert.equal(summary.mergeScheduled, true);
  // Own normalized output (with null target/expect fields materialized) must re-validate.
  const roundTrip = validateExecutionPlan(v.plan);
  assert.equal(roundTrip.ok, true, JSON.stringify(roundTrip.errors));
});

test("single-session is the default for one card and rejects multiple cards", () => {
  const one = basePlan({ cards: [basePlan().cards[0]], merge: { mode: "none" } });
  delete one.executionMode;
  const ok = validateExecutionPlan(one);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.plan.executionMode, "single_session");

  const bad = basePlan({ executionMode: "single_session" });
  const v = validateExecutionPlan(bad);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.code === "EXECUTION_MODE_MISMATCH"));
  assert.equal(v.plan, null);
});

test("missing required card fields produce actionable errors", () => {
  const raw = basePlan();
  raw.cards[0].approach = " ";
  raw.cards[0].files = [];
  raw.cards[0].acceptance = [];
  raw.cards[0].role = "ghost";
  raw.cards[0].extra = "nope";
  const v = validateExecutionPlan(raw);
  assert.equal(v.ok, false);
  const codes = v.errors.map((e) => e.code);
  assert.ok(codes.includes("CARD_APPROACH_REQUIRED"));
  assert.ok(codes.includes("CARD_FILES_REQUIRED"));
  assert.ok(codes.includes("ACCEPTANCE_REQUIRED"));
  assert.ok(codes.includes("CARD_ROLE_UNKNOWN"));
  assert.ok(codes.includes("CARD_FIELD_UNKNOWN"));
});

test("permissions are least-privilege and wildcard resources are refused", () => {
  const raw = basePlan();
  raw.roles[0].permissions = [{ resource: "*", actions: ["read"] }];
  raw.roles[1].permissions = [{ resource: "repo:src", actions: ["read", "update"] }];
  raw.roles[2].permissions = [{ resource: "repo:all", actions: ["delete", "bogus"] }];
  const v = validateExecutionPlan(raw);
  assert.equal(v.ok, false);
  const codes = v.errors.map((e) => e.code);
  assert.ok(codes.includes("ROLE_PERMISSION_TOO_BROAD"));
  assert.ok(codes.includes("ROLE_PERMISSION_UNSAFE"));
  assert.ok(codes.includes("ROLE_PERMISSIONS_INVALID"));
  assert.ok(!codes.includes("ROLE_PERMISSION_UNSAFE") || v.errors.some((e) => e.code === "ROLE_PERMISSION_UNSAFE" && e.message.includes("reviewer")));
});

test("parallel cards editing the same file are rejected; needs serializes them", () => {
  const parallel = basePlan();
  parallel.cards[1].files = ["src/a.js"];
  const vp = validateExecutionPlan(parallel);
  assert.equal(vp.ok, false);
  assert.ok(vp.errors.some((e) => e.code === "PARALLEL_FILE_OVERLAP"));

  const serial = basePlan();
  serial.cards[1].files = ["src/a.js"];
  serial.cards[1].needs = ["c1"];
  const vs = validateExecutionPlan(serial);
  assert.equal(vs.ok, true, JSON.stringify(vs.errors));
  assert.deepEqual(computeCardWaves(vs.plan.cards), [
    { index: 1, cards: ["c1"] },
    { index: 2, cards: ["c2"] },
  ]);
  // Same-file cards auto-cluster into one scope.
  assert.equal(vs.plan.cards[0].cluster, vs.plan.cards[1].cluster);
});

test("cycles and unknown dependencies are refused", () => {
  const raw = basePlan();
  raw.cards[0].needs = ["c2"];
  raw.cards[1].needs = ["c1"];
  const v = validateExecutionPlan(raw);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.code === "CARD_NEEDS_CYCLE"));

  const unknown = basePlan();
  unknown.cards[0].needs = ["nope"];
  const vu = validateExecutionPlan(unknown);
  assert.ok(vu.errors.some((e) => e.code === "CARD_NEED_UNKNOWN"));
});

test("auto merge requires steward role, executable acceptance and all implement cards", () => {
  const raw = basePlan({
    merge: {
      mode: "auto", role: "ghost", after: ["c1"],
      acceptance: [],
    },
  });
  const v = validateExecutionPlan(raw);
  assert.equal(v.ok, false);
  const codes = v.errors.map((e) => e.code);
  assert.ok(codes.includes("MERGE_ROLE_UNKNOWN"));
  assert.ok(codes.includes("MERGE_MISSING_IMPLEMENT"));
  assert.ok(codes.includes("ACCEPTANCE_REQUIRED"));
});

test("derivePlanState walks ready -> wait -> merge -> done and blocked", () => {
  const plan = normalizeExecutionPlan(basePlan({
    cards: [
      { ...basePlan().cards[0], id: "c1", files: ["src/a.js"] },
      { ...basePlan().cards[1], id: "c2", files: ["src/b.js"], needs: ["c1"] },
    ],
    merge: {
      mode: "auto", role: "steward", after: ["c1", "c2"],
      acceptance: [{ id: "m1", kind: "command-succeeds", target: "node --test" }],
    },
  }));
  let st = derivePlanState(plan, {});
  assert.equal(st.nextAction, "run");
  assert.deepEqual(st.ready, ["c1"]);

  st = derivePlanState(plan, { c1: "running", c2: "queued" });
  assert.equal(st.nextAction, "wait");

  st = derivePlanState(plan, { c1: "done", c2: "queued" });
  assert.equal(st.nextAction, "run");
  assert.deepEqual(st.ready, ["c2"]);

  st = derivePlanState(plan, { c1: "done", c2: "done" });
  assert.equal(st.nextAction, "merge");
  assert.equal(st.merge.ready, true);

  st = derivePlanState(plan, { c1: "done", c2: "done", merge: "done" });
  assert.equal(st.nextAction, "done");

  st = derivePlanState(plan, { c1: "failed", c2: "queued" });
  assert.equal(st.nextAction, "blocked");
  assert.deepEqual(st.blocked, ["c1"]);
});

test("autoClusterCards groups dependency and shared-file cards", () => {
  const groups = autoClusterCards([
    { id: "a", files: ["x.js"], needs: [] },
    { id: "b", files: ["x.js"], needs: [] },
    { id: "c", files: ["y.js"], needs: ["a"] },
    { id: "d", files: ["z.js"], needs: [] },
  ]);
  const byId = Object.fromEntries(groups.map((g) => [g.id, g.cards.sort()]));
  assert.deepEqual(byId["cluster-1"], ["a", "b", "c"]);
  assert.deepEqual(byId["cluster-2"], ["d"]);
});
test("workspace: 计划可声明绝对工作目录，卡片相对路径以它为根；相对路径与非字符串被拒", () => {
  const ok = validateExecutionPlan(basePlan({ workspace: "/srv/content/tide-video-preproduction" }));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.plan.workspace, "/srv/content/tide-video-preproduction");
  // Windows 执行节点同样可以声明（盘符绝对路径）
  const win = validateExecutionPlan(basePlan({ workspace: "C:\\work\\promo" }));
  assert.equal(win.ok, true, JSON.stringify(win.errors));
  assert.equal(win.plan.workspace, "C:\\work\\promo");
  // 不声明 = null（沿用执行节点的 cwd，行为不变）
  assert.equal(validateExecutionPlan(basePlan()).plan.workspace, null);
  // 规范化输出可以再校验
  assert.equal(validateExecutionPlan(ok.plan).ok, true);
  for (const bad of ["relative/dir", 123, "   "]) {
    const v = validateExecutionPlan(basePlan({ workspace: bad }));
    assert.equal(v.ok, false, `workspace=${JSON.stringify(bad)} 应被拒`);
    assert.ok(v.errors.some((e) => e.code === "PLAN_WORKSPACE_INVALID"), JSON.stringify(v.errors));
  }
});

test("workspace: 单卡可覆盖计划级；不同目录下同名相对路径不算并行冲突，同目录同名仍拒", () => {
  const plan = basePlan({ workspace: "/srv/a" });
  plan.cards[0].workspace = "/srv/b";
  plan.cards[1].workspace = "/srv/b";
  plan.cards[0].files = ["out/x.md"];
  plan.cards[1].files = ["out/x.md"];
  // 同一目录（/srv/b）下同名文件 → 并行冲突照旧
  const conflict = validateExecutionPlan(plan);
  assert.equal(conflict.ok, false);
  assert.ok(conflict.errors.some((e) => e.code === "PARALLEL_FILE_OVERLAP"), JSON.stringify(conflict.errors));

  // 不同目录下的同名相对路径是两份文件 → 放行，且单卡 workspace 规范化到卡上
  plan.cards[1].workspace = "/srv/c";
  const ok = validateExecutionPlan(plan);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.plan.workspace, "/srv/a");
  assert.equal(ok.plan.cards[0].workspace, "/srv/b");
  assert.equal(ok.plan.cards[1].workspace, "/srv/c");
  assert.deepEqual(new Set(planSchedule(ok.plan).waves[0].cards), new Set(["c1", "c2"]), "跨目录同名文件不互锁，仍可同波并行");
  // 没声明的卡 = null（沿用计划级）
  assert.equal(validateExecutionPlan(basePlan()).plan.cards[0].workspace, null);
  // 相对路径 / 非字符串拒，并报在 cards[i].workspace
  for (const bad of ["relative/dir", 123, "   "]) {
    const p = basePlan();
    p.cards[0].workspace = bad;
    const v = validateExecutionPlan(p);
    assert.equal(v.ok, false, `card.workspace=${JSON.stringify(bad)} 应被拒`);
    assert.ok(v.errors.some((e) => e.code === "CARD_WORKSPACE_INVALID" && e.path === "cards[0].workspace"), JSON.stringify(v.errors));
  }
});

test("cadence: 计划/卡片可声明 at|every|cron，非法形式被拒，校验产物可再校验", () => {
  const every = validateExecutionPlan(basePlan({ cadence: { every: { number: 30, unit: "minute" } } }));
  assert.equal(every.ok, true, JSON.stringify(every.errors));
  assert.deepEqual(every.plan.cadence.every, { number: 30, unit: "minute" });
  assert.equal(every.plan.cadence.anchor, null, "anchor 省略 = 从物化时刻起算");
  assert.equal(validateExecutionPlan(every.plan).ok, true, "校验产物能再校验一遍");

  const cron = validateExecutionPlan(basePlan({ cadence: { cron: "0 9 * * 1-5", tz: "Asia/Shanghai" } }));
  assert.equal(cron.ok, true, JSON.stringify(cron.errors));
  assert.equal(cron.plan.cadence.cron, "0 9 * * 1-5");
  assert.equal(cron.plan.cadence.tz, "Asia/Shanghai");
  assert.equal(validateExecutionPlan(cron.plan).ok, true);

  const at = validateExecutionPlan(basePlan({ cadence: { at: "2026-12-31T09:00:00+08:00" } }));
  assert.equal(at.ok, true, JSON.stringify(at.errors));
  assert.equal(at.plan.cadence.at, "2026-12-31T01:00:00.000Z", "统一成 UTC ISO");

  assert.equal(validateExecutionPlan(basePlan()).plan.cadence, null, "不声明 = 一次性，行为不变");

  const bad = [
    ["两种形式", { at: "2026-12-31T09:00:00Z", every: { number: 1, unit: "minute" } }],
    ["单位非法", { every: { number: 1, unit: "second" } }],
    ["数量越界", { every: { number: 201, unit: "minute" } }],
    ["cron 缺 tz", { cron: "0 9 * * *" }],
    ["cron 字段数不对", { cron: "0 9 * *", tz: "UTC" }],
    ["epoch 数字", { at: 1767225600000 }],
    ["未知字段", { every: { number: 1, unit: "hour" }, interval: "1h" }],
    ["maxRuns 配 at", { at: "2026-12-31T09:00:00Z", maxRuns: 3 }],
  ];
  for (const [label, cadence] of bad) {
    const v = validateExecutionPlan(basePlan({ cadence }));
    assert.equal(v.ok, false, `${label} 应被拒`);
    assert.ok(v.errors.some((e) => e.code === "PLAN_CADENCE_INVALID"), `${label}: ${JSON.stringify(v.errors)}`);
  }

  const p = basePlan();
  p.cards[0].cadence = { cron: "0 9 * * *" };
  const cardErr = validateExecutionPlan(p);
  assert.equal(cardErr.ok, false);
  assert.ok(cardErr.errors.some((e) => e.code === "CARD_CADENCE_INVALID" && e.path === "cards[0].cadence"), JSON.stringify(cardErr.errors));

  p.cards[0].cadence = { every: { number: 1, unit: "day" }, anchor: "2026-12-31T00:00:00Z", maxRuns: 5 };
  const okCard = validateExecutionPlan(p);
  assert.equal(okCard.ok, true, JSON.stringify(okCard.errors));
  assert.equal(okCard.plan.cadence, null);
  assert.deepEqual(okCard.plan.cards[0].cadence.every, { number: 1, unit: "day" });
  assert.equal(okCard.plan.cards[0].cadence.maxRuns, 5);
  assert.equal(okCard.plan.cards[1].cadence, null);
  assert.equal(validateExecutionPlan(okCard.plan).ok, true);
});
