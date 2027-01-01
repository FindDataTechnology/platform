// facet-steward-team 1.4 — steward work plan: goal → plan, missing
// dependencies named one by one, deviation → 2–6 structured options.
//
// Pure contract tests: no DB, no server. Every refusal/gate is exercised on a
// real negative input (missing/uninstalled team, unconfigured credential,
// missing dependency, dependency cycle, blank reason, out-of-range options,
// untraceable deviation) so the gates actually fire red, not just pass on
// happy-path data.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ASSIGNEE_KINDS,
  DEVIATION_KINDS,
  DEVIATION_LABELS,
  PLAN_LEDGER,
  buildPlan,
  deviationOptions,
  listMissingDependencies,
} from "../lib/steward-work-plan.js";

const FACTS = {
  installedTeams: ["晨报情报站", "投研晨会"],
  configuredCredentials: ["TAVILY_API_KEY"],
};

function morningBriefTasks(overrides = {}) {
  return [
    {
      id: "t1",
      title: "巡检行业动态",
      assignee: { kind: "post", name: "情报员", team: "晨报情报站" },
      start: "2026-12-19T09:00:00+08:00",
      due: "2026-12-20T18:00:00+08:00",
      dependsOn: [],
      credentials: ["TAVILY_API_KEY"],
      ...overrides.t1,
    },
    {
      id: "t2",
      title: "合成行业晨报",
      assignee: { kind: "team", name: "晨报情报站" },
      due: "2026-12-21T08:00:00+08:00",
      dependsOn: ["t1"],
      ...overrides.t2,
    },
  ];
}

function morningBriefInput(overrides = {}) {
  return {
    id: "plan_morning_brief",
    goal: "下周一前出一份行业晨报",
    createdAt: "2026-12-19T10:00:00+08:00",
    facts: FACTS,
    tasks: morningBriefTasks(),
    ...overrides,
  };
}

describe("buildPlan — 目标拆成可查计划（任务/负责团队或岗位/时间/依赖）+ 落台账", () => {
  it("builds a readable, queryable plan and ledger entry when every dependency is satisfied", () => {
    const r = buildPlan(morningBriefInput());
    assert.equal(r.ok, true);
    assert.equal(r.ready, true);
    assert.equal(r.scheduled, true);
    assert.equal(r.status, "scheduled");
    assert.equal(r.notice, undefined);
    assert.deepEqual(r.missingDependencies, []);

    assert.equal(r.plan.id, "plan_morning_brief");
    assert.equal(r.plan.goal, "下周一前出一份行业晨报");
    assert.equal(r.plan.status, "scheduled");
    assert.equal(r.plan.tasks.length, 2);

    const [t1, t2] = r.plan.tasks;
    assert.equal(t1.id, "t1");
    assert.equal(t1.title, "巡检行业动态");
    assert.deepEqual(t1.assignee, { kind: "post", name: "情报员", team: "晨报情报站" });
    assert.equal(t1.start, "2026-12-19T09:00:00+08:00");
    assert.equal(t1.due, "2026-12-20T18:00:00+08:00");
    assert.deepEqual(t1.dependsOn, []);
    assert.deepEqual(t1.credentials, ["TAVILY_API_KEY"]);
    assert.equal(t2.dependsOn[0], "t1");
    assert.deepEqual(t2.assignee, { kind: "team", name: "晨报情报站" });

    // The ledger entry is a readable record of the plan (用户可查的计划台账).
    assert.equal(r.ledgerEntry.kind, PLAN_LEDGER.kind);
    assert.equal(r.ledgerEntry.ledger, PLAN_LEDGER.name);
    assert.equal(r.ledgerEntry.queryBy, "planId");
    assert.equal(r.ledgerEntry.planId, "plan_morning_brief");
    assert.equal(r.ledgerEntry.goal, "下周一前出一份行业晨报");
    assert.equal(r.ledgerEntry.status, "scheduled");
    assert.equal(r.ledgerEntry.ready, true);
    assert.equal(r.ledgerEntry.taskCount, 2);
    assert.deepEqual(r.ledgerEntry.tasks, r.plan.tasks);
    assert.deepEqual(r.ledgerEntry.missingDependencies, []);
  });

  it("marks the plan blocked (not pretended scheduled) when a referenced team is not installed", () => {
    const r = buildPlan(
      morningBriefInput({
        facts: { installedTeams: ["投研晨会"], configuredCredentials: ["TAVILY_API_KEY"] },
      }),
    );
    assert.equal(r.ok, true);
    assert.equal(r.ready, false);
    assert.equal(r.scheduled, false);
    assert.equal(r.status, "blocked");
    assert.match(r.notice, /未排好/);
    assert.equal(r.ledgerEntry.status, "blocked");
    assert.equal(r.ledgerEntry.ready, false);
    assert.equal(r.ledgerEntry.missingDependencies.length, 2);
    // Both the post's team (t1) and the direct team assignee (t2) are named.
    assert.deepEqual(
      r.missingDependencies.map((m) => [m.kind, m.ref, m.taskId, m.reason]),
      [
        ["team", "晨报情报站", "t1", "团队未安装"],
        ["team", "晨报情报站", "t2", "团队未安装"],
      ],
    );
  });

  it("marks the plan blocked when a credential is not configured", () => {
    const r = buildPlan(
      morningBriefInput({ facts: { installedTeams: ["晨报情报站"], configuredCredentials: [] } }),
    );
    assert.equal(r.ok, true);
    assert.equal(r.ready, false);
    assert.equal(r.status, "blocked");
    assert.equal(r.missingDependencies.length, 1);
    assert.equal(r.missingDependencies[0].kind, "credential");
    assert.equal(r.missingDependencies[0].ref, "TAVILY_API_KEY");
    assert.equal(r.missingDependencies[0].taskId, "t1");
    assert.equal(r.missingDependencies[0].reason, "凭据未配");
  });

  it("supports a post-only task (steward-internal post) with no external team dependencies", () => {
    const r = buildPlan({
      goal: "整理本周会议纪要",
      id: "plan_internal_post",
      tasks: [
        {
          id: "t1",
          title: "撰写纪要摘要",
          assignee: { kind: "post", name: "书记" },
          due: "2026-12-20",
        },
      ],
    });
    assert.equal(r.ok, true);
    assert.equal(r.ready, true);
    assert.equal(r.status, "scheduled");
    assert.equal(r.plan.tasks[0].dependsOn.length, 0);
  });

  it("auto-assigns task ids when omitted and preserves explicit due/start/dependsOn", () => {
    const r = buildPlan({
      goal: "两件事",
      id: "plan_auto",
      facts: FACTS,
      tasks: [
        { title: "甲", assignee: { kind: "team", name: "晨报情报站" }, due: "2026-12-20" },
        {
          title: "乙",
          assignee: { kind: "team", name: "晨报情报站" },
          due: "2026-12-21",
          dependsOn: ["task-1"],
        },
      ],
    });
    assert.equal(r.ok, true);
    assert.deepEqual(r.plan.tasks.map((t) => t.id), ["task-1", "task-2"]);
    assert.deepEqual(r.plan.tasks[1].dependsOn, ["task-1"]);
    assert.equal(r.ready, true);
  });

  it("does not pretend scheduled when facts are absent (inventory unknown → reported missing)", () => {
    const input = morningBriefInput();
    delete input.facts;
    const r = buildPlan(input);
    assert.equal(r.ok, true);
    assert.equal(r.ready, false);
    assert.equal(r.status, "blocked");
    assert.ok(r.missingDependencies.length >= 2);
    const kinds = new Set(r.missingDependencies.map((m) => m.kind));
    assert.ok(kinds.has("team"));
    assert.ok(kinds.has("credential"));
  });

  it("refuses malformed goals, tasks, ids, assignees, times and dependency fields", () => {
    assert.equal(buildPlan(null).ok, false);
    assert.equal(buildPlan({ tasks: morningBriefTasks() }).ok, false); // missing goal
    assert.match(buildPlan({ goal: "  ", tasks: morningBriefTasks() }).error, /goal/);
    assert.match(buildPlan({ goal: "x", tasks: [] }).error, /tasks/);
    assert.equal(buildPlan({ goal: "x", tasks: "not-an-array" }).ok, false);

    const base = () => ({
      goal: "x",
      tasks: [
        {
          id: "t1",
          title: "任务",
          assignee: { kind: "team", name: "晨报情报站" },
          due: "2026-12-20",
        },
      ],
    });

    const noTitle = base();
    noTitle.tasks[0].title = " ";
    assert.match(buildPlan(noTitle).error, /title/);

    const badAssigneeKind = base();
    badAssigneeKind.tasks[0].assignee = { kind: "person", name: "张三" };
    assert.match(buildPlan(badAssigneeKind).error, /assignee.kind/);

    const noAssigneeName = base();
    noAssigneeName.tasks[0].assignee = { kind: "team", name: "" };
    assert.match(buildPlan(noAssigneeName).error, /assignee.name/);

    const noDue = base();
    delete noDue.tasks[0].due;
    assert.match(buildPlan(noDue).error, /due/);

    const badDue = base();
    badDue.tasks[0].due = "下周一";
    assert.match(buildPlan(badDue).error, /due/);

    const badStart = base();
    badStart.tasks[0].start = "not-a-date";
    assert.match(buildPlan(badStart).error, /start/);

    const selfDep = base();
    selfDep.tasks[0].dependsOn = ["t1"];
    assert.match(buildPlan(selfDep).error, /depend on itself/);

    const dupIds = base();
    dupIds.tasks.push({ ...dupIds.tasks[0] });
    assert.match(buildPlan(dupIds).error, /duplicate task id/);

    const badDependsOn = base();
    badDependsOn.tasks[0].dependsOn = "t0";
    assert.match(buildPlan(badDependsOn).error, /dependsOn/);

    const blankDep = base();
    blankDep.tasks[0].dependsOn = [" "];
    assert.match(buildPlan(blankDep).error, /dependsOn/);

    const badCredentials = base();
    badCredentials.tasks[0].credentials = "KEY";
    assert.match(buildPlan(badCredentials).error, /credentials/);

    const badRequires = base();
    badRequires.tasks[0].requires = [{ kind: "magic", name: "x" }];
    assert.match(buildPlan(badRequires).error, /requires\[0\]\.kind/);
  });

  it("normalizes requires entries: credential requires merge into credentials, team requires are kept", () => {
    const r = buildPlan({
      goal: "带 requires 的计划",
      id: "plan_requires",
      facts: { installedTeams: [], configuredCredentials: [] },
      tasks: [
        {
          id: "t1",
          title: "任务",
          assignee: { kind: "post", name: "计划官" },
          due: "2026-12-20",
          requires: [
            { kind: "credential", name: "OPENAI_API_KEY" },
            { kind: "team", name: "投研晨会" },
          ],
        },
      ],
    });
    assert.equal(r.ok, true);
    assert.deepEqual(r.plan.tasks[0].credentials, ["OPENAI_API_KEY"]);
    assert.deepEqual(r.plan.tasks[0].requires, [{ kind: "team", name: "投研晨会" }]);
    assert.equal(r.ready, false);
    assert.deepEqual(
      r.missingDependencies.map((m) => [m.kind, m.ref, m.reason]),
      [
        ["team", "投研晨会", "团队未安装"],
        ["credential", "OPENAI_API_KEY", "凭据未配"],
      ],
    );
  });
});

describe("listMissingDependencies — 缺依赖逐条点名（未装 / 未配凭据 / 依赖缺失）", () => {
  it("names every missing item one by one with a concrete remedy", () => {
    const built = buildPlan({
      goal: "跨团队目标",
      id: "plan_missing",
      facts: { installedTeams: ["投研晨会"], configuredCredentials: ["TAVILY_API_KEY"] },
      tasks: [
        {
          id: "t1",
          title: "抓取素材",
          assignee: { kind: "team", name: "晨报情报站" },
          due: "2026-12-20",
          credentials: ["TAVILY_API_KEY", "SERP_API_KEY"],
        },
        {
          id: "t2",
          title: "引用未建任务",
          assignee: { kind: "team", name: "投研晨会" },
          due: "2026-12-21",
          dependsOn: ["t1", "t_missing"],
          credentials: ["SERP_API_KEY"],
        },
      ],
    });
    assert.equal(built.ok, true);
    assert.equal(built.ready, false);

    const res = listMissingDependencies(built.plan, {
      installedTeams: ["投研晨会"],
      configuredCredentials: ["TAVILY_API_KEY"],
    });
    assert.equal(res.ok, true);
    assert.equal(res.ready, false);
    assert.equal(res.count, res.missing.length);
    assert.deepEqual(
      res.missing.map((m) => [m.kind, m.ref, m.taskId, m.reason]),
      [
        ["team", "晨报情报站", "t1", "团队未安装"],
        ["credential", "SERP_API_KEY", "t1", "凭据未配"],
        ["credential", "SERP_API_KEY", "t2", "凭据未配"],
        ["dependency", "t_missing", "t2", "依赖缺失"],
      ],
    );
    for (const item of res.missing) {
      assert.ok(item.remedy && item.remedy.includes(item.ref), `remedy should name ${item.ref}`);
    }
    // remedy for a missing team points at the existing install chain.
    assert.match(res.missing[0].remedy, /from-template/);
    // remedy for a missing dependency names the missing task id.
    assert.match(res.missing[3].remedy, /t_missing/);
  });

  it("flags a post assignee's team when that team is not installed", () => {
    const plan = {
      id: "p",
      goal: "g",
      tasks: [
        {
          id: "t1",
          title: "x",
          assignee: { kind: "post", name: "主编", team: "晨报情报站" },
          due: "2026-12-20",
        },
      ],
    };
    const res = listMissingDependencies(plan, { installedTeams: [] });
    assert.equal(res.ok, true);
    assert.equal(res.ready, false);
    assert.equal(res.missing.length, 1);
    assert.equal(res.missing[0].kind, "team");
    assert.equal(res.missing[0].ref, "晨报情报站");
    assert.match(res.missing[0].remedy, /主编/);
  });

  it("accepts object-shaped facts, credential alias, and treats installed:false / configured:false as missing", () => {
    const plan = {
      id: "p",
      goal: "g",
      tasks: [
        {
          id: "t1",
          title: "x",
          assignee: { kind: "team", name: "晨报情报站" },
          due: "2026-12-20",
          credentials: ["TAVILY_API_KEY"],
        },
      ],
    };
    const missingBoth = listMissingDependencies(plan, {
      installedTeams: [{ name: "晨报情报站", installed: false }],
      credentials: [{ name: "TAVILY_API_KEY", configured: false }],
    });
    assert.equal(missingBoth.ready, false);
    assert.deepEqual(missingBoth.missing.map((m) => m.kind).sort(), ["credential", "team"]);

    const satisfied = listMissingDependencies(plan, {
      installedTeams: [{ name: "晨报情报站" }],
      credentials: [{ name: "TAVILY_API_KEY" }],
    });
    assert.equal(satisfied.ready, true);
    assert.equal(satisfied.count, 0);
    assert.deepEqual(satisfied.missing, []);
  });

  it("reports missing team/credential when no facts are supplied (never assumes installed)", () => {
    const plan = {
      id: "p",
      goal: "g",
      tasks: [
        {
          id: "t1",
          title: "x",
          assignee: { kind: "team", name: "晨报情报站" },
          due: "2026-12-20",
          credentials: ["TAVILY_API_KEY"],
        },
      ],
    };
    const res = listMissingDependencies(plan);
    assert.equal(res.ok, true);
    assert.equal(res.ready, false);
    assert.deepEqual(res.missing.map((m) => m.kind).sort(), ["credential", "team"]);
  });

  it("detects dependency cycles and names every task on the cycle", () => {
    const plan = {
      id: "p_cycle",
      goal: "g",
      facts: FACTS,
      tasks: [
        { id: "t1", title: "甲", assignee: { kind: "post", name: "书记" }, due: "2026-12-20", dependsOn: ["t2"] },
        { id: "t2", title: "乙", assignee: { kind: "post", name: "书记" }, due: "2026-12-21", dependsOn: ["t1"] },
        { id: "t3", title: "丙", assignee: { kind: "post", name: "书记" }, due: "2026-12-22", dependsOn: ["t2"] },
      ],
    };
    const res = listMissingDependencies(plan, FACTS);
    assert.equal(res.ok, true);
    assert.equal(res.ready, false);
    const cyclicRefs = res.missing.filter((m) => m.reason === "依赖成环").map((m) => m.ref).sort();
    assert.deepEqual(cyclicRefs, ["t1", "t2"]);
    assert.ok(res.missing.every((m) => m.kind === "dependency"));
    assert.ok(res.missing.every((m) => /dependsOn/.test(m.remedy)));
  });

  it("refuses a malformed plan object", () => {
    assert.equal(listMissingDependencies(null).ok, false);
    assert.equal(listMissingDependencies({ tasks: "nope" }).ok, false);
    assert.equal(listMissingDependencies({ tasks: [] }, FACTS).ready, true);
  });
});

describe("deviationOptions — 偏离（超时/失败/待拍板）→ 说清原因 + 2–6 个结构化选项", () => {
  it("covers all three deviation kinds with the reason spelled out and 3 structured options", () => {
    for (const kind of DEVIATION_KINDS) {
      const r = deviationOptions({
        kind,
        planId: "plan_morning_brief",
        taskId: "t2",
        reason: "主编 8 点未产出晨报",
      });
      assert.equal(r.ok, true, `${kind} should be accepted`);
      assert.equal(r.deviation.kind, kind);
      assert.equal(r.deviation.label, DEVIATION_LABELS[kind]);
      assert.equal(r.deviation.reason, "主编 8 点未产出晨报");
      assert.equal(r.deviation.taskId, "t2");
      assert.equal(r.deviation.planId, "plan_morning_brief");
      assert.match(r.summary, new RegExp(DEVIATION_LABELS[kind]));
      assert.match(r.summary, /t2/);
      assert.match(r.summary, /主编 8 点未产出晨报/);
      assert.ok(r.options.length >= 2 && r.options.length <= 6);
      assert.equal(r.options.length, 3);
      const values = new Set(r.options.map((o) => o.value));
      assert.equal(values.size, r.options.length, "option values must be unique");
      for (const o of r.options) {
        assert.ok(o.value && o.label);
      }
      // Structured decision item carries the same options + derived evidence.
      assert.equal(r.decisionItem.question.includes("请拍板"), true);
      assert.deepEqual(r.decisionItem.options, r.options);
      assert.deepEqual(r.decisionItem.evidence, [
        { kind: "plan", ref: "plan_morning_brief" },
        { kind: "task", ref: "t2" },
      ]);
      // Never auto-acts: awaits the owner.
      assert.equal(r.awaitsOwner, true);
      assert.deepEqual(r.actions, []);
    }
  });

  it("normalizes deviation aliases (overdue/late → timeout, failure → failed, pending-decision → awaiting-decision)", () => {
    const aliases = {
      overdue: "timeout",
      late: "timeout",
      failure: "failed",
      error: "failed",
      "pending-decision": "awaiting-decision",
      decision: "awaiting-decision",
    };
    for (const [alias, canonical] of Object.entries(aliases)) {
      const r = deviationOptions({ kind: alias, taskId: "t1", reason: "原因" });
      assert.equal(r.ok, true, `${alias} should normalize`);
      assert.equal(r.deviation.kind, canonical);
    }
  });

  it("accepts custom options at the 2 and 6 boundaries and rejects out-of-range counts", () => {
    for (const count of [2, 6]) {
      const options = Array.from({ length: count }, (_, i) => ({ value: `v${i}`, label: `选项${i}` }));
      const r = deviationOptions({
        kind: "timeout",
        taskId: "t1",
        reason: "超时",
        options,
      });
      assert.equal(r.ok, true, `${count} options should be accepted`);
      assert.equal(r.options.length, count);
    }

    const one = deviationOptions({
      kind: "timeout",
      taskId: "t1",
      reason: "超时",
      options: [{ value: "only", label: "唯一" }],
    });
    assert.equal(one.ok, false);
    assert.match(one.error, /2 to 6/);

    const seven = deviationOptions({
      kind: "timeout",
      taskId: "t1",
      reason: "超时",
      options: Array.from({ length: 7 }, (_, i) => ({ value: `v${i}`, label: `选项${i}` })),
    });
    assert.equal(seven.ok, false);
    assert.match(seven.error, /2 to 6/);

    const dup = deviationOptions({
      kind: "failed",
      taskId: "t1",
      reason: "失败",
      options: [
        { value: "a", label: "A" },
        { value: "a", label: "A2" },
      ],
    });
    assert.equal(dup.ok, false);
    assert.match(dup.error, /duplicate option value/);
  });

  it("refuses a missing or blank reason (must spell out why), unknown kinds, and malformed input", () => {
    const noReason = deviationOptions({ kind: "timeout", taskId: "t1" });
    assert.equal(noReason.ok, false);
    assert.match(noReason.error, /reason/);

    const blankReason = deviationOptions({ kind: "timeout", taskId: "t1", reason: "   " });
    assert.equal(blankReason.ok, false);
    assert.match(blankReason.error, /reason/);

    const badKind = deviationOptions({ kind: "meteor", taskId: "t1", reason: "原因" });
    assert.equal(badKind.ok, false);
    assert.match(badKind.error, /unknown deviation kind/);

    const emptyKind = deviationOptions({ taskId: "t1", reason: "原因" });
    assert.equal(emptyKind.ok, false);

    assert.equal(deviationOptions(null).ok, false);
    assert.equal(deviationOptions("timeout").ok, false);
  });

  it("accepts explicit evidence and refuses a deviation with no traceable ref at all", () => {
    const explicit = deviationOptions({
      kind: "failed",
      reason: "执行器报错",
      evidence: [{ kind: "turn", ref: "turn:t_42" }],
    });
    assert.equal(explicit.ok, true);
    assert.deepEqual(explicit.decisionItem.evidence, [{ kind: "turn", ref: "turn:t_42" }]);

    const untraceable = deviationOptions({ kind: "failed", reason: "执行器报错" });
    assert.equal(untraceable.ok, false);
    assert.match(untraceable.error, /evidence/);
  });

  it("builds a single-ref evidence list when only taskId or only planId is given", () => {
    const byTask = deviationOptions({ kind: "timeout", taskId: "t9", reason: "慢了" });
    assert.equal(byTask.ok, true);
    assert.deepEqual(byTask.decisionItem.evidence, [{ kind: "task", ref: "t9" }]);

    const byPlan = deviationOptions({ kind: "timeout", planId: "plan_1", reason: "慢了" });
    assert.equal(byPlan.ok, true);
    assert.deepEqual(byPlan.decisionItem.evidence, [{ kind: "plan", ref: "plan_1" }]);
  });

  it("returns fresh option arrays per call (no shared mutable state)", () => {
    const a = deviationOptions({ kind: "timeout", taskId: "t1", reason: "超时" });
    const b = deviationOptions({ kind: "timeout", taskId: "t1", reason: "超时" });
    assert.notStrictEqual(a.options, b.options);
    assert.notStrictEqual(a.options[0], b.options[0]);
    a.options[0].label = "被篡改";
    const c = deviationOptions({ kind: "timeout", taskId: "t1", reason: "超时" });
    assert.notEqual(c.options[0].label, "被篡改");
    assert.deepEqual(b.options, c.options);
  });
});

describe("constants — exported contract surfaces", () => {
  it("declares the plan ledger and assinee kinds", () => {
    assert.equal(PLAN_LEDGER.name, "plan-ledger");
    assert.equal(PLAN_LEDGER.kind, "work-plan");
    assert.deepEqual(ASSIGNEE_KINDS, ["team", "post"]);
    assert.equal(DEVIATION_KINDS.length, 3);
  });
});