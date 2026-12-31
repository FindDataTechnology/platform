// PostgreSQL integration tests for Work Narrative (work-narrative/1):
// temporary database on the shared 5432 instance, real Goal Loop store,
// Zhiyu topic sink on a throwaway zhiyu_test schema, and all four projectors.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { createNarrativeTopicSink } from "../lib/work-narrative-topic.js";
import {
  projectChangeNarrative,
  projectFleetDutyNarratives,
  projectGoalNarrative,
  projectWorkNarratives,
  syncWorkNarratives,
} from "../lib/work-narrative-projectors.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";
import { declareGoal, pauseGoal, resumeGoal, tickGoal, recordGoalEvent } from "../lib/goal-loop-controller.js";
import { GOAL_LOOP_SCHEMA } from "../lib/goal-loop.js";
import { createZhiyuStore } from "../gateway/zhiyu/store.js";
import { narrativeMain } from "../facet/cli/narrative-commands.mjs";
import { goalMain } from "../facet/cli/goal-commands.mjs";

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_NARRATIVE_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_narrative_test_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

if (pgAvailable) {
  let admin = null;
  try {
    admin = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    admin = null;
    testUrl = withDatabase(baseUrl, dbName);
  } catch (err) {
    pgAvailable = false;
    if (admin) {
      try { await admin.end(); } catch { /* ignore */ }
    }
    console.log(`[work-narrative-pg] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "facet-narrative-"));

test.after(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  if (baseUrl) {
    try {
      const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await cleanup.end();
    } catch { /* best-effort */ }
  }
});

function contract(goalId) {
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId,
    space: "tide",
    title: `目标 ${goalId}`,
    objective: "把持续工作叙事做完整",
    definitionOfDone: ["事件投影可追溯"],
    nonGoals: [],
    budget: { maxRounds: 4, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [
      { id: "c1", title: "候选一", description: "先做核心", evidence: ["lib/work-narrative.js"], value: 5, riskReduction: 3, cost: 1 },
      { id: "c2", title: "候选二", description: "再做看板", evidence: ["facet/web/public/work-narratives.html"], value: 4, riskReduction: 2, cost: 2 },
    ],
  };
}

test("PG store: upsert, idempotent append, unread cursor, digest and delete", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const store = createWorkNarrativeStore({ url: testUrl });
  try {
    const n = await store.upsertNarrative({
      kind: "goal",
      subjectId: "g-store",
      space: "tide",
      title: "目标：存储测试",
      objective: "验证 PG 存储",
      status: "active",
      phase: "local_converging",
      summary: "进行中 · 第 1 轮",
      nextAction: "继续执行",
      evidence: [{ label: "候选", value: "c1" }],
      createdAt: 100,
      updatedAt: 100,
    });
    assert.equal(n.narrativeId, "goal:g-store");
    assert.equal(n.lastSeq, 0);

    const e1 = await store.appendEvent({
      narrativeId: "goal:g-store",
      eventId: "ev-1",
      kind: "goal_declared",
      title: "目标声明",
      occurredAt: 110,
      evidence: [{ label: "goal", value: "g-store" }],
    });
    assert.equal(e1.inserted, true);
    assert.equal(e1.event.seq, 1);
    const dup = await store.appendEvent({
      narrativeId: "goal:g-store",
      eventId: "ev-1",
      kind: "goal_declared",
      title: "目标声明（重复）",
      occurredAt: 110,
    });
    assert.equal(dup.inserted, false);
    assert.equal(dup.event.seq, 1);
    const e2 = await store.appendEvent({
      narrativeId: "goal:g-store",
      eventId: "ev-2",
      kind: "round_started",
      title: "第 1 轮开始",
      occurredAt: 120,
    });
    assert.equal(e2.event.seq, 2);

    const events = await store.listEvents("goal:g-store");
    assert.deepEqual(events.map((e) => e.eventId), ["ev-1", "ev-2"]);

    const unread = await store.listNarratives({ reader: "owner@local" });
    assert.equal(unread.length, 1);
    assert.equal(unread[0].unreadCount, 2);
    assert.equal(unread[0].lastReadSeq, 0);
    const filtered = await store.listNarratives({ q: "存储", reader: "owner@local" });
    assert.equal(filtered.length, 1);
    assert.equal((await store.listNarratives({ q: "no-such-title", reader: "owner@local" })).length, 0);

    const partial = await store.markRead("owner@local", "goal:g-store", 1, 200);
    assert.deepEqual(partial, { lastSeq: 2, lastReadSeq: 1, unreadCount: 1 });
    const unreadOnly = await store.listNarratives({ unreadOnly: true, reader: "owner@local" });
    assert.equal(unreadOnly.length, 1);
    const allRead = await store.markRead("owner@local", "goal:g-store", null, 210);
    assert.equal(allRead.unreadCount, 0);
    assert.equal((await store.listNarratives({ unreadOnly: true, reader: "owner@local" })).length, 0);
    const facets = await store.narrativeFacets({ reader: "owner@local" });
    assert.equal(facets.total, 1);
    assert.equal(facets.byKind.goal, 1);

    const digest = await store.createDigest("goal:g-store", { kind: "milestone", now: 300 });
    assert.equal(digest.eventCount, 2);
    assert.match(digest.text, /\[ev:ev-1\]/);
    assert.deepEqual(digest.citations.map((c) => c.eventId), ["ev-1", "ev-2"]);
    const digests = await store.listDigests("goal:g-store");
    assert.equal(digests.length, 1);

    assert.equal((await store.listUnsyncedEvents("goal:g-store")).length, 2);
    const synced = await store.markEventTopicSynced("ev-1", 7, 400);
    assert.equal(synced.topicSeq, 7);
    assert.equal((await store.listUnsyncedEvents("goal:g-store")).length, 1);
    const topicUpdated = await store.updateNarrativeTopic("goal:g-store", { topicRoomId: "zy_test", topicSyncState: "linked", topicSyncError: null });
    assert.equal(topicUpdated.topicRoomId, "zy_test");

    assert.equal(await store.deleteNarrative("goal:g-store"), true);
    assert.equal(await store.getNarrative("goal:g-store"), null);
    assert.equal((await store.listEvents("goal:g-store")).length, 0);
  } finally {
    await store.close();
  }
});

test("Goal projector writes narrative events and syncs one long-lived Zhiyu topic idempotently", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  const goalStore = createGoalLoopStore({ url: testUrl });
  const zhiyuStore = createZhiyuStore({ file: path.join(TMP, "zhiyu-topics.db") });
  const sink = createNarrativeTopicSink({ zhiyuStore, ownerEmail: "owner@local" });
  try {
    await declareGoal({ store: goalStore, contract: contract("g-proj") });
    await tickGoal({ store: goalStore, goalId: "g-proj" });
    await recordGoalEvent({ store: goalStore, goalId: "g-proj", event: { type: "local_green", note: "本地通过" } });

    const first = await projectGoalNarrative({ narrativeStore, goalStore, goalId: "g-proj", sink, syncTopic: true });
    assert.equal(first.narrativeId, "goal:g-proj");
    assert.equal(first.created, true);
    assert.ok(first.eventsAdded >= 4);
    assert.equal(first.topic.ok, true);
    assert.equal(first.topic.created, true);
    const roomId = first.topic.roomId;
    assert.match(roomId, /^zy_/);

    const narrative = await narrativeStore.getNarrative("goal:g-proj", { reader: "owner@local" });
    assert.equal(narrative.kind, "goal");
    assert.equal(narrative.status, "active");
    assert.equal(narrative.topicRoomId, roomId);
    assert.equal(narrative.topicSyncState, "synced");
    const events = await narrativeStore.listEvents("goal:g-proj");
    const kinds = events.map((e) => e.kind);
    assert.ok(kinds.includes("goal_declared"));
    assert.ok(kinds.includes("candidate_added"));
    assert.ok(kinds.includes("round_started"));
    assert.ok(kinds.includes("local_green"));
    assert.ok(events.every((e) => e.topicSeq !== null), "all events synced to topic");

    const room = zhiyuStore.roomGet(roomId);
    assert.equal(room.kind, "topic");
    assert.equal(room.topicStatus, "open");
    assert.ok(room.refs.includes("narrative:goal:g-proj"));
    assert.ok(room.tags.includes("work-narrative"));
    const members = zhiyuStore.membersOf(roomId);
    assert.ok(members.some((m) => m.kind === "agent" && m.ref === "agent:facet-narrative"));
    assert.ok(members.some((m) => m.kind === "user" && m.ref === "owner@local"));
    const messages1 = zhiyuStore.messagesAfter(roomId, 0, { limit: 500 });
    const agentMsgs = messages1.filter((m) => m.kind === "agent");
    assert.equal(agentMsgs.length, events.length);
    assert.ok(agentMsgs.some((m) => m.meta && m.meta.eventId === "goal:g-proj:declared"));

    const second = await projectGoalNarrative({ narrativeStore, goalStore, goalId: "g-proj", sink, syncTopic: true });
    assert.equal(second.eventsAdded, 0);
    assert.equal(second.topic.ok, true);
    assert.equal(second.topic.roomId, roomId);
    assert.equal(second.topic.created, false);
    assert.equal(zhiyuStore.roomListFor("owner@local").filter((r) => r.kind === "topic").length, 1);
    assert.equal(zhiyuStore.messagesAfter(roomId, 0, { limit: 500 }).filter((m) => m.kind === "agent").length, events.length);

    await pauseGoal({ store: goalStore, goalId: "g-proj", reason: "operator_paused", note: "先停一下" });
    const paused = await projectGoalNarrative({ narrativeStore, goalStore, goalId: "g-proj", sink, syncTopic: true });
    assert.ok(paused.eventsAdded >= 1, "pause emits a goal_paused event (plus any round event)");
    assert.ok((await narrativeStore.listEvents("goal:g-proj")).some((e) => e.kind === "goal_paused"));
    assert.equal((await narrativeStore.getNarrative("goal:g-proj")).status, "paused");

    await resumeGoal({ store: goalStore, goalId: "g-proj" });
    const resumed = await projectGoalNarrative({ narrativeStore, goalStore, goalId: "g-proj", sink, syncTopic: true });
    assert.ok(resumed.eventsAdded >= 1);
    assert.ok((await narrativeStore.listEvents("goal:g-proj")).some((e) => e.kind === "goal_resumed"));
    assert.equal((await narrativeStore.getNarrative("goal:g-proj")).status, "active");
  } finally {
    zhiyuStore.close();
    await goalStore.close();
    await narrativeStore.close();
  }
});

test("Change / Work / Fleet projectors + combined sync (topics disabled)", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  const goalStore = createGoalLoopStore({ url: testUrl });
  const repoRoot = path.join(TMP, "repo");
  const changeDir = path.join(repoRoot, "openspec", "changes", "chg-demo");
  fs.mkdirSync(path.join(changeDir, "notes", "verify-evidence"), { recursive: true });
  fs.writeFileSync(path.join(changeDir, "tasks.md"), "- [x] 一\n- [ ] 二\n");
  fs.writeFileSync(
    path.join(changeDir, "notes", "verify-evidence", "bundle.json"),
    JSON.stringify({
      schema: "verify-evidence-bundle/1",
      bundleId: "bundle-demo",
      changeId: "chg-demo",
      verdict: "pass",
      commit: "abcdef1234567890",
      summary: "真实可见面验证通过",
      scenarios: [{ id: "s1" }, { id: "s2" }],
      executedAt: "2026-12-26T01:02:03Z",
    }),
  );
  const reportsDir = path.join(TMP, "reports");
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(
    path.join(reportsDir, "20261226-010000-steward-healthy.json"),
    JSON.stringify({
      schema: "steward-duty-report/1",
      duty: "steward",
      runAt: "2026-12-26T01:00:00Z",
      harness: "doubao",
      planned: { title: "主理人值守" },
      verdict: { status: "healthy", output: { summary: "一切正常", evidence: [{ command: "facet narrative", result: "ok" }], needsUserDecision: false } },
    }),
  );
  fs.writeFileSync(
    path.join(reportsDir, "20261226-020000-steward-issue.json"),
    JSON.stringify({
      schema: "steward-duty-report/1",
      duty: "steward",
      runAt: "2026-12-26T02:00:00Z",
      harness: "doubao",
      planned: { title: "主理人值守" },
      verdict: { status: "issue", output: { summary: "队列卡住", evidence: [{ command: "facet work list", result: "stuck" }], needsUserDecision: true, escalate: { reason: "需要人工拍板" } } },
    }),
  );
  try {
    await declareGoal({ store: goalStore, contract: contract("g-combined") });

    const change = await projectChangeNarrative({
      narrativeStore,
      repoRoot,
      change: {
        change_id: "chg-demo",
        phase: "verifying",
        blueprint_id: "bp-demo",
        intent: "# 演示变更\n\n验证 change 投影",
        acceptance: { tasks: [], scenarios: [] },
        created_at: 1000,
        updated_at: 2000,
        landed_sha: null,
      },
    });
    assert.equal(change.narrativeId, "change:chg-demo");
    assert.equal(change.eventsAdded, 2);
    const changeN = await narrativeStore.getNarrative("change:chg-demo");
    assert.equal(changeN.status, "active");
    assert.equal(changeN.phase, "verifying");
    assert.match(changeN.summary, /任务 1\/2/);
    assert.ok(changeN.evidence.some((e) => e.kind === "verify_bundle"));
    const changeEvents = await narrativeStore.listEvents("change:chg-demo");
    assert.ok(changeEvents.some((e) => e.kind === "change_phase"));
    assert.ok(changeEvents.some((e) => e.kind === "verify_evidence"));
    const again = await projectChangeNarrative({
      narrativeStore,
      repoRoot,
      change: { change_id: "chg-demo", phase: "verifying", blueprint_id: "bp-demo", intent: "# 演示变更", created_at: 1000, updated_at: 2000 },
    });
    assert.equal(again.eventsAdded, 0);

    const tasks = [
      { id: "w-goal", space: "local", state: "pending", card: { title: "goal 子任务", input: { goalLoop: { goalId: "g-combined", round: 1 } } }, createdAt: 10, updatedAt: 20, runs: 0 },
      { id: "w-ok", space: "local", state: "committed", stateReason: null, card: { title: "普通任务一", input: { prompt: "做事" }, capabilitySet: { digest: "cap:abc" } }, createdAt: 30, updatedAt: 40, runs: 2, lastRunState: "ok", lastRunAt: 40, evidence: { verdict: "pass" } },
      { id: "w-bad", space: "fleet", state: "predicate_failed", stateReason: "test failed", card: { title: "普通任务二", input: { prompt: "做事二" } }, createdAt: 50, updatedAt: 60, runs: 1, lastRunState: "failed" },
    ];
    const workStore = {
      listTasks(space) { return tasks.filter((x) => x.space === space); },
      listRecords(kind, { taskId }) { return taskId === "w-ok" && kind === "run" ? [{ seq: 1, at: 40, state: "committed", executor: "stub", verdict: "pass" }] : []; },
      close() {},
    };
    const work = await projectWorkNarratives({ narrativeStore, workStore, limit: 10 });
    assert.equal(work.count, 2, "goal-derived work tasks are excluded to avoid duplicate goals");
    assert.deepEqual(work.results.map((r) => r.narrativeId).sort(), ["work:w-bad", "work:w-ok"]);
    const okN = await narrativeStore.getNarrative("work:w-ok");
    assert.equal(okN.status, "completed");
    assert.equal(okN.phase, "committed");
    assert.ok(okN.evidence.some((e) => e.kind === "capability_set"));
    const okEvents = await narrativeStore.listEvents("work:w-ok");
    assert.ok(okEvents.some((e) => e.kind === "work_run"));
    const workAgain = await projectWorkNarratives({ narrativeStore, workStore, limit: 10 });
    assert.equal(workAgain.results.every((r) => r.eventsAdded === 0), true);

    const fleet = await projectFleetDutyNarratives({ narrativeStore, reportsDir, limit: 10 });
    assert.equal(fleet.count, 1);
    const fleetN = await narrativeStore.getNarrative("fleet:steward");
    assert.equal(fleetN.kind, "fleet_duty");
    assert.equal(fleetN.status, "blocked");
    assert.match(fleetN.nextAction, /需要用户拍板/);
    const fleetEvents = await narrativeStore.listEvents("fleet:steward");
    assert.equal(fleetEvents.length, 2);
    assert.ok(fleetEvents.some((e) => e.evidence.some((x) => x.kind === "decision")));
    const fleetAgain = await projectFleetDutyNarratives({ narrativeStore, reportsDir, limit: 10 });
    assert.equal(fleetAgain.results[0].eventsAdded, 0);

    const combined = await syncWorkNarratives({
      narrativeStore,
      goalStore,
      changes: false,
      work: false,
      fleet: false,
      topics: false,
      goalId: "g-combined",
    });
    assert.equal(combined.goals.count, 1);
    assert.equal(combined.topics.enabled, false);
    assert.ok(combined.goals.results[0].eventsAdded >= 3, "first projection emits declared+candidates");
    const combinedAgain = await syncWorkNarratives({
      narrativeStore,
      goalStore,
      changes: false,
      work: false,
      fleet: false,
      topics: false,
      goalId: "g-combined",
    });
    assert.equal(combinedAgain.goals.results[0].eventsAdded, 0);
    const list = await narrativeStore.listNarratives({ reader: "owner@local", limit: 50 });
    assert.ok(list.length >= 5);
  } finally {
    await goalStore.close();
    await narrativeStore.close();
  }
});

test("facet narrative CLI + facet goal auto narrative projection", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const saved = {
    FACET_GOAL_DATABASE_URL: process.env.FACET_GOAL_DATABASE_URL,
    FACET_NARRATIVE_DATABASE_URL: process.env.FACET_NARRATIVE_DATABASE_URL,
    NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT,
  };
  process.env.FACET_GOAL_DATABASE_URL = testUrl;
  process.env.FACET_NARRATIVE_DATABASE_URL = testUrl;
  process.env.NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT || "work-narrative-test";
  try {
    const goalFile = path.join(TMP, "goal-cli.json");
    fs.writeFileSync(goalFile, JSON.stringify(contract("g-cli")));
    const goalOut = [];
    const goalErr = [];
    const goalCode = await goalMain(["declare", "--file", goalFile], {
      log: (l) => goalOut.push(l),
      logError: (l) => goalErr.push(l),
    });
    assert.equal(goalCode, 0, goalErr.join("\n"));
    const declared = JSON.parse(goalOut[0]);
    assert.equal(declared.ok, true);
    assert.equal(declared.narrative.narrativeId, "goal:g-cli");
    assert.ok(declared.narrative.eventsAdded >= 2);

    const run = async (argv) => {
      const out = [];
      const err = [];
      const code = await narrativeMain(argv, { log: (l) => out.push(l), error: (l) => err.push(l) });
      return { code, lines: out, err };
    };
    const listed = await run(["list"]);
    assert.equal(listed.code, 0);
    const listObj = JSON.parse(listed.lines[0]);
    assert.ok(listObj.narratives.some((n) => n.narrativeId === "goal:g-cli"));

    const shown = await run(["show", "--id", "goal:g-cli"]);
    assert.equal(shown.code, 0);
    const showObj = JSON.parse(shown.lines[0]);
    assert.equal(showObj.narrative.kind, "goal");
    assert.ok(showObj.events.length >= 2);

    const read = await run(["read", "--id", "goal:g-cli"]);
    assert.equal(read.code, 0);
    assert.equal(JSON.parse(read.lines[0]).readInfo.unreadCount, 0);

    const digest = await run(["digest", "--id", "goal:g-cli", "--kind", "milestone"]);
    assert.equal(digest.code, 0);
    assert.match(JSON.parse(digest.lines[0]).digests[0].text, /\[ev:goal:g-cli:declared\]/);

    const exported = await run(["export", "--id", "goal:g-cli"]);
    assert.equal(exported.code, 0);
    assert.match(JSON.parse(exported.lines[0]).markdown, /# 目标：目标 g-cli/);

    const synced = await run(["sync", "--goal", "g-cli", "--no-topics", "--no-changes", "--no-work", "--no-fleet"]);
    assert.equal(synced.code, 0);
    const syncObj = JSON.parse(synced.lines[0]);
    assert.equal(syncObj.sync.goals.count, 1);
    assert.equal(syncObj.sync.goals.results[0].eventsAdded, 0);

    const missing = await run(["show", "--id", "goal:nope"]);
    assert.equal(missing.code, 1);
    assert.match(missing.err[0], /WORK_NARRATIVE_NOT_FOUND/);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});