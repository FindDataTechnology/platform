// facet-steward-team 1.5 — steward advice: system tasks from real ledgers +
// evidence-bound advice + change proposals that only enter the decision queue.
//
// Pure contract tests: no DB, no server. Every refusal/gate is exercised on a
// real negative input (resolved/delegated decision, closed run, row without
// id, failed read, missing/placeholder/unknown-kind/unverifiable evidence,
// empty changes, out-of-range options, non-owner decision, no decision,
// reject) so the gates actually fire red, not just pass on happy-path data.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PROPOSAL_OPTIONS,
  EVIDENCE_KINDS,
  INSUFFICIENT_EVIDENCE,
  MAX_ADVICE_CHARS,
  NO_PENDING_DECISIONS,
  NO_RUNNING_TASKS,
  PROPOSAL_QUEUE,
  buildAdvice,
  guardProposalApply,
  listSystemTasks,
  toDecisionProposal,
} from "../lib/steward-advice.js";

// Rows shaped like the real deserialized read faces:
//   - decisions: server/routes/fleets-db.js::deserializeDecision via listDecisions
//   - runs:      server/routes/fleets-db.js::deserializeRun via listRuns
const DECISION_ROWS = [
  {
    id: "d_20261219_001",
    fleetId: "fleet_morning",
    memberId: "m_brief",
    question: "是否把「晨报团队」加岗到内容部？",
    options: [
      { value: "approve", label: "批准" },
      { value: "reject", label: "驳回" },
    ],
    severity: "normal",
    state: "open",
    route: "owner",
    submittedAt: 1797660000000,
  },
  {
    id: "d_20261219_002",
    fleetId: "fleet_morning",
    memberId: "m_brief",
    question: "已批的旧事项",
    options: [],
    state: "approved",
    route: "owner",
    submittedAt: 1797650000000,
  },
  {
    id: "d_20261219_003",
    fleetId: "fleet_morning",
    memberId: "m_deputy",
    question: "常务岗自行裁决的事项",
    options: [],
    state: "open",
    route: "deputy",
    submittedAt: 1797661000000,
  },
];

const RUN_ROWS = [
  {
    runId: "run_20261219_a",
    fleetId: "fleet_morning",
    rootSource: "cron",
    rootMemberId: "m_brief",
    startedAt: 1797662000000,
    endedAt: null,
    status: "open",
    turns: 2,
    okCount: 1,
    failedCount: 0,
  },
  {
    runId: "run_20261219_b",
    fleetId: "fleet_morning",
    rootSource: "manual",
    rootMemberId: "m_brief",
    startedAt: 1797661000000,
    endedAt: 1797661500000,
    status: "ok",
    turns: 3,
    okCount: 3,
    failedCount: 0,
  },
  {
    runId: "run_20261219_c",
    fleetId: "fleet_morning",
    rootSource: "cron",
    rootMemberId: "m_brief",
    startedAt: 1797660500000,
    endedAt: 1797660600000,
    status: "interrupted",
    turns: 0,
    okCount: 0,
    failedCount: 0,
  },
];

function validProposal(overrides = {}) {
  return {
    id: "d_prop_001",
    summary: "给晨报团队加一个情报岗",
    question: "是否给「晨报团队」加岗「情报岗」？",
    changes: { addPost: { fleetId: "fleet_morning", title: "情报岗", parentRef: "brief" } },
    evidence: [
      { kind: "team", ref: "fleet_morning" },
      { kind: "turn", ref: "turn_20261219_004" },
      { kind: "week", ref: "2026-W51" },
    ],
    proposedBy: "steward",
    ...overrides,
  };
}

describe("listSystemTasks — 真实台账读数（带 id 与出处）", () => {
  it("lists open owner decisions and open runs with id, ledger provenance and fleet/member", () => {
    const r = listSystemTasks({ decisions: DECISION_ROWS, runs: RUN_ROWS });
    assert.equal(r.ok, true);
    assert.equal(r.readable, true);
    assert.equal(r.empty, false);

    assert.equal(r.pendingDecisions.length, 1);
    const d = r.pendingDecisions[0];
    assert.equal(d.id, "d_20261219_001");
    assert.equal(d.kind, "pending-decision");
    assert.equal(d.question, "是否把「晨报团队」加岗到内容部？");
    assert.equal(d.fleetId, "fleet_morning");
    assert.equal(d.memberId, "m_brief");
    assert.equal(d.state, "open");
    assert.equal(d.route, "owner");
    assert.deepEqual(d.source, {
      ledger: "decision_items",
      read: "listDecisions",
      fleetId: "fleet_morning",
      memberId: "m_brief",
    });
    assert.equal(d.provenance, "decision_items#d_20261219_001");
    assert.deepEqual(d.evidence, [{ kind: "decision", ref: "d_20261219_001" }]);

    assert.equal(r.runningTasks.length, 1);
    const t = r.runningTasks[0];
    assert.equal(t.id, "run_20261219_a");
    assert.equal(t.kind, "running-task");
    assert.equal(t.status, "running");
    assert.equal(t.ledgerState, "open");
    assert.equal(t.fleetId, "fleet_morning");
    assert.equal(t.memberId, "m_brief");
    assert.equal(t.rootSource, "cron");
    assert.equal(t.turns, 2);
    assert.deepEqual(t.source, {
      ledger: "fleet_runs",
      read: "listRuns",
      fleetId: "fleet_morning",
      memberId: "m_brief",
    });
    assert.equal(t.provenance, "fleet_runs#run_20261219_a");
    assert.deepEqual(t.evidence, [{ kind: "run", ref: "run_20261219_a" }]);

    // 同源 read face names + combined list
    assert.deepEqual(r.sources, ["decision_items", "fleet_runs"]);
    assert.deepEqual(r.unread, []);
    assert.deepEqual(r.tasks.map((x) => x.id), ["d_20261219_001", "run_20261219_a"]);

    // Answer quotes ids and provenance so the owner can look each one up.
    assert.match(r.answer, /\[d_20261219_001\]/);
    assert.match(r.answer, /decision_items#d_20261219_001/);
    assert.match(r.answer, /\[run_20261219_a\]/);
    assert.match(r.answer, /fleet_runs#run_20261219_a/);
  });

  it("excludes resolved decisions, deputy-routed decisions and closed runs, and counts what was skipped", () => {
    const r = listSystemTasks({ decisions: DECISION_ROWS, runs: RUN_ROWS });
    assert.deepEqual(r.counts, {
      pendingDecisions: 1,
      runningTasks: 1,
      skippedNotOpen: 1,
      skippedDelegated: 1,
      skippedNotRunning: 2,
    });
    const ids = r.tasks.map((x) => x.id);
    assert.ok(!ids.includes("d_20261219_002"), "approved decision must not be listed as pending");
    assert.ok(!ids.includes("d_20261219_003"), "deputy-routed decision is not waiting on the owner");
    assert.ok(!ids.includes("run_20261219_b"), "closed run must not be listed as running");
    assert.ok(!ids.includes("run_20261219_c"), "interrupted run must not be listed as running");
  });

  it("accepts raw listOpenRuns snake_case rows (no status; query hard-filters status='open')", () => {
    const rawOpenRun = {
      run_id: "run_open_42",
      fleet_id: "fleet_research",
      root_source: "cron",
      root_member_id: "m_scout",
      started_at: 1797663000000,
      turns: 1,
    };
    const r = listSystemTasks({ decisions: [], runs: [rawOpenRun] });
    assert.equal(r.ok, true);
    assert.equal(r.runningTasks.length, 1);
    const t = r.runningTasks[0];
    assert.equal(t.id, "run_open_42");
    assert.equal(t.fleetId, "fleet_research");
    assert.equal(t.memberId, "m_scout");
    assert.equal(t.rootSource, "cron");
    assert.equal(t.startedAt, 1797663000000);
    assert.equal(t.status, "running");
    assert.equal(t.ledgerState, "open");
    assert.equal(t.provenance, "fleet_runs#run_open_42");
  });

  it("accepts wrapper objects ({decisions:[...]} / {runs:[...]}) from the read faces", () => {
    const r = listSystemTasks({
      decisions: { decisions: DECISION_ROWS },
      runs: { runs: RUN_ROWS },
    });
    assert.equal(r.ok, true);
    assert.equal(r.pendingDecisions.length, 1);
    assert.equal(r.runningTasks.length, 1);
  });

  it("says 「暂无待拍板项 / 暂无运行中任务」 honestly when both ledgers are empty", () => {
    const r = listSystemTasks({ decisions: [], runs: [] });
    assert.equal(r.ok, true);
    assert.equal(r.readable, true);
    assert.equal(r.empty, true);
    assert.deepEqual(r.pendingDecisions, []);
    assert.deepEqual(r.runningTasks, []);
    assert.deepEqual(r.tasks, []);
    assert.equal(r.answer.includes(NO_PENDING_DECISIONS), true);
    assert.equal(r.answer.includes(NO_RUNNING_TASKS), true);
    assert.equal(r.counts.pendingDecisions, 0);
    assert.equal(r.counts.runningTasks, 0);
    assert.deepEqual(r.sources, ["decision_items", "fleet_runs"]);
  });

  it("reports a failed read honestly as 读不到 + reason, with no invented items", () => {
    const fromError = listSystemTasks({ error: new Error("SQLITE_BUSY: database is locked") });
    assert.equal(fromError.ok, true);
    assert.equal(fromError.readable, false);
    assert.equal(fromError.empty, null);
    assert.equal(fromError.answer, "读不到：SQLITE_BUSY: database is locked");
    assert.equal(fromError.reason, "SQLITE_BUSY: database is locked");
    assert.deepEqual(fromError.tasks, []);
    assert.deepEqual(fromError.sources, []);
    assert.deepEqual(fromError.pendingDecisions, []);
    assert.deepEqual(fromError.runningTasks, []);

    const fromString = listSystemTasks({ error: "fleet read face unreachable" });
    assert.equal(fromString.ok, true);
    assert.equal(fromString.readable, false);
    assert.equal(fromString.answer, "读不到：fleet read face unreachable");
  });

  it("refuses to claim '暂无' when no ledger read was provided at all", () => {
    const r = listSystemTasks({});
    assert.equal(r.ok, true);
    assert.equal(r.readable, false);
    assert.match(r.answer, /^读不到：/);
    assert.match(r.answer, /未提供台账读数/);
    assert.equal(r.empty, null);
  });

  it("names unread ledgers when only one ledger was read (no fake empty for the other)", () => {
    const r = listSystemTasks({ decisions: [] });
    assert.equal(r.ok, true);
    assert.equal(r.readable, true);
    assert.deepEqual(r.sources, ["decision_items"]);
    assert.deepEqual(r.unread, ["fleet_runs"]);
    assert.equal(r.answer.includes(NO_PENDING_DECISIONS), true);
    assert.equal(r.answer.includes(NO_RUNNING_TASKS), true);
    assert.match(r.answer, /未读取：fleet_runs/);
  });

  it("refuses a ledger row without an id — never silently drops a system task", () => {
    const noId = listSystemTasks({
      decisions: [{ question: "没有 id 的待拍板项", state: "open", route: "owner" }],
      runs: [],
    });
    assert.equal(noId.ok, false);
    assert.match(noId.error, /missing id/);

    const runNoId = listSystemTasks({
      decisions: [],
      runs: [{ fleetId: "fleet_morning", status: "open", turns: 1 }],
    });
    assert.equal(runNoId.ok, false);
    assert.match(runNoId.error, /missing id/);
  });

  it("refuses an open owner decision without a question (cannot present it as a task)", () => {
    const r = listSystemTasks({
      decisions: [{ id: "d_broken", state: "open", route: "owner" }],
      runs: [],
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /missing question/);
  });

  it("refuses malformed inputs (non-object, non-array ledgers, non-object rows)", () => {
    assert.equal(listSystemTasks(null).ok, false);
    assert.equal(listSystemTasks("decisions").ok, false);
    assert.equal(listSystemTasks([]).ok, false);

    const badDecisions = listSystemTasks({ decisions: "nope", runs: [] });
    assert.equal(badDecisions.ok, false);
    assert.match(badDecisions.error, /^decisions:/);

    const badRuns = listSystemTasks({ decisions: [], runs: 42 });
    assert.equal(badRuns.ok, false);
    assert.match(badRuns.error, /^runs:/);

    const badRow = listSystemTasks({ decisions: ["not-an-object"], runs: [] });
    assert.equal(badRow.ok, false);
    assert.match(badRow.error, /decisions\[0\] must be an object/);
  });
});

describe("buildAdvice — 建议必带可回查证据，不足不凑", () => {
  const EVIDENCE = [
    { kind: "team", ref: "fleet_morning" },
    { kind: "turn", ref: "turn_20261219_004" },
    { kind: "week", ref: "2026-W51" },
  ];

  it("returns a traceable advice carrying normalized evidence", () => {
    const r = buildAdvice({
      topic: "加岗建议",
      text: "建议给晨报团队加一个情报岗，近一周失败回合集中在情报采集。",
      evidence: EVIDENCE,
    });
    assert.equal(r.ok, true);
    assert.equal(r.status, "advised");
    assert.equal(r.traceable, true);
    assert.equal(r.advice.topic, "加岗建议");
    assert.match(r.advice.text, /情报岗/);
    assert.deepEqual(r.advice.evidence, EVIDENCE);
    assert.deepEqual(r.evidence, EVIDENCE);
  });

  it("accepts a bare string or single {kind, ref} evidence and normalizes it", () => {
    const asString = buildAdvice({ text: "建议下周再复盘一次。", evidence: "turn:t_20261219_001" });
    assert.equal(asString.ok, true);
    assert.deepEqual(asString.evidence, [{ kind: null, ref: "turn:t_20261219_001" }]);

    const asObject = buildAdvice({ text: "建议下周再复盘一次。", evidence: { kind: "turn", ref: "turn_9" } });
    assert.equal(asObject.ok, true);
    assert.deepEqual(asObject.evidence, [{ kind: "turn", ref: "turn_9" }]);
  });

  it("refuses missing evidence with 「证据不足以建议」 (no padded fallback)", () => {
    for (const bad of [undefined, null, [], "", "   ", [""], ["   "]]) {
      const r = buildAdvice({ text: "建议给晨报团队加岗。" , evidence: bad });
      assert.equal(r.ok, false, `evidence=${JSON.stringify(bad)} must be refused`);
      assert.equal(r.status, "insufficient-evidence");
      assert.equal(r.message, INSUFFICIENT_EVIDENCE);
      assert.equal(r.message, "证据不足以建议");
      assert.equal(r.error, "证据不足以建议");
      assert.equal(r.advice, null);
      assert.deepEqual(r.evidence, []);
      assert.ok(r.reason, "refusal names the reason");
    }
  });

  it("refuses placeholder refs (TBD / n/a / 暂无 / ?) — they are not traceable", () => {
    for (const ref of ["TBD", "tbd", "N/A", "none", "null", "?", "？", "暂无", "待补", "无"]) {
      const r = buildAdvice({ text: "建议加岗。", evidence: [{ kind: "team", ref }] });
      assert.equal(r.ok, false, `placeholder ref ${ref} must be refused`);
      assert.equal(r.message, INSUFFICIENT_EVIDENCE);
      assert.match(r.reason, /not traceable/);
    }
  });

  it("refuses evidence entries without a ref, with a bad shape, or with an unknown kind", () => {
    const noRef = buildAdvice({ text: "建议加岗。", evidence: [{ kind: "team" }] });
    assert.equal(noRef.ok, false);
    assert.equal(noRef.message, INSUFFICIENT_EVIDENCE);
    assert.match(noRef.reason, /non-empty ref/);

    const badShape = buildAdvice({ text: "建议加岗。", evidence: [42] });
    assert.equal(badShape.ok, false);
    assert.equal(badShape.message, INSUFFICIENT_EVIDENCE);
    assert.match(badShape.reason, /non-empty string or \{ kind\?, ref \}/);

    const badKind = buildAdvice({ text: "建议加岗。", evidence: [{ kind: "vibes", ref: "fleet_morning" }] });
    assert.equal(badKind.ok, false);
    assert.equal(badKind.message, INSUFFICIENT_EVIDENCE);
    assert.match(badKind.reason, /kind must be one of/);
  });

  it("refuses an advice when ANY evidence entry is untraceable (does not smuggle junk next to a good ref)", () => {
    const r = buildAdvice({
      text: "建议加岗。",
      evidence: [{ kind: "team", ref: "fleet_morning" }, "TBD"],
    });
    assert.equal(r.ok, false);
    assert.equal(r.message, INSUFFICIENT_EVIDENCE);
    assert.deepEqual(r.evidence, []);
  });

  it("accepts every declared evidence kind", () => {
    for (const kind of EVIDENCE_KINDS) {
      const r = buildAdvice({ text: `基于 ${kind} 的建议。`, evidence: [{ kind, ref: `${kind}_20261219` }] });
      assert.equal(r.ok, true, `kind ${kind} should be accepted`);
      assert.deepEqual(r.evidence, [{ kind, ref: `${kind}_20261219` }]);
    }
  });

  it("checks refs against knownRefs (可回查): found passes, missing is refused as insufficient evidence", () => {
    const knownRefs = ["fleet_morning", "turn_20261219_004", "2026-W51"];
    const ok = buildAdvice({ text: "建议加岗。", evidence: [{ kind: "team", ref: "fleet_morning" }], knownRefs });
    assert.equal(ok.ok, true);

    const missing = buildAdvice({ text: "建议加岗。", evidence: [{ kind: "turn", ref: "turn_invented_999" }], knownRefs });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, "insufficient-evidence");
    assert.equal(missing.message, INSUFFICIENT_EVIDENCE);
    assert.match(missing.reason, /not found in known ledger refs/);
    assert.deepEqual(missing.evidence, []);

    // "kind:ref" form in knownRefs also resolves
    const keyed = buildAdvice({ text: "建议加岗。", evidence: [{ kind: "turn", ref: "t9" }], knownRefs: ["turn:t9"] });
    assert.equal(keyed.ok, true);
  });

  it("refuses missing/blank/oversized advice text as invalid input (not as insufficient evidence)", () => {
    for (const input of [null, "advice", [], {}, { text: "   ", evidence: "turn:t1" }]) {
      const r = buildAdvice(input);
      assert.equal(r.ok, false);
      assert.equal(r.status, "invalid-input");
    }
    const long = buildAdvice({ text: "长".repeat(MAX_ADVICE_CHARS + 1), evidence: "turn:t1" });
    assert.equal(long.ok, false);
    assert.equal(long.status, "invalid-input");
    assert.match(long.error, /exceeds/);
  });

  it("accepts text aliases (advice / suggestion / statement / summary)", () => {
    for (const key of ["advice", "suggestion", "statement", "summary"]) {
      const r = buildAdvice({ [key]: "建议先复盘。", evidence: "week:2026-W51" });
      assert.equal(r.ok, true, `text alias ${key} should work`);
      assert.equal(r.advice.text, "建议先复盘。");
    }
  });
});

describe("toDecisionProposal — 改动建议只入拍板队列，未批零变化", () => {
  it("queues a config-change proposal in the existing owner decision queue with zero changes applied", () => {
    const r = toDecisionProposal(validProposal());
    assert.equal(r.ok, true);
    assert.equal(r.queued, true);
    assert.equal(r.applied, false);
    assert.deepEqual(r.appliedChanges, []);
    assert.equal(r.awaitsOwnerDecision, true);
    assert.match(r.message, /拍板队列/);
    assert.match(r.message, /零变化/);

    assert.deepEqual(r.queue, {
      contract: "agent-fleet-decision-lane",
      entry: "owner-decision-queue",
      itemType: "config-change",
      state: "open",
    });

    const changes = validProposal().changes;
    assert.deepEqual(r.pendingChanges, changes);
    assert.deepEqual(r.decision.detail.changes, changes);

    // The decision item keeps the existing fleet-iteration config-change shape.
    assert.equal(r.decision.id, "d_prop_001");
    assert.equal(r.decision.question, "是否给「晨报团队」加岗「情报岗」？");
    assert.equal(r.decision.itemType, PROPOSAL_QUEUE.itemType);
    assert.equal(r.decision.state, "open");
    assert.equal(r.decision.severity, "normal");
    assert.deepEqual(r.decision.queue, {
      contract: "agent-fleet-decision-lane",
      entry: "owner-decision-queue",
    });
    assert.equal(r.decision.detail.summary, "给晨报团队加一个情报岗");
    assert.equal(r.decision.detail.kind, "steward-change-proposal");
    assert.equal(r.decision.detail.proposedBy, "steward");
    assert.deepEqual(r.decision.detail.evidence, validProposal().evidence);
    assert.deepEqual(r.decision.evidence, validProposal().evidence);
  });

  it("defaults to 2 structured options (approve / reject) when options are omitted", () => {
    const r = toDecisionProposal(validProposal({ options: undefined }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.decision.options, DEFAULT_PROPOSAL_OPTIONS.map((o) => ({ ...o })));
    assert.equal(r.decision.options.length, 2);
    for (const opt of r.decision.options) {
      assert.ok(opt.value && opt.label);
    }
  });

  it("honours caller-supplied 2–6 structured options and refuses out-of-range options", () => {
    const custom = [
      { value: "approve", label: "批准加岗" },
      { value: "hold", label: "暂缓到下周" },
      { value: "reject", label: "驳回" },
    ];
    const ok = toDecisionProposal(validProposal({ options: custom }));
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.decision.options, custom);

    const one = toDecisionProposal(validProposal({ options: [{ value: "approve", label: "批准" }] }));
    assert.equal(one.ok, false);
    assert.match(one.error, /2 to 6/);

    const seven = toDecisionProposal(
      validProposal({
        options: Array.from({ length: 7 }, (_, i) => ({ value: `o${i}`, label: `选项 ${i}` })),
      }),
    );
    assert.equal(seven.ok, false);
    assert.match(seven.error, /2 to 6/);
  });

  it("refuses missing / placeholder / unknown-kind evidence with 「证据不足以建议」", () => {
    const missing = toDecisionProposal(validProposal({ evidence: undefined }));
    assert.equal(missing.ok, false);
    assert.equal(missing.status, "insufficient-evidence");
    assert.equal(missing.message, INSUFFICIENT_EVIDENCE);
    assert.equal(missing.applied, undefined);

    const empty = toDecisionProposal(validProposal({ evidence: [] }));
    assert.equal(empty.ok, false);
    assert.equal(empty.message, INSUFFICIENT_EVIDENCE);

    const placeholder = toDecisionProposal(validProposal({ evidence: ["TBD"] }));
    assert.equal(placeholder.ok, false);
    assert.equal(placeholder.message, INSUFFICIENT_EVIDENCE);

    const badKind = toDecisionProposal(validProposal({ evidence: [{ kind: "rumor", ref: "x" }] }));
    assert.equal(badKind.ok, false);
    assert.equal(badKind.message, INSUFFICIENT_EVIDENCE);
  });

  it("refuses a proposal that does not name what would change (missing / empty changes)", () => {
    for (const changes of [undefined, null, {}, []]) {
      const r = toDecisionProposal(validProposal({ changes }));
      assert.equal(r.ok, false, `changes=${JSON.stringify(changes)} must be refused`);
      assert.match(r.error, /changes must be a non-empty/);
    }
  });

  it("derives the question from summary when question is omitted, and accepts an array of changes", () => {
    const r = toDecisionProposal(
      validProposal({
        question: undefined,
        changes: [{ op: "add-post", fleetId: "fleet_morning", title: "情报岗" }],
      }),
    );
    assert.equal(r.ok, true);
    assert.equal(r.decision.question, "改动提议 · 给晨报团队加一个情报岗");
    assert.ok(Array.isArray(r.pendingChanges));
    assert.equal(r.pendingChanges.length, 1);
    assert.deepEqual(r.decision.detail.changes, r.pendingChanges);
  });

  it("refuses a proposal with neither question nor summary, or non-object input", () => {
    const noQuestion = toDecisionProposal(validProposal({ question: undefined, summary: undefined }));
    assert.equal(noQuestion.ok, false);
    assert.match(noQuestion.error, /question \(or summary\) is required/);

    assert.equal(toDecisionProposal(null).ok, false);
    assert.equal(toDecisionProposal("proposal").ok, false);
  });

  it("shares option/evidence validation with buildDecisionItem (same refusal as the decision lane)", () => {
    const badRec = toDecisionProposal(validProposal({ recommendation: "not-an-option" }));
    assert.equal(badRec.ok, false);
    assert.match(badRec.error, /recommendation must name one of the option values/);

    const badSeverity = toDecisionProposal(validProposal({ severity: "urgent" }));
    assert.equal(badSeverity.ok, false);
    assert.match(badSeverity.error, /severity must be one of/);
  });
});

describe("guardProposalApply — 未批零变化（owner decision is the gate）", () => {
  it("applies zero changes when the owner has not decided yet", () => {
    const proposal = toDecisionProposal(validProposal());
    for (const decision of [undefined, null]) {
      const g = guardProposalApply(proposal, decision);
      assert.equal(g.ok, true);
      assert.equal(g.decided, false);
      assert.equal(g.allowed, false);
      assert.equal(g.applied, false);
      assert.deepEqual(g.appliedChanges, []);
      assert.deepEqual(g.actions, []);
      assert.deepEqual(g.pendingChanges, proposal.pendingChanges);
    }
  });

  it("refuses a decision made by anyone other than the owner (不代拍) with zero changes", () => {
    const proposal = toDecisionProposal(validProposal());
    const g = guardProposalApply(proposal, { by: "steward", kind: "approve", choice: "approve" });
    assert.equal(g.ok, false);
    assert.equal(g.allowed, false);
    assert.equal(g.applied, false);
    assert.deepEqual(g.appliedChanges, []);
    assert.deepEqual(g.actions, []);
    assert.match(g.error, /only the owner may decide/);
  });

  it("applies zero changes on owner reject", () => {
    const proposal = toDecisionProposal(validProposal());
    const g = guardProposalApply(proposal, { by: "owner", kind: "reject", note: "先不加岗" });
    assert.equal(g.ok, true);
    assert.equal(g.decided, true);
    assert.equal(g.outcome, "rejected");
    assert.equal(g.allowed, false);
    assert.equal(g.applied, false);
    assert.deepEqual(g.appliedChanges, []);
    assert.deepEqual(g.actions, []);
  });

  it("refuses an approval whose choice is not one of the proposal options with zero changes", () => {
    const proposal = toDecisionProposal(validProposal());
    const g = guardProposalApply(proposal, { by: "owner", kind: "approve", choice: "launch-rocket" });
    assert.equal(g.ok, false);
    assert.equal(g.allowed, false);
    assert.equal(g.applied, false);
    assert.deepEqual(g.appliedChanges, []);
    assert.deepEqual(g.actions, []);
    assert.match(g.error, /choice must be one of/);
  });

  it("releases the pending changes only on owner approve with a valid choice", () => {
    const proposal = toDecisionProposal(validProposal());
    const g = guardProposalApply(proposal, { by: "owner", kind: "approve", choice: "approve", note: "同意" });
    assert.equal(g.ok, true);
    assert.equal(g.decided, true);
    assert.equal(g.allowed, true);
    assert.equal(g.outcome, "approved");
    assert.equal(g.choice, "approve");
    assert.equal(g.applied, true);
    assert.deepEqual(g.appliedChanges, proposal.pendingChanges);
    assert.deepEqual(g.pendingChanges, []);
    assert.equal(g.actions.length, 1);
    assert.equal(g.actions[0].type, "apply-approved-change");
    assert.equal(g.actions[0].choice, "approve");
    assert.deepEqual(g.actions[0].changes, proposal.pendingChanges);
  });

  it("accepts a bare decision item (not just the proposal envelope) and refuses a missing proposal", () => {
    const proposal = toDecisionProposal(validProposal());
    const g = guardProposalApply(proposal.decision, { by: "owner", kind: "approve", choice: "approve" });
    assert.equal(g.ok, true);
    assert.equal(g.applied, true);
    assert.deepEqual(g.appliedChanges, proposal.pendingChanges);

    const missing = guardProposalApply(null, { by: "owner", kind: "approve", choice: "approve" });
    assert.equal(missing.ok, false);
    assert.equal(missing.applied, false);
    assert.deepEqual(missing.appliedChanges, []);
    assert.deepEqual(missing.actions, []);
  });
});