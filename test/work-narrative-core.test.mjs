// Pure unit tests for the Work Narrative core (work-narrative/1):
// deterministic ids, event normalization, evidence-cited digests and markdown.
import test from "node:test";
import assert from "node:assert/strict";
import {
  WORK_NARRATIVE_SCHEMA,
  WorkNarrativeError,
  buildNarrativeDigest,
  narrativeContextFromGoal,
  narrativeIdFor,
  normalizeEvent,
  normalizeNarrative,
  normalizeNarrativeReadSeq,
  narrativeReadInfo,
  renderNarrativeMarkdown,
  summarizeEvidence,
} from "../lib/work-narrative.js";
import { GOAL_LOOP_SCHEMA, GOAL_LOOP_ROUND_SCHEMA } from "../lib/goal-loop.js";

test("narrativeIdFor prefixes each kind and rejects unknown/empty", () => {
  assert.equal(narrativeIdFor("goal", "g1"), "goal:g1");
  assert.equal(narrativeIdFor("change", "c1"), "change:c1");
  assert.equal(narrativeIdFor("work", "w1"), "work:w1");
  assert.equal(narrativeIdFor("fleet_duty", "steward"), "fleet:steward");
  assert.throws(() => narrativeIdFor("nope", "x"), (e) => e instanceof WorkNarrativeError && e.code === "WORK_NARRATIVE_INVALID");
  assert.throws(() => narrativeIdFor("goal", "  "), (e) => e.code === "WORK_NARRATIVE_INVALID");
});

test("normalizeNarrative/Event fill defaults and sanitize status/severity", () => {
  const n = normalizeNarrative({
    kind: "goal",
    subjectId: "g1",
    title: " 目标 ",
    status: "bogus",
    evidence: ["e1", { kind: "k", label: "l", value: 3 }],
    createdAt: 10,
    updatedAt: 20,
  });
  assert.equal(n.schema, WORK_NARRATIVE_SCHEMA);
  assert.equal(n.narrativeId, "goal:g1");
  assert.equal(n.title, "目标");
  assert.equal(n.status, "unknown");
  assert.equal(n.evidence.length, 2);
  assert.deepEqual(n.evidence[0], { kind: "note", label: "证据", value: "e1" });
  assert.equal(n.evidence[1].value, "3");

  assert.throws(() => normalizeEvent({ narrativeId: "", eventId: "x" }), (e) => e.code === "WORK_NARRATIVE_INVALID");
  assert.throws(() => normalizeEvent({ narrativeId: "goal:g1", eventId: "" }), (e) => e.code === "WORK_NARRATIVE_INVALID");
  const ev = normalizeEvent({ narrativeId: "goal:g1", eventId: "ev1", kind: "x", severity: "bogus", occurredAt: "2026-12-26T00:00:00Z" });
  assert.equal(ev.severity, "info");
  assert.equal(ev.occurredAt, Date.parse("2026-12-26T00:00:00Z"));
});

test("summarizeEvidence formats labels/values and caps list", () => {
  assert.equal(summarizeEvidence([]), "无证据");
  assert.equal(
    summarizeEvidence([{ label: "测试", value: "green" }, { label: "commit", value: "abc" }]),
    "测试：green；commit：abc",
  );
  const many = Array.from({ length: 5 }, (_, i) => ({ label: `e${i}`, value: "v" }));
  assert.match(summarizeEvidence(many, { max: 2 }), /等 5 条$/);
});

test("buildNarrativeDigest is deterministic and every bullet cites ev:<eventId>", () => {
  const narrative = normalizeNarrative({
    kind: "change",
    subjectId: "demo",
    title: "变更：演示",
    status: "active",
    phase: "verifying",
    summary: "阶段 verifying · 任务 1/2",
    nextAction: "运行真实可见面验证",
  });
  const events = [
    normalizeEvent({ narrativeId: narrative.narrativeId, eventId: "ev-1", seq: 1, kind: "change_phase", title: "阶段 planned", evidence: [{ label: "phase", value: "planned" }], occurredAt: 100 }),
    normalizeEvent({ narrativeId: narrative.narrativeId, eventId: "ev-2", seq: 2, kind: "verify_evidence", title: "证据包", severity: "success", evidence: [{ label: "verdict", value: "pass" }], occurredAt: 200 }),
  ];
  const d1 = buildNarrativeDigest({ narrative, events, kind: "milestone", now: 1000 });
  const d2 = buildNarrativeDigest({ narrative, events, kind: "milestone", now: 2000 });
  assert.equal(d1.digestId, d2.digestId, "digestId independent of now");
  assert.equal(d1.eventCount, 2);
  assert.equal(d1.throughSeq, 2);
  assert.match(d1.text, /\[ev:ev-1\]/);
  assert.match(d1.text, /\[ev:ev-2\]/);
  assert.deepEqual(d1.citations.map((c) => c.eventId), ["ev-1", "ev-2"]);
  // window filtering only cites in-window events
  const w = buildNarrativeDigest({ narrative, events, kind: "weekly", from: 150, to: 250, now: 1000 });
  assert.equal(w.eventCount, 1);
  assert.deepEqual(w.citations.map((c) => c.eventId), ["ev-2"]);
  assert.throws(() => buildNarrativeDigest({ narrative, events, kind: "bogus" }), (e) => e.code === "WORK_NARRATIVE_INVALID");
});

test("renderNarrativeMarkdown includes overview, evidence, timeline citations and digests", () => {
  const narrative = normalizeNarrative({
    kind: "goal",
    subjectId: "g1",
    title: "目标：演示",
    status: "paused",
    phase: "paused",
    summary: "已暂停 · 原因 no_progress",
    nextAction: "补充候选",
    evidence: [{ kind: "pause", label: "暂停原因", value: "no_progress" }],
  });
  const events = [normalizeEvent({ narrativeId: narrative.narrativeId, eventId: "ev-1", kind: "goal_paused", title: "目标暂停", body: "no_progress", occurredAt: 100 })];
  const digest = buildNarrativeDigest({ narrative, events, kind: "weekly", now: 500 });
  const md = renderNarrativeMarkdown({
    narrative: { ...narrative, topicRoomId: "zy_1" },
    events: [{ ...events[0], seq: 1 }],
    digests: [digest],
    readInfo: { lastSeq: 1, lastReadSeq: 0, unreadCount: 1 },
    now: 500,
  });
  assert.match(md, /^# 目标：演示/);
  assert.match(md, /暂停原因：no_progress/);
  assert.match(md, /zy_1/);
  assert.match(md, /\[ev:ev-1\]/);
  assert.match(md, /## 摘要与周报/);
  assert.match(md, /unread=1/);
});

test("read info / normalizeNarrativeReadSeq clamp to [0,lastSeq]", () => {
  assert.deepEqual(narrativeReadInfo({ lastSeq: 5, lastReadSeq: 2 }), { lastSeq: 5, lastReadSeq: 2, unreadCount: 3 });
  assert.deepEqual(narrativeReadInfo({ lastSeq: 5, lastReadSeq: 9 }), { lastSeq: 5, lastReadSeq: 5, unreadCount: 0 });
  assert.equal(normalizeNarrativeReadSeq(null, 5), 5);
  assert.equal(normalizeNarrativeReadSeq(99, 5), 5);
  assert.equal(normalizeNarrativeReadSeq(-3, 5), 0);
  assert.equal(normalizeNarrativeReadSeq("abc", 5), 5);
});

test("narrativeContextFromGoal projects active/paused/completed states", () => {
  const contract = {
    schema: GOAL_LOOP_SCHEMA,
    goalId: "g-ctx",
    space: "tide",
    title: "上下文目标",
    objective: "o",
    definitionOfDone: ["d"],
    nonGoals: [],
    budget: { maxRounds: 5, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [{ id: "c1", title: "候选一", evidence: ["e"], value: 5, riskReduction: 3, cost: 1 }],
  };
  const round = {
    schema: GOAL_LOOP_ROUND_SCHEMA,
    roundId: "g-ctx:r1",
    goalId: "g-ctx",
    roundNumber: 1,
    candidateId: "c1",
    candidate: contract.candidates[0],
    status: "local_converging",
    localAttempts: 1,
    ciRetries: 0,
    events: [],
    execution: {},
    createdAt: 10,
    updatedAt: 10,
    finishedAt: null,
  };
  const active = narrativeContextFromGoal({
    goal: { goalId: "g-ctx", space: "tide", status: "active", contract, updatedAt: 10 },
    rounds: [round],
    now: 100,
  });
  assert.equal(active.status, "active");
  assert.equal(active.phase, "local_converging");
  assert.equal(active.currentRound, 1);
  assert.equal(active.currentCandidateId, "c1");
  assert.equal(active.totalRounds, 1);
  assert.match(active.summary, /第 1 轮/);

  const paused = narrativeContextFromGoal({
    goal: { goalId: "g-ctx", space: "tide", status: "paused", pauseReason: "operator_paused", contract, updatedAt: 20 },
    rounds: [],
    now: 100,
  });
  assert.equal(paused.status, "paused");
  assert.equal(paused.phase, "paused");
  assert.match(paused.summary, /operator_paused/);

  const completed = narrativeContextFromGoal({
    goal: { goalId: "g-ctx", space: "tide", status: "completed", contract, updatedAt: 30 },
    rounds: [{ ...round, status: "verified" }],
    now: 100,
  });
  assert.equal(completed.status, "completed");
  assert.equal(completed.phase, "completed");
});