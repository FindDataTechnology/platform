// PostgreSQL integration tests for long-term collaboration:
//   - work-narrative auto-projection runner (runs, lag, failure/retry recovery,
//     partial failure isolation, sourceVersion/fingerprint, topic idempotency)
//   - context pack over real PG, cross-harness (doubao-acp + doubao-cdp) relay
//     through real openWorkHarnessSession + createSessionHarnessExecutor.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { createNarrativeTopicSink } from "../lib/work-narrative-topic.js";
import { syncWorkNarratives } from "../lib/work-narrative-projectors.js";
import { runProjectionTick } from "../lib/work-narrative-projection-runner.js";
import { startNarrativeProjectionSchedule } from "../facet/narrative-projection-schedule.js";
import { loadNarrativeContext, renderContextPackMarkdown } from "../lib/work-narrative-context.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";
import { declareGoal, recordGoalEvent, tickGoal } from "../lib/goal-loop-controller.js";
import { GOAL_LOOP_SCHEMA } from "../lib/goal-loop.js";
import { createZhiyuStore } from "../gateway/zhiyu/store.js";
import { openWorkHarnessSession } from "../facet/cli/work-session.mjs";
import { createSessionHarnessExecutor } from "../packages/facet-kernel/src/work.js";
import { narrativeMain } from "../facet/cli/narrative-commands.mjs";
import { runTool, TOOLS } from "../server/work-narrative-mcp.js";

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_NARRATIVE_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_narrative_ctx_test_${process.pid}_${Date.now().toString(36)}`;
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
    if (admin) { try { await admin.end(); } catch { /* ignore */ } }
    console.log(`[work-narrative-context-pg] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "facet-narrative-ctx-"));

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
    objective: "让长期协作叙事自动投影并把上下文带给每个 harness",
    definitionOfDone: ["投影自动刷新", "上下文包跨 harness 接力"],
    nonGoals: [],
    budget: { maxRounds: 5, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [
      { id: "c1", title: "自动投影", description: "常驻 tick 与失败重试", evidence: ["lib/work-narrative-projection-runner.js"], value: 5, riskReduction: 4, cost: 2 },
      { id: "c2", title: "上下文包", description: "确定性上下文包 + MCP", evidence: ["lib/work-narrative-context.js"], value: 5, riskReduction: 3, cost: 2 },
    ],
  };
}

const G_AUTO = "g-auto";

async function seedGoal(goalStore, goalId) {
  await declareGoal({ store: goalStore, contract: contract(goalId) });
  await tickGoal({ store: goalStore, goalId });
  await recordGoalEvent({ store: goalStore, goalId, event: { type: "local_green", note: "本地基线通过" } });
}

test("auto projection tick records run/lag, stamps sourceVersion+fingerprint, and is idempotent with Zhiyu topic", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  const goalStore = createGoalLoopStore({ url: testUrl });
  const zhiyuStore = createZhiyuStore({ file: path.join(TMP, "zhiyu-auto.db") });
  const sink = createNarrativeTopicSink({ zhiyuStore, ownerEmail: "owner@local" });
  try {
    await seedGoal(goalStore, G_AUTO);
    const syncFn = ({ narrativeStore: ns, env, now }) => syncWorkNarratives({
      narrativeStore: ns,
      goalStore,
      sink,
      env,
      now,
      goals: true, changes: false, work: false, fleet: false,
      topics: true, goalId: G_AUTO,
    });

    const first = await runProjectionTick({ store: narrativeStore, trigger: "periodic", syncFn, env: {}, now: () => Date.now(), syncOptions: {} });
    assert.equal(first.status, "ok", JSON.stringify(first.errors));
    assert.equal(first.ok, true);
    assert.equal(first.narrativeCount, 1);
    assert.ok(first.eventCount >= 4);
    assert.equal(typeof first.startedAt, "number");
    assert.equal(typeof first.finishedAt, "number");
    assert.ok(first.finishedAt >= first.startedAt);
    assert.ok(Number.isFinite(first.lagMs) && first.lagMs >= 0);
    assert.equal(first.errorCount, 0);
    assert.equal(first.retryCount, 0);
    assert.equal(first.nextRetryAt, null);
    assert.ok(first.run && first.run.runId === first.runId, "run persisted");
    assert.equal(first.run.lagMs, first.lagMs);
    assert.equal(first.state.status, "ok");

    const narrative = await narrativeStore.getNarrative(`goal:${G_AUTO}`);
    assert.match(narrative.metadata.sourceVersion, /^\d{4}-\d{2}-\d{2}T.*#[0-9a-f]{8}$/);
    assert.match(narrative.metadata.fingerprint, /^fp:[0-9a-f]{16}$/);
    const events = await narrativeStore.listEvents(`goal:${G_AUTO}`);
    assert.ok(events.length >= 4);
    assert.ok(events.every((e) => e.meta && e.meta.sourceVersion && e.meta.fingerprint), "every event carries sourceVersion + fingerprint");
    const accepted = events.find((e) => e.kind === "local_green");
    assert.ok(accepted, "local_green event projected from goal ledger");

    const roomId = narrative.topicRoomId;
    assert.match(roomId, /^zy_/);
    assert.equal(narrative.topicSyncState, "synced");
    const msgs1 = zhiyuStore.messagesAfter(roomId, 0, { limit: 500 }).filter((m) => m.kind === "agent");
    assert.equal(msgs1.length, events.length);
    const syncedMsg = msgs1.find((m) => m.meta?.eventId?.endsWith(":declared"));
    assert.ok(syncedMsg?.meta?.sourceVersion, "topic message meta carries sourceVersion");
    assert.ok(syncedMsg?.meta?.fingerprint, "topic message meta carries fingerprint");
    assert.match(syncedMsg.content, /来源版本：/);
    assert.match(syncedMsg.content, /指纹：fp:/);

    // Second tick: no duplicate events, no duplicate topic messages; a new run row is recorded.
    const second = await runProjectionTick({ store: narrativeStore, trigger: "periodic", syncFn, env: {}, now: () => Date.now() });
    assert.equal(second.status, "ok");
    assert.equal(second.eventCount, 0);
    const events2 = await narrativeStore.listEvents(`goal:${G_AUTO}`);
    assert.equal(events2.length, events.length);
    const msgs2 = zhiyuStore.messagesAfter(roomId, 0, { limit: 500 }).filter((m) => m.kind === "agent");
    assert.equal(msgs2.length, events.length, "idempotent topic sync");

    const status = await narrativeStore.getProjectionStatus({ limit: 10 });
    assert.equal(status.state.status, "ok");
    assert.equal(status.state.lastRunId, second.runId);
    assert.equal(status.state.retryCount, 0);
    assert.equal(status.state.lastError, null);
    assert.ok(status.state.lastSuccessAt > 0);
    assert.equal(status.runs.length, 2);
    assert.equal(status.runs[0].runId, second.runId, "runs are newest-first");
    assert.equal(status.runs[0].status, "ok");

    // Changing the authority source changes sourceVersion so downstream sees a new revision.
    const versionBefore = (await narrativeStore.getNarrative(`goal:${G_AUTO}`)).metadata.sourceVersion;
    await recordGoalEvent({ store: goalStore, goalId: G_AUTO, event: { type: "ci_red", note: "CI 未通过，回到本地收敛" } });
    const third = await runProjectionTick({ store: narrativeStore, trigger: "manual", syncFn, env: {} });
    assert.equal(third.status, "ok", JSON.stringify(third.errors));
    assert.equal(third.eventCount, 1);
    const versionAfter = (await narrativeStore.getNarrative(`goal:${G_AUTO}`)).metadata.sourceVersion;
    assert.notEqual(versionAfter, versionBefore, "sourceVersion advances when the goal changes");

    // Owner decision recorded on the narrative ledger (cited by ref) becomes pack input.
    const decision = await narrativeStore.appendEvent({
      narrativeId: `goal:${G_AUTO}`,
      eventId: `goal:${G_AUTO}:decision:pg-only`,
      kind: "decision",
      title: "采用 PG-only 叙事与上下文包",
      body: "禁止 SQLite 回退，所有 harness 共享同一叙事账本",
      refs: ["adr:pg-only"],
      actor: "owner",
    });
    assert.equal(decision.inserted, true);
    await narrativeStore.markEventTopicSynced(decision.event.eventId, null, Date.now());
  } finally {
    zhiyuStore.close();
    await goalStore.close();
    await narrativeStore.close();
  }
});

test("projection failure persists lastError/retryCount/nextRetryAt, backs off, and clears on the next success", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  const goalStore = createGoalLoopStore({ url: testUrl });
  try {
    await declareGoal({ store: goalStore, contract: contract("g-recover") });
    let clock = 1_800_000_000_000;
    const okSync = ({ narrativeStore: ns, env, now }) => syncWorkNarratives({
      narrativeStore: ns, goalStore, env, now,
      goals: true, changes: false, work: false, fleet: false, topics: false, goalId: "g-recover",
    });
    const failingSync = async () => { throw new Error("connection terminated unexpectedly"); };

    const fail1 = await runProjectionTick({ store: narrativeStore, trigger: "periodic", syncFn: failingSync, env: {}, now: () => clock, retryBaseMs: 10_000, retryMaxMs: 60_000 });
    assert.equal(fail1.status, "error");
    assert.equal(fail1.ok, false);
    assert.match(fail1.lastError, /connection terminated unexpectedly/);
    assert.equal(fail1.retryCount, 1);
    assert.equal(fail1.consecutiveFailures, 1);
    assert.equal(fail1.nextRetryAt, clock + 10_000);
    let state = await narrativeStore.getProjectionState();
    assert.equal(state.status, "error");
    assert.match(state.lastError, /connection terminated unexpectedly/);
    assert.equal(state.retryCount, 1);
    assert.equal(state.nextRetryAt, clock + 10_000);

    // Backoff doubles on the next failed attempt (20s) and is capped.
    clock = fail1.nextRetryAt + 1_000;
    const fail2 = await runProjectionTick({ store: narrativeStore, trigger: "periodic", syncFn: failingSync, env: {}, now: () => clock, retryBaseMs: 10_000, retryMaxMs: 60_000 });
    assert.equal(fail2.status, "error");
    assert.equal(fail2.retryCount, 2);
    assert.equal(fail2.consecutiveFailures, 2);
    assert.equal(fail2.nextRetryAt, clock + 20_000);

    // A later successful tick clears the failure state and records lastSuccessAt.
    clock = fail2.nextRetryAt + 1_000;
    const ok = await runProjectionTick({ store: narrativeStore, trigger: "periodic", syncFn: okSync, env: {}, now: () => clock, retryBaseMs: 10_000, retryMaxMs: 60_000 });
    assert.equal(ok.status, "ok", JSON.stringify(ok.errors));
    assert.equal(ok.retryCount, 0);
    assert.equal(ok.consecutiveFailures, 0);
    assert.equal(ok.nextRetryAt, null);
    assert.equal(ok.lastError, null);
    state = await narrativeStore.getProjectionState();
    assert.equal(state.status, "ok");
    assert.equal(state.lastError, null);
    assert.equal(state.retryCount, 0);
    assert.equal(state.consecutiveFailures, 0);
    assert.equal(state.nextRetryAt, null);
    assert.equal(state.lastSuccessAt, clock);
    const status = await narrativeStore.getProjectionStatus({ limit: 5 });
    assert.equal(status.runs[0].status, "ok");
    assert.equal(status.runs.filter((r) => r.status === "error").length, 2);
    assert.ok(status.runs.some((r) => r.retryOf), "retry runs point at the previous run id");

    // Partial failure: one source errored while another still projected → status partial,
    // surviving runs are not blocked and errors are isolated per source.
    const partial = await runProjectionTick({
      store: narrativeStore,
      trigger: "periodic",
      syncFn: async () => ({
        schema: "work-narrative-sync/1",
        goals: { count: 1, results: [{ eventsAdded: 1 }], errors: [] },
        changes: { count: 0, results: [], errors: [{ error: "changes table unavailable" }] },
        work: { count: 0, results: [], errors: [] },
        fleet: { count: 0, results: [], errors: [] },
        topics: { enabled: false, linked: 0, errors: [], error: null },
        errors: [],
      }),
      env: {},
      now: () => clock,
      retryBaseMs: 10_000,
      retryMaxMs: 60_000,
    });
    assert.equal(partial.status, "partial");
    assert.equal(partial.ok, false);
    assert.equal(partial.narrativeCount, 1);
    assert.equal(partial.eventCount, 1);
    assert.ok(partial.errors.some((e) => e.source === "changes" && /changes table unavailable/.test(e.error)));
    assert.match(partial.lastError, /^changes: changes table unavailable/);
    assert.equal(partial.retryCount, 1);

    // Scheduler honors retry_wait for periodic ticks but a manual trigger forces through,
    // and a non-forced tick after nextRetryAt recovers normally.
    let tickClock = clock;
    const sched = startNarrativeProjectionSchedule({
      createStore: () => createWorkNarrativeStore({ url: testUrl }),
      syncFn: okSync,
      env: {},
      now: () => tickClock,
      intervalMs: 600_000,
      bootDelayMs: 600_000,
      retryBaseMs: 10_000,
      retryMaxMs: 60_000,
      log: () => {},
    });
    try {
      const skipped = await sched.runOnce("periodic");
      assert.equal(skipped.skipped, "retry_wait", "periodic tick during backoff window does not hammer the failing source");
      assert.ok(skipped.nextRetryAt > tickClock);
      const forced = await sched.trigger();
      assert.equal(forced.status, "ok", JSON.stringify(forced.errors));
      assert.equal(forced.retryCount, 0);
      const recovery = await sched.runOnce("periodic");
      assert.equal(recovery.status, "ok");
      assert.equal(sched.state.lastResult.status, "ok");
    } finally {
      sched.stop();
    }
  } finally {
    await goalStore.close();
    await narrativeStore.close();
  }
});

test("context pack served from real PG is deterministic, carries citations, and returns explicit NOT_FOUND", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  try {
    const narrative = await narrativeStore.getNarrative(`goal:${G_AUTO}`);
    assert.ok(narrative, "g-auto narrative exists from earlier tick");
    const a = await loadNarrativeContext({ store: narrativeStore, narrativeId: `goal:${G_AUTO}`, role: "worker", harness: "doubao-acp", tokenBudget: 2000 });
    const b = await loadNarrativeContext({ store: narrativeStore, narrativeId: `goal:${G_AUTO}`, role: "worker", harness: "doubao-acp", tokenBudget: 2000 });
    assert.equal(JSON.stringify(a.pack), JSON.stringify(b.pack), "byte-stable JSON from real PG");
    assert.equal(a.markdown, b.markdown, "byte-stable Markdown from real PG");
    assert.equal(a.pack.sourceWatermark, `seq:${narrative.lastSeq}:updatedAt:${narrative.updatedAt}`);
    assert.equal(a.pack.provenance.sourceVersion, narrative.metadata.sourceVersion);
    assert.equal(a.pack.provenance.fingerprint, narrative.metadata.fingerprint);
    assert.match(a.pack.objective, /长期协作叙事自动投影/);
    assert.ok(a.pack.nextActions.length > 0, "next actions present");
    assert.ok(a.pack.nextActions.every((x) => x.sourceRefs.length > 0));
    assert.ok(a.pack.decisions.some((d) => /PG-only/.test(d.text)), "decision from goal ledger present with citation");
    assert.ok(a.pack.evidenceEventIds.length > 0, "evidence event ids present");
    assert.equal(a.pack.budget.estimatedTokens <= a.pack.budget.tokenBudget, true);
    assert.ok(a.markdown.includes("## 目标"));
    assert.equal(renderContextPackMarkdown(a.pack), a.markdown);

    await assert.rejects(
      () => loadNarrativeContext({ store: narrativeStore, narrativeId: "goal:does-not-exist" }),
      (err) => err?.code === "WORK_NARRATIVE_NOT_FOUND",
    );
    await assert.rejects(
      () => loadNarrativeContext({ store: narrativeStore, narrativeId: "" }),
      (err) => err?.code === "WORK_NARRATIVE_INVALID",
    );
  } finally {
    await narrativeStore.close();
  }
});

function writeFakeAgent(dir, capturePath) {
  const file = path.join(dir, "fake-agent.mjs");
  const promptCapture = `${capturePath}.prompt`;
  fs.writeFileSync(file, `#!${process.execPath}
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const CAP = ${JSON.stringify(capturePath)};
const PROMPT_CAP = ${JSON.stringify(promptCapture)};
const out = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return out({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
  if (msg.method === "session/new") {
    writeFileSync(CAP, JSON.stringify(msg.params || {}));
    return out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "fake-relay-session" } });
  }
  if (msg.method === "session/prompt") {
    writeFileSync(PROMPT_CAP, JSON.stringify(msg.params || {}));
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-relay-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
    return out({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
  out({ jsonrpc: "2.0", id: msg.id, result: {} });
});
`, { mode: 0o755 });
  return file;
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "FACET_ACP_BIN", "FACET_WORK_ACP_SPEC", "FACET_MCP_OBLIGATIONS", "FACET_MEMORY_TOKEN",
    "FACET_MEMORY_MCP_URL", "FACET_LIBRARY_MCP_SCRIPT", "YONGYI_TOKEN", "YONGYI_URL",
  ]) delete env[key];
  for (const key of Object.keys(env)) if (key.startsWith("YONGYI_TOKEN_")) delete env[key];
  return { ...env, ...extra };
}

function promptText(params) {
  return (Array.isArray(params?.prompt) ? params.prompt : []).map((b) => (typeof b?.text === "string" ? b.text : "")).join("");
}

test("doubao-acp and doubao-cdp sessions get the same pack, write progress back, and reload the same goal/nextActions/decisions", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  const goalStore = createGoalLoopStore({ url: testUrl });
  try {
    const narrativeId = `goal:${G_AUTO}`;
    const before = await loadNarrativeContext({ store: narrativeStore, narrativeId, role: "worker", harness: "doubao-acp", tokenBudget: 2000 });
    const results = {};
    const recordedAccess = [];
    const contextAccessStore = {
      async record(rec) { recordedAccess.push(rec); return { recorded: true, accessId: rec.accessId, record: rec }; },
      async close() {},
    };
    for (const harness of ["doubao-acp", "doubao-cdp"]) {
      const dir = fs.mkdtempSync(path.join(TMP, `relay-${harness}-`));
      const capture = path.join(dir, "session-new.json");
      const fake = writeFakeAgent(dir, capture);
      const env = cleanEnv({ FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake], harness }) });
      const task = {
        id: `relay-${harness}`,
        card: {
          input: {
            cwd: dir,
            harness,
            prompt: `继续把 ${narrativeId} 的下一步推进并写回叙事`,
            narrativeId,
            role: "worker",
          },
          allowed_harnesses: [],
        },
      };
      const openSession = (tk) => openWorkHarnessSession(tk, { env, cwd: dir, narrativeStore, role: "worker", contextAccessStore });
      const executor = createSessionHarnessExecutor({ openSession, name: harness });
      const draft = await executor.execute(task);
      assert.equal(draft.success, true, draft.error || "executor should succeed");
      assert.equal(draft.facts.narrativeContext.narrativeId, narrativeId);
      assert.match(draft.facts.narrativeContext.contextPackVersion, /^ctxv:/);
      assert.equal(draft.evidence.narrativeContext.harness, harness);
      assert.deepEqual(draft.evidence.narrativeContext.nextActions, before.pack.nextActions.map((x) => x.text));

      const newParams = JSON.parse(fs.readFileSync(capture, "utf8"));
      assert.ok(newParams, "session/new was exchanged");
      const promptParams = JSON.parse(fs.readFileSync(`${capture}.prompt`, "utf8"));
      const sent = promptText(promptParams);
      assert.match(sent, /智能体长期协作上下文包/);
      assert.match(sent, new RegExp(narrativeId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.match(sent, /长期协作叙事自动投影/);
      assert.match(sent, /写回要求/);
      // Harnesses that ignore ACP _meta.systemPrompt receive the section through promptPrefix → turn prompt.
      assert.ok(sent.includes("长期协作叙事自动投影"), "narrative section reached the wire via promptPrefix");

      // Write progress back to the shared narrative ledger from this harness session.
      const appended = await narrativeStore.appendEvent({
        narrativeId,
        eventId: `${narrativeId}:relay:${harness}`,
        kind: "progress",
        title: `${harness} 会话推进`,
        body: "已读取上下文包并继续执行",
        actor: harness,
        refs: [narrativeId],
      });
      assert.equal(appended.inserted, true);
      await narrativeStore.markEventTopicSynced(appended.event.eventId, null, Date.now());

      const after = await loadNarrativeContext({ store: narrativeStore, narrativeId, role: "worker", harness, tokenBudget: 2000 });
      assert.equal(after.pack.objective, before.pack.objective);
      assert.deepEqual(after.pack.nextActions.map((x) => x.text), before.pack.nextActions.map((x) => x.text));
      assert.deepEqual(after.pack.decisions.map((x) => x.text), before.pack.decisions.map((x) => x.text));
      assert.deepEqual(after.pack.evidenceEventIds, before.pack.evidenceEventIds);
      results[harness] = { ref: draft.facts.narrativeContext, afterPack: after.pack };
      fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(recordedAccess.length, 2, "each harness session logs one work_session context pack access");
    assert.deepEqual(recordedAccess.map((r) => r.taskId).sort(), ["relay-doubao-acp", "relay-doubao-cdp"]);
    for (const rec of recordedAccess) {
      assert.equal(rec.source, "work_session");
      assert.equal(rec.format, "injected");
      assert.equal(rec.narrativeId, narrativeId);
      assert.equal(rec.role, "worker");
      assert.equal(rec.tenantId, "default");
      assert.ok(rec.contextPackVersion);
    }
    // Both harnesses reported the same goal / next actions / decision citations.
    assert.equal(results["doubao-acp"].afterPack.objective, results["doubao-cdp"].afterPack.objective);
    assert.deepEqual(
      results["doubao-acp"].afterPack.nextActions.map((x) => x.text),
      results["doubao-cdp"].afterPack.nextActions.map((x) => x.text),
    );
    assert.deepEqual(
      results["doubao-acp"].afterPack.decisions.map((x) => [x.text, x.sourceRefs]),
      results["doubao-cdp"].afterPack.decisions.map((x) => [x.text, x.sourceRefs]),
    );
    const events = await narrativeStore.listEvents(narrativeId);
    assert.ok(events.some((e) => e.eventId === `${narrativeId}:relay:doubao-acp` && e.actor === "doubao-acp"));
    assert.ok(events.some((e) => e.eventId === `${narrativeId}:relay:doubao-cdp` && e.actor === "doubao-cdp"));

    // Nonexistent narrative fails explicitly at session open (no fabricated empty pack).
    const dir = fs.mkdtempSync(path.join(TMP, "relay-missing-"));
    const fake = writeFakeAgent(dir, path.join(dir, "cap.json"));
    const env = cleanEnv({ FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake], harness: "doubao-acp" }) });
    await assert.rejects(
      () => openWorkHarnessSession({ id: "missing", card: { input: { cwd: dir, narrativeId: "goal:missing-xyz", role: "worker" } } }, { env, cwd: dir, narrativeStore }),
      (err) => err?.code === "NARRATIVE_NOT_FOUND",
    );
    const missing = await narrativeStore.getNarrative("goal:missing-xyz");
    assert.equal(missing, null);
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    await goalStore.close();
    await narrativeStore.close();
  }
});

test("facet narrative context/projection CLI and Work Narrative MCP expose the same deterministic pack", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const saved = {
    FACET_GOAL_DATABASE_URL: process.env.FACET_GOAL_DATABASE_URL,
    FACET_NARRATIVE_DATABASE_URL: process.env.FACET_NARRATIVE_DATABASE_URL,
    NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT,
  };
  process.env.FACET_GOAL_DATABASE_URL = testUrl;
  process.env.FACET_NARRATIVE_DATABASE_URL = testUrl;
  process.env.NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT || "work-narrative-context-test";
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  const narrativeId = `goal:${G_AUTO}`;
  try {
    const run = async (argv) => {
      const out = [];
      const err = [];
      const code = await narrativeMain(argv, { log: (l) => out.push(l), error: (l) => err.push(l) });
      return { code, lines: out, err };
    };
    const cli1 = await run(["context", "--id", narrativeId, "--role", "worker", "--harness", "doubao-acp", "--token-budget", "1800", "--profile-id", "ent-a", "--profile-version", "3", "--tenant-id", "tenant-x"]);
    assert.equal(cli1.code, 0, cli1.err.join("\n"));
    const cliObj = JSON.parse(cli1.lines[0]);
    assert.equal(cliObj.context.schema, "work-narrative-context/1");
    assert.equal(cliObj.context.narrativeId, narrativeId);
    assert.equal(cliObj.context.profile.profileId, "ent-a");
    assert.equal(cliObj.context.profile.profileVersion, "3");
    assert.equal(cliObj.context.profile.tenantId, "tenant-x");
    assert.equal(cliObj.context.budget.tokenBudget, 1800);
    assert.ok(cliObj.context.decisions.some((d) => d.text.includes("PG-only")));
    const cli2 = await run(["context", "--id", narrativeId, "--role", "worker", "--harness", "doubao-acp", "--token-budget", "1800", "--profile-id", "ent-a", "--profile-version", "3", "--tenant-id", "tenant-x"]);
    assert.equal(cli2.lines[0], cli1.lines[0], "CLI JSON is byte-stable across invocations");

    const cliMd = await run(["context", "--id", narrativeId, "--role", "worker", "--harness", "doubao-acp", "--token-budget", "1800", "--profile-id", "ent-a", "--profile-version", "3", "--tenant-id", "tenant-x", "--format", "md"]);
    assert.equal(cliMd.code, 0, cliMd.err.join("\n"));
    assert.equal(cliMd.lines[0], cliObj.markdown);
    assert.match(cliMd.lines[0], /^# 智能体上下文包：/);
    assert.match(cliMd.lines[0], /## 决策/);

    const badBudget = await run(["context", "--id", narrativeId, "--token-budget", "999999"]);
    assert.equal(badBudget.code, 2, "USAGE errors exit 2");
    assert.match(badBudget.err[0], /token-budget/);
    const missing = await run(["context", "--id", "goal:nope"]);
    assert.equal(missing.code, 1);
    assert.match(missing.err[0], /WORK_NARRATIVE_NOT_FOUND/);

    const proj = await run(["projection", "--limit", "5"]);
    assert.equal(proj.code, 0, proj.err.join("\n"));
    const projObj = JSON.parse(proj.lines[0]);
    assert.equal(projObj.ok, true);
    assert.ok(projObj.count >= 2);
    assert.equal(projObj.status.status, "ok");
    assert.ok(projObj.runs.length >= 1);
    assert.equal(typeof projObj.runs[0].startedAt, "number");
    assert.equal(typeof projObj.runs[0].finishedAt, "number");

    const toolNames = TOOLS.map((x) => x.name).sort();
    assert.deepEqual(toolNames, ["work_narrative_context", "work_narrative_list"]);

    const mcpJson = await runTool({
      name: "work_narrative_context",
      args: { narrativeId, role: "worker", harness: "doubao-acp", tokenBudget: 1800, profileId: "ent-a", profileVersion: "3", tenantId: "tenant-x" },
      storeFactory: () => narrativeStore,
    });
    assert.equal(mcpJson.isError, undefined);
    const mcpObj = JSON.parse(mcpJson.content[0].text);
    assert.equal(mcpObj.ok, true);
    assert.equal(mcpObj.schema, "work-narrative-context/1");
    assert.equal(JSON.stringify(mcpObj.context), JSON.stringify(cliObj.context), "MCP and CLI return the same pack bytes");
    assert.equal(mcpObj.markdown, cliObj.markdown);

    const mcpMd = await runTool({ name: "work_narrative_context", args: { narrativeId, format: "md", role: "worker", harness: "doubao-acp" }, storeFactory: () => narrativeStore });
    assert.equal(mcpMd.isError, undefined);
    assert.match(mcpMd.content[0].text, /^# 智能体上下文包：/);

    const mcpMissing = await runTool({ name: "work_narrative_context", args: { narrativeId: "goal:nope" }, storeFactory: () => narrativeStore });
    assert.equal(mcpMissing.isError, true);
    const missObj = JSON.parse(mcpMissing.content[0].text);
    assert.equal(missObj.ok, false);
    assert.equal(missObj.error, "WORK_NARRATIVE_NOT_FOUND");
    assert.match(missObj.message, /narrative 不存在/);

    const mcpEmpty = await runTool({ name: "work_narrative_context", args: {}, storeFactory: () => narrativeStore });
    assert.equal(mcpEmpty.isError, true);
    assert.equal(JSON.parse(mcpEmpty.content[0].text).error, "WORK_NARRATIVE_INVALID");

    const mcpList = await runTool({ name: "work_narrative_list", args: { kind: "goal", limit: 10 }, storeFactory: () => narrativeStore });
    assert.equal(mcpList.isError, undefined);
    const listObj = JSON.parse(mcpList.content[0].text);
    assert.equal(listObj.ok, true);
    assert.ok(listObj.narratives.some((n) => n.narrativeId === narrativeId));

    const mcpUnknown = await runTool({ name: "nope", args: {}, storeFactory: () => narrativeStore });
    assert.equal(mcpUnknown.isError, true);
  } finally {
    await narrativeStore.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
