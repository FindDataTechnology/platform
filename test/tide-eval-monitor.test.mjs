import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { readTideEvents, resolveTideTelemetryFile, summarizeTideEvents, writeTideEvent, emitTideEvent } from "../lib/tide-telemetry.js";
import { deriveSprintEvents } from "../lib/tide-run-events.js";
import { saveSprintRecord, readSprintRecord } from "../lib/facet-sprint.js";
import { evaluateRun, buildModeScorecards, wilsonInterval } from "../lib/tide-evaluation.js";
import { buildTideHealth, runTimeline, summarizeRun } from "../lib/tide-monitoring.js";
import { buildDispatchHealth, readDispatchLedgerSnapshot } from "../lib/tide-dispatch-health.js";
import { ackAlert, clearAlertAck, loadAlertState } from "../lib/tide-alert-store.js";
import { alertFingerprint, notifyTideAlerts } from "../lib/tide-alert-notify.js";
import { configureChannelRuntime } from "../lib/notification-channels/index.js";
import { runBaselineRow, runBenchmarkBatch, loadBenchmarkRecords, selectBenchmarkRows, saveBenchmarkPlan, listBenchmarkPlans, saveBenchmarkReport, loadBenchmarkReport } from "../lib/tide-benchmark-runner.js";
import { checkWorkstreamModeDrift, migrateWorkstreamMode, resolveModeEvaluationProfile, validateModeContract } from "../lib/tide-mode-lifecycle.js";
import { recommendModesForTask } from "../lib/tide-mode-router.js";
import { benchmarkTagsOf, createBenchmarkPlan, evaluateBenchmarkReport, tagRunForBenchmark, validateBenchmarkPlan } from "../lib/tide-mode-benchmark.js";
import { normalizeTaskProfile, inferTaskProfile } from "../lib/tide-task-profile.js";
import { createWorkstream, saveWorkstream, readWorkstream } from "../lib/tide-workstreams.js";
import { listDevModes, loadDevModeSnapshot } from "../lib/development-modes.js";
import { buildTideMonitorPayload, buildRunEvalPayload, buildModeRouterPayload, buildModeScorecardsPayload, buildBenchmarkPayload, buildBenchmarkCatalogPayload } from "../facet/sprint-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRecord(id = "run-test-001", overrides = {}) {
  const now = Date.now();
  return {
    schema: "facet-sprint/1",
    sprintId: id,
    repoRoot: REPO_ROOT,
    baseSha: "base",
    createdAt: now - 60_000,
    updatedAt: now,
    status: "running",
    capacity: 18,
    mode: "fast-sprint",
    modeSnapshot: { id: "fast-sprint", version: "1.2.0", digest: "sha-demo" },
    workstreamId: "ws-test",
    packets: [
      {
        id: "pkt-001",
        title: "implement feature",
        blueprint: "demo",
        storyId: "s1",
        status: "running",
        attempts: 1,
        stageIndex: 0,
        stageResults: [],
        gateResults: [],
        gateApprovalLog: [],
        retryHistory: [],
        recoveryLog: [],
        cancelLog: [],
        changedFiles: [],
        usage: { totalTokens: 1200 },
        startedAt: now - 30_000,
      },
    ],
    integration: {},
    ciRuns: [],
    releases: [],
    ...overrides,
  };
}

function makeCompletedExample(id = "run-done-001", { mode = "fast-sprint", ci = true, landed = true, head = "abc123" } = {}) {
  const now = Date.now();
  const rec = makeRecord(id, {
    status: "integrated",
    createdAt: now - 120_000,
    updatedAt: now - 1000,
    mode,
    modeSnapshot: { id: mode, version: "1.2.0", digest: "sha-" + mode },
    packets: [
      {
        id: "pkt-001",
        title: "implement feature",
        blueprint: "demo",
        storyId: "s1",
        status: "integrated",
        attempts: 1,
        stageResults: [{ stage: "implement", status: "passed" }],
        gateResults: [{ gateId: "verify", status: "passed" }],
        gateApprovalLog: [],
        retryHistory: [],
        recoveryLog: [],
        cancelLog: [],
        changedFiles: ["a.js"],
        commitSha: "pkt-sha",
        usage: { totalTokens: 1200 },
        startedAt: now - 100_000,
        finishedAt: now - 50_000,
      },
      {
        id: "pkt-002",
        title: "no change needed",
        blueprint: "demo",
        storyId: "s2",
        status: "no_changes",
        attempts: 1,
        stageResults: [],
        gateResults: [],
        gateApprovalLog: [],
        retryHistory: [],
        recoveryLog: [],
        cancelLog: [],
        changedFiles: [],
      },
    ],
    integration: { head, ...(landed ? { landedSha: "landed-sha", landedRemote: "gitee" } : {}) },
    ciRuns: ci ? [{ id: "ci-001", provider: "github-actions", sha: head, integrationSha: head, status: "passed", finishedAt: new Date(now - 2000).toISOString() }] : [],
    releases: landed ? [{ id: "rel-001", approvedBy: "alice", approvedAt: new Date(now - 1500).toISOString(), sha: head, ciRunId: "ci-001" }] : [],
  });
  return rec;
}

test("tide telemetry writes append-only events, redacts secrets and filters", () => {
  const dir = tmpDir("tide-telemetry-");
  const file = resolveTideTelemetryFile({ env: {}, dispatchDir: dir });
  const ev1 = writeTideEvent({ type: "tide.test.one", payload: { runId: "r1", token: "secret", nested: { password: "pw", ok: true } } }, { dispatchDir: dir });
  assert.equal(ev1.file, file);
  assert.equal(ev1.event.schema, "tide-event/1");
  assert.equal(ev1.event.payload.token, undefined);
  assert.equal(ev1.event.payload.nested.password, undefined);
  assert.equal(ev1.event.payload.nested.ok, true);
  writeTideEvent({ type: "tide.test.two", payload: { runId: "r2" } }, { dispatchDir: dir });
  assert.throws(() => writeTideEvent({ type: "not-tide.event", payload: {} }, { dispatchDir: dir }), /invalid tide event type/);
  assert.equal(readTideEvents({ dispatchDir: dir }).length, 2);
  assert.equal(readTideEvents({ dispatchDir: dir, runId: "r1" }).length, 1);
  assert.equal(readTideEvents({ dispatchDir: dir, type: "tide.test.two" }).length, 1);
  assert.equal(summarizeTideEvents(readTideEvents({ dispatchDir: dir })).counts["tide.test.one"], 1);
  // Best-effort emitter must not throw when the target is unwritable.
  const bad = emitTideEvent({ type: "tide.test.bad", payload: {} }, { file: "/dev/null/nope/events.jsonl" });
  assert.equal(bad, null);
});

test("sprint record persistence projects planned/status/stage/CI/conflict/land events", () => {
  const dir = tmpDir("tide-events-sprint-");
  const sprintDir = tmpDir("tide-sprint-");
  const env = { ...process.env, TIDE_DISPATCH_DIR: dir, FACET_SPRINT_DIR: sprintDir };
  const rec = makeRecord("run-events-001");
  rec.packets[0].status = "queued";
  saveSprintRecord(rec, { env });
  let events = readTideEvents({ env });
  assert.ok(events.some((e) => e.type === "tide.run.planned"));
  assert.ok(events.some((e) => e.type === "tide.packet.planned"));

  rec.status = "running";
  rec.packets[0].status = "running";
  rec.packets[0].stageIndex = 1;
  rec.packets[0].stageResults = [{ stage: "specify", status: "passed", commitSha: "c1" }];
  saveSprintRecord(rec, { env });
  events = readTideEvents({ env });
  assert.ok(events.some((e) => e.type === "tide.packet.stage" && e.payload.stage === "specify"));
  assert.ok(events.some((e) => e.type === "tide.packet.status" && e.payload.to === "running"));

  rec.packets[0].status = "integrated";
  rec.packets[0].attempts = 2;
  rec.packets[0].retryHistory = [{ at: Date.now(), status: "failed", error: "wrong sha" }];
  rec.packets[0].gateApprovalLog = [{ gateId: "spec-review", approved: true, by: "judge:auto", at: new Date().toISOString() }];
  rec.status = "integrated";
  rec.integration = { head: "deadbeef" };
  rec.ciRuns = [{ id: "ci-001", provider: "github-actions", sha: "deadbeef", status: "passed", finishedAt: new Date().toISOString() }];
  saveSprintRecord(rec, { env });
  events = readTideEvents({ env });
  assert.ok(events.some((e) => e.type === "tide.packet.retry"));
  assert.ok(events.some((e) => e.type === "tide.packet.gate" && e.payload.gateId === "spec-review"));
  assert.ok(events.some((e) => e.type === "tide.integration.merged" && e.payload.sha === "deadbeef"));
  assert.ok(events.some((e) => e.type === "tide.ci.finished" && e.payload.status === "passed"));
  assert.ok(events.some((e) => e.type === "tide.run.finished" && e.payload.to === "integrated"));

  rec.integration.lastLandError = "CONFLICT (content): merge conflict in blueprint.yaml";
  saveSprintRecord(rec, { env });
  assert.ok(readTideEvents({ env }).some((e) => e.type === "tide.integration.conflict"));

  rec.integration.landedSha = "landed1";
  rec.releases = [{ id: "rel-001", approvedBy: "alice", approvedAt: new Date().toISOString(), sha: "deadbeef", ciRunId: "ci-001" }];
  saveSprintRecord(rec, { env });
  events = readTideEvents({ env });
  assert.ok(events.some((e) => e.type === "tide.integration.landed" && e.payload.sha === "landed1"));
  assert.ok(events.some((e) => e.type === "tide.release.approved" && e.payload.by === "alice"));

  // Saving an identical record again emits nothing new.
  const countBefore = readTideEvents({ env }).length;
  saveSprintRecord(rec, { env });
  assert.equal(readTideEvents({ env }).length, countBefore);
  assert.equal(readSprintRecord("run-events-001", { env })?.status, "integrated");

  // Pure projection is deterministic and does not require files.
  const projected = deriveSprintEvents(makeRecord("a"), rec);
  assert.ok(projected.every((e) => e.schema === "tide-event/1"));
});

test("evaluation treats integrated-without-CI, no_changes and canceled as non-success", () => {
  const noCi = makeCompletedExample("run-noci", { ci: false });
  const evalNoCi = evaluateRun(noCi);
  assert.equal(evalNoCi.metrics.verifiedSuccess, 0);
  assert.equal(evalNoCi.metrics.ciPassed, false);
  assert.equal(evalNoCi.outcomes.no_change, 1);
  assert.equal(evalNoCi.outcomes.integrated_unverified, 1);
  assert.equal(evalNoCi.metrics.artifactDenominator, 1);

  const wrongSha = makeCompletedExample("run-wrongsha", { ci: true, head: "head-x" });
  wrongSha.ciRuns[0].sha = "other";
  wrongSha.ciRuns[0].integrationSha = "other";
  assert.equal(evaluateRun(wrongSha).metrics.verifiedSuccess, 0);

  const good = makeCompletedExample("run-good");
  const evalGood = evaluateRun(good);
  assert.equal(evalGood.metrics.verifiedSuccess, 1);
  assert.equal(evalGood.metrics.landedSuccess, 1);
  assert.equal(evalGood.metrics.firstPass, 1);
  assert.equal(evalGood.metrics.verifiedSuccessRate, 0.5); // 1 strict success / 2 planned packets (no_changes is not success)
  assert.equal(evalGood.outcomes.verified_success ?? evalGood.outcomes.landed_success, 1);
  assert.ok(evalGood.metrics.verifiedSuccessInterval.low <= 0.5);
  assert.match(summarizeRun(good, evalGood), /1\/2 包严格有效完成/);
  assert.match(summarizeRun(good, evalGood), /批次 CI 已通过/);

  const notLanded = evaluateRun(makeCompletedExample("run-unlanded", { landed: false }));
  assert.equal(notLanded.metrics.verifiedSuccess, 1);
  assert.equal(notLanded.metrics.landedSuccess, 0);

  const canceled = makeCompletedExample("run-canceled");
  canceled.status = "canceled";
  canceled.packets = [{ ...canceled.packets[0], status: "canceled" }];
  const evalCanceled = evaluateRun(canceled);
  assert.equal(evalCanceled.metrics.verifiedSuccess, 0);
  assert.equal(evalCanceled.outcomes.aborted, 1);

  // Human retry + human approval count as intervention; judge/auto does not.
  const intervened = makeCompletedExample("run-human");
  intervened.packets[0].attempts = 2;
  intervened.packets[0].manualRetries = 1;
  intervened.packets[0].gateApprovalLog = [{ gateId: "spec-review", approved: true, by: "alice" }];
  const evalIntervened = evaluateRun(intervened);
  assert.equal(evalIntervened.metrics.humanInterventionCount, 2);
  assert.equal(evalIntervened.metrics.firstPass, 0);

  const wilson = wilsonInterval(8, 10);
  assert.ok(wilson.low < 0.8 && wilson.high > 0.8);
  assert.equal(wilsonInterval(0, 0).rate, null);
});

test("mode scorecards aggregate by task class with strict rates", () => {
  const records = [
    makeCompletedExample("r1", { mode: "fast-sprint" }),
    { ...makeCompletedExample("r2", { mode: "spec-driven", landed: false }), taskProfile: normalizeTaskProfile({ taskClass: "spec-contract", artifactType: "spec", specReviewNeed: 5, source: "specified" }) },
    makeCompletedExample("r3", { mode: "fast-sprint", ci: false }),
  ];
  const cards = buildModeScorecards(records);
  const fast = cards.modes.find((m) => m.mode === "fast-sprint");
  assert.equal(fast.overall.finalizedRuns, 2);
  assert.equal(fast.overall.packets, 4);
  assert.equal(fast.overall.verifiedSuccess, 1);
  assert.equal(fast.overall.verifiedSuccessRate.rate, 0.25);
  const spec = cards.modes.find((m) => m.mode === "spec-driven");
  assert.equal(spec.byTaskClass[0].taskClass, "spec-contract");
  assert.equal(spec.overall.verifiedSuccessRate.rate, 0.5);
});

test("monitoring produces active-run stalls, aggregate missing-CI/conflict/drift alerts and timelines", () => {
  const now = Date.now();
  const stale = makeRecord("run-stale", { createdAt: now - 3_600_000, updatedAt: now - 2_000_000 });
  const noCi = makeCompletedExample("run-noci2", { ci: false });
  const conflict = makeCompletedExample("run-conflict");
  conflict.status = "partially_integrated";
  conflict.integration.lastLandError = "CONFLICT in shared blueprint";
  const drift = { workstreamId: "ws-old", mode: "spec-driven", differences: ["governance"], legacyGovernance: true };
  const events = [{ eventId: "e1", at: now - 1000, type: "tide.packet.status", payload: { runId: "run-stale", packetId: "pkt-001", error: "ACP initialize failed: ACP initialized timed out after 30000ms" } }];
  const health = buildTideHealth({ records: [stale, noCi, conflict], events, modeDrifts: [drift], now, staleRunMs: 900_000 });
  assert.equal(health.status, "degraded");
  assert.ok(health.alerts.some((a) => a.code === "RUN_STALLED" && a.runId === "run-stale"));
  assert.ok(health.alerts.some((a) => a.code === "ACP_INIT_TIMEOUT"));
  const missing = health.alerts.find((a) => a.code === "INTEGRATED_WITHOUT_CI");
  assert.ok(missing);
  assert.ok(missing.runIds.includes("run-noci2"));
  const conflictAlert = health.alerts.find((a) => a.code === "INTEGRATION_CONFLICT");
  assert.ok(conflictAlert.runIds.includes("run-conflict"));
  assert.ok(health.alerts.some((a) => a.code === "MODE_SNAPSHOT_DRIFT"));
  assert.equal(health.activeRuns.length, 1);

  const timeline = runTimeline(stale, { events });
  assert.ok(timeline.some((p) => p.type === "tide.packet.status"));
  assert.ok(timeline.some((p) => p.type === "run_created"));
  assert.ok(summarizeRun(stale).includes("尚无绑定集成 SHA 的通过 CI"));
});

test("monitoring uses heartbeatAt and honors active alert acknowledgements", () => {
  const now = Date.now();
  const stale = makeRecord("run-stale-hb", { createdAt: now - 3_600_000, updatedAt: now - 2_000_000, heartbeatAt: now - 10_000 });
  const health = buildTideHealth({ records: [stale], now, staleRunMs: 900_000 });
  assert.equal(health.counts.stalledRuns, 0);
  assert.ok(!health.alerts.some((a) => a.code === "RUN_STALLED"));

  const old = makeRecord("run-stale-ack", { createdAt: now - 3_600_000, updatedAt: now - 2_000_000 });
  const ackState = { acks: { "RUN_STALLED:run-stale-ack": { alertId: "RUN_STALLED:run-stale-ack", acknowledgedAt: now - 1000, expiresAt: now + 60_000 } } };
  const acked = buildTideHealth({ records: [old], now, staleRunMs: 900_000, alertState: ackState });
  assert.equal(acked.status, "healthy");
  assert.equal(acked.counts.alerts, 0);
  assert.equal(acked.counts.acknowledgedAlerts, 1);
  assert.equal(acked.alerts.find((a) => a.code === "RUN_STALLED").acknowledged, true);
  const expired = { acks: { "RUN_STALLED:run-stale-ack": { alertId: "RUN_STALLED:run-stale-ack", acknowledgedAt: now - 1000, expiresAt: now - 1 } } };
  assert.equal(buildTideHealth({ records: [old], now, staleRunMs: 900_000, alertState: expired }).status, "degraded");
});

test("alert acknowledgements migrate from legacy JSON to shared PG and fall back to JSON without PG", () => {
  const root = tmpDir("tide-alert-store-");
  const stateFile = path.join(root, "alert-acks.json");
  fs.writeFileSync(stateFile, JSON.stringify({
    schema: "tide-alert-acks/1",
    acks: { "LOW_VERIFIED_COMPLETION:fast-sprint": { alertId: "LOW_VERIFIED_COMPLETION:fast-sprint", acknowledgedAt: 1000, expiresAt: 9999999999999, note: "legacy", by: "agent" } },
    updatedAt: 1000,
  }), "utf8");
  const rows = new Map();
  const fakeDb = {
    prepare(sql) {
      const q = String(sql).replace(/\s+/g, " ").trim();
      if (q.startsWith("CREATE TABLE")) return { run() { return { changes: 0 }; } };
      if (q.startsWith("SELECT alert_id")) return { all() { return [...rows.values()]; } };
      if (q.startsWith("DELETE FROM")) return { run() { rows.clear(); return { changes: 1 }; } };
      if (q.startsWith("INSERT INTO")) return { run(p) { rows.set(p.alert_id, { ...p }); return { changes: 1 }; } };
      throw new Error(`unexpected sql: ${q}`);
    },
    transaction(fn) { return (...args) => fn(...args); },
  };
  const env = { ...process.env, TIDE_ALERT_STATE_FILE: stateFile };
  const migrated = loadAlertState(null, { env, db: fakeDb });
  assert.equal(migrated.backend, "postgres");
  assert.equal(migrated.migratedFromFile, true);
  assert.equal(migrated.acks["LOW_VERIFIED_COMPLETION:fast-sprint"].note, "legacy");
  assert.equal(rows.size, 1);
  const ack = ackAlert("RUN_STALLED:run-x", { hours: 24, note: "pg ack", by: "tester", now: 5000, env, db: fakeDb });
  assert.equal(ack.backend, "postgres");
  assert.equal(rows.size, 2);
  const loaded = loadAlertState(null, { env, db: fakeDb });
  assert.equal(loaded.acks["RUN_STALLED:run-x"].note, "pg ack");
  const cleared = clearAlertAck("RUN_STALLED:run-x", { env, db: fakeDb });
  assert.equal(cleared.removed, true);
  assert.equal(rows.size, 1);
  const fallbackEnv = { ...process.env, TIDE_ALERT_STATE_FILE: stateFile };
  const fileOnly = loadAlertState(null, { env: fallbackEnv });
  assert.equal(fileOnly.backend, "file");
  ackAlert("RUN_STALLED:file-x", { hours: 24, note: "file ack", env: fallbackEnv });
  assert.equal(loadAlertState(null, { env: fallbackEnv }).acks["RUN_STALLED:file-x"].note, "file ack");
});



test("alert notifications reuse the notification ability (handleNotify), share dedupe ledger and retry failures", async () => {
  const rows = new Map();
  const fakeDb = {
    prepare(sql) {
      const q = String(sql).replace(/\s+/g, " ").trim();
      if (q.startsWith("CREATE TABLE")) return { run() { return { changes: 0 }; } };
      if (q.startsWith("SELECT alert_id")) return { all() { return [...rows.values()]; } };
      if (q.startsWith("DELETE FROM")) return { run() { rows.clear(); return { changes: 1 }; } };
      if (q.startsWith("INSERT INTO")) return { run(p) { rows.set(p.alert_id, { ...p }); return { changes: 1 }; } };
      throw new Error(`unexpected sql: ${q}`);
    },
    transaction(fn) { return (...args) => fn(...args); },
  };
  const alertA = { id: "LOW_VERIFIED_COMPLETION:fast-sprint", code: "LOW_VERIFIED_COMPLETION", severity: "warning", message: "rate 1/3 < 50%", status: "active" };
  const alertB = { id: "DISPATCH_TASK_STALLED:t1", code: "DISPATCH_TASK_STALLED", severity: "error", message: "no heartbeat", status: "active" };
  const acked = { ...alertB, id: "acked", acknowledged: true };
  const health = { status: "degraded", counts: { alerts: 3 }, alerts: [alertA, alertB, acked] };
  const sent = [];
  let failNext = false;
  configureChannelRuntime({
    env: () => ({ NOTIFY_WEBHOOK_URL: "https://hook.example.test/tide" }),
    fetchImpl: async (url, opts) => {
      sent.push({ url, body: JSON.parse(opts.body) });
      if (failNext) return { ok: false, status: 503 };
      return { ok: true, status: 200 };
    },
  });
  const ledgerStore = { async insert(envelope) { return { created: true, message: { id: envelope.id, occurrences: 1 } }; } };
  const notifyDeps = { ledgerStore };
  const first = await notifyTideAlerts({ health, env: process.env, db: fakeDb, notifyDeps, now: 10_000, dedupeHours: 6 });
  assert.equal(first.backend, "postgres");
  assert.equal(first.candidates, 2);
  assert.equal(first.sent, 2);
  assert.equal(first.ability.id, "notification");
  assert.equal(first.ability.presetId, "monitor-alerts");
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body.event, "custom");
  assert.equal(sent[0].body.payload.customType, "tide.monitor.alert");
  assert.equal(sent[1].body.priority, "critical");
  assert.deepEqual(first.results[0].routed.channels, ["inbox", "email", "webhook", "im", "zhiyu"]);
  assert.equal(first.results[0].ledger.ok, true);
  assert.equal(rows.size, 2);
  const second = await notifyTideAlerts({ health, env: process.env, db: fakeDb, notifyDeps, now: 20_000, dedupeHours: 6 });
  assert.equal(second.skipped, 2);
  assert.equal(second.sent, 0);
  assert.equal(sent.length, 2);
  failNext = true;
  const changed = { ...health, alerts: [{ ...alertA, message: "rate 0/5 < 50%" }, alertB] };
  const third = await notifyTideAlerts({ health: changed, env: process.env, db: fakeDb, notifyDeps, now: 30_000, dedupeHours: 6, force: true });
  assert.equal(third.failed, 2);
  failNext = false;
  const retried = await notifyTideAlerts({ health: changed, env: process.env, db: fakeDb, notifyDeps, now: 40_000, dedupeHours: 6 });
  assert.equal(retried.sent, 2);
  assert.notEqual(alertFingerprint(alertA), alertFingerprint({ ...alertA, message: "changed" }));
  const root = tmpDir("tide-alert-notify-");
  const fileEnv = { ...process.env, TIDE_ALERT_NOTIFY_DISABLE_PG: "1", TIDE_ALERT_NOTIFY_FILE: path.join(root, "notify.json") };
  const fileRun = await notifyTideAlerts({ health, env: fileEnv, db: null, notifyDeps, now: 50_000 });
  assert.equal(fileRun.backend, "file");
  assert.equal(fileRun.sent, 2);
  configureChannelRuntime({ env: () => process.env, fetchImpl: globalThis.fetch });
});
test("benchmark batch runs rows with bounded concurrency, preserves order and isolates failures", async () => {
  const plan = { arms: [{ id: "single-agent-direct", kind: "baseline" }] };
  const rows = [1, 2, 3, 4, 5].map((n) => ({ rowId: `r${n}`, taskId: "t", armId: "single-agent-direct", sample: n }));
  let active = 0;
  let maxActive = 0;
  const results = await runBenchmarkBatch({
    plan,
    rows,
    concurrency: 2,
    runRow: async ({ row }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      if (row.sample === 3) throw new Error("boom");
      return { sprintId: `run-${row.sample}`, status: "completed", baseline: { verifyPassed: true, error: null } };
    },
  });
  assert.equal(maxActive, 2);
  assert.deepEqual(results.map((r) => r.rowId), ["r1", "r2", "r3", "r4", "r5"]);
  assert.equal(results[0].runId, "run-1");
  assert.equal(results[2].status, "error");
  assert.match(results[2].error, /boom/);
  assert.equal(results[4].runId, "run-5");
  await assert.rejects(() => runBenchmarkBatch({ plan, rows: [{ rowId: "r", armId: "fast-sprint" }], concurrency: 2 }), /baseline arms/);
});

test("benchmark baseline runner executes an isolated worktree and feeds strict report", async () => {
  const repo = tmpDir("tide-bench-repo-");
  execFileSync("git", ["-C", repo, "init", "-q"]);
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "demo", type: "module", scripts: { test: "node -e \"\"" } }) + "\n");
  fs.writeFileSync(path.join(repo, "base.txt"), "base\n");
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@local", "commit", "-q", "-m", "init"]);
  const plan = createBenchmarkPlan({
    id: "baseline-demo",
    tasks: [{ id: "task-1", goal: "增加 out.txt", title: "增加输出文件", repo, verifyCommand: "npm test" }],
    arms: ["single-agent-direct", "fast-sprint"],
    requiredSamples: 1,
  });
  const row = selectBenchmarkRows(plan, { task: "task-1", arm: "single-agent-direct", sample: 1 })[0];
  const benchDir = tmpDir("tide-bench-store-");
  fs.writeFileSync(path.join(repo, "base.txt"), "dirty\n", { flag: "a" }); // must not leak into worktree
  const rec = await runBaselineRow({
    plan, row, benchDir,
    env: { ...process.env, TIDE_BENCHMARK_DIR: benchDir },
    deps: {
      runChat: async ({ worktree }) => {
        fs.writeFileSync(path.join(worktree, "out.txt"), "ok\n");
        fs.writeFileSync(path.join(worktree, ".facet-chat-session.json"), "{}\n");
        return { ok: true, exitCode: 0, result: { ok: true, text: "done", sessionId: "sess-1", usage: { totalTokens: 42 } } };
      },
      runCommand: async () => ({ ok: true, exitCode: 0, output: "tests ok" }),
    },
  });
  assert.equal(rec.status, "integrated");
  assert.equal(rec.packets[0].status, "landed");
  assert.equal(rec.baseline.verifyPassed, true);
  assert.deepEqual(rec.packets[0].changedFiles, ["out.txt"]);
  assert.equal(rec.ciRuns[0].status, "passed");
  assert.equal(rec.ciRuns[0].sha, rec.integration.head);
  assert.equal(loadBenchmarkRecords(plan.id, { dir: benchDir }).length, 1);
  const tideRec = JSON.parse(JSON.stringify(rec));
  tideRec.sprintId = "tide-real-1";
  tideRec.benchmark.arm = "fast-sprint";
  tideRec.mode = "fast-sprint";
  tideRec.modeSnapshot = { id: "fast-sprint", version: "1.2.0" };
  assert.equal(rec.packets[0].usage.totalTokens, 42);
  assert.equal(rec.usage.totalTokens, 42);
  const report = evaluateBenchmarkReport({ plan, records: [...loadBenchmarkRecords(plan.id, { dir: benchDir }), tideRec] });
  assert.equal(report.status, "complete");
  assert.equal(report.cells.length, 2);
  assert.equal(report.cells[0].finalizedSamples, 1);
  assert.equal(report.cells[0].verifiedSuccess, 1);
  assert.equal(report.comparisons[0].matchedTasks, 1);
});

test("mode lifecycle detects legacy drift, validates corrected contracts, and migrates explicitly", () => {
  const dispatchDir = tmpDir("tide-ws-lifecycle-");
  const env = { ...process.env, TIDE_DISPATCH_DIR: dispatchDir };
  const ws = createWorkstream({ id: "ws-life", mode: "spec-driven", repo: REPO_ROOT, blueprint: "demo", maxItems: 5, maxSlots: 3 }, { env, dispatchDir });
  assert.ok(ws.modeSnapshot.governance, "new workstream snapshot should carry resolved governance");
  assert.equal(ws.modeSnapshot.execution.autoLand, false);
  const contract = validateModeContract(ws.modeSnapshot, { repoRoot: REPO_ROOT, env });
  assert.equal(contract.ok, true);
  assert.equal(contract.warnings.length, 0);
  const profile = resolveModeEvaluationProfile("spec-driven", { repoRoot: REPO_ROOT, env });
  assert.equal(profile.source, "manifest");
  assert.ok(profile.taskClasses["spec-contract"] > 0.9);

  // Simulate an old pinned snapshot (legacy null governance + manifest autoLand).
  const legacy = { ...ws.modeSnapshot, governance: null, digest: "legacy-digest", execution: { ...ws.modeSnapshot.execution, autoLand: true } };
  saveWorkstream({ ...ws, modeSnapshot: legacy, modeSummary: null }, { dispatchDir });
  const drift = checkWorkstreamModeDrift(readWorkstream("ws-life", { dispatchDir }), { env, repoRoot: REPO_ROOT });
  assert.equal(drift.ok, false);
  assert.equal(drift.legacyGovernance, true);
  assert.ok(drift.differences.includes("governance"));
  assert.ok(drift.differences.includes("execution.autoLand"));
  assert.equal(drift.repairable, true);

  const dry = migrateWorkstreamMode("ws-life", { apply: false, env, dispatchDir, repoRoot: REPO_ROOT });
  assert.equal(dry.applied, false);
  assert.equal(readWorkstream("ws-life", { dispatchDir }).modeSnapshot.digest, "legacy-digest");

  const applied = migrateWorkstreamMode("ws-life", { apply: true, by: "test", env, dispatchDir, repoRoot: REPO_ROOT });
  assert.equal(applied.ok, true);
  assert.equal(applied.applied, true);
  const after = readWorkstream("ws-life", { dispatchDir });
  assert.equal(after.modeSnapshot.digest, loadDevModeSnapshot("spec-driven", { repoRoot: REPO_ROOT, env }).digest);
  assert.ok(after.modeSnapshot.governance);
  assert.equal(after.modeSnapshot.execution.autoLand, false);
  assert.equal(after.maxItems, 5, "migration must preserve workstream-level capacity");
  assert.equal(after.modeMigrationLog.length, 1);
  assert.equal(checkWorkstreamModeDrift(after, { env, repoRoot: REPO_ROOT }).ok, true);
  assert.ok(readTideEvents({ dispatchDir }).some((e) => e.type === "tide.workstream.mode_migrated"));
  assert.ok(readTideEvents({ dispatchDir }).some((e) => e.type === "tide.workstream.created"));
});

test("task profile and deterministic mode router prefer matching mode and never auto-promote", () => {
  const specProfile = normalizeTaskProfile({ artifactType: "spec", specReviewNeed: 5, acceptanceTestability: 4, source: "specified" });
  assert.equal(specProfile.taskClass, "spec-contract");
  const specRoute = recommendModesForTask({ profile: specProfile, repoRoot: REPO_ROOT, records: [], events: [] });
  assert.equal(specRoute.recommended, "spec-driven");
  assert.equal(specRoute.confidence.limited, true);
  assert.equal(specRoute.cannotAutoPromoteDefault, true);
  assert.equal(specRoute.candidates[0].mode, "spec-driven");

  const exploration = inferTaskProfile({ goal: "调研评测体系并探索方案" });
  assert.ok(["exploration", "research"].includes(exploration.taskClass));
  const exploreRoute = recommendModesForTask({ profile: exploration, repoRoot: REPO_ROOT, records: [], events: [] });
  assert.equal(exploreRoute.recommended, "discovery");

  const listed = listDevModes({ repoRoot: REPO_ROOT });
  assert.ok(listed.modes.length >= 8, "all built-in dev modes are discovered");
  assert.ok(listed.modes.every((m) => m.ok), "every discovered mode validates");
  assert.ok(listed.modes.every((m) => !m.governance?.preflight || (m.governance.preflight.requireBlueprintStory === true && m.governance.preflight.requireAcceptance === true)));
});

test("paired benchmark refuses conclusions before preregistered samples and compares task-matched arms", () => {
  const plan = createBenchmarkPlan({
    id: "bench-demo",
    tasks: [
      { id: "task-a", goal: "implement feature", profile: { taskClass: "implementation", artifactType: "code" } },
      { id: "task-b", goal: "fix bug", profile: { taskClass: "maintenance", artifactType: "code" } },
    ],
    arms: [
      { id: "single-agent-direct", kind: "baseline" },
      { id: "fast-sprint", kind: "tide", mode: "fast-sprint" },
    ],
    requiredSamples: 1,
  });
  assert.equal(plan.rows.length, 4);
  const tagged = [];
  // Baseline fails task-a/task-b with no CI / no integration; Tide succeeds both.
  for (const task of ["task-a", "task-b"]) {
    const base = makeCompletedExample(`base-${task}`, { ci: false });
    tagged.push(tagRunForBenchmark(base, { benchmarkId: "bench-demo", taskId: task, arm: "single-agent-direct" }));
    const arm = makeCompletedExample(`arm-${task}`, { ci: true });
    tagged.push(tagRunForBenchmark(arm, { benchmarkId: "bench-demo", taskId: task, arm: "fast-sprint" }));
  }
  const report = evaluateBenchmarkReport({ plan, records: tagged });
  assert.equal(report.status, "complete");
  assert.equal(report.conclusionAllowed, true);
  assert.equal(report.taggedRuns, 4);
  assert.equal(report.sampleRequirements.sufficientCells, 4);
  const compare = report.comparisons.find((c) => c.armId === "fast-sprint");
  assert.equal(compare.sufficient, true);
  assert.equal(compare.wins, 2);
  assert.equal(compare.claim, "better_on_verified_completion");

  const partial = evaluateBenchmarkReport({ plan, records: tagged.slice(0, 1) });
  assert.equal(partial.status, "insufficient_samples");
  assert.equal(partial.conclusionAllowed, false);
});

test("API builders expose monitor, run evaluation, scorecards, router and benchmark projections", () => {
  const root = tmpDir("tide-api-builder-");
  const sprintDir = path.join(root, "sprint");
  const dispatchDir = path.join(root, "dispatch");
  fs.mkdirSync(sprintDir, { recursive: true });
  fs.mkdirSync(dispatchDir, { recursive: true });
  const env = { ...process.env, FACET_SPRINT_DIR: sprintDir, TIDE_DISPATCH_DIR: dispatchDir };
  const rec = makeCompletedExample("run-api-001");
  saveSprintRecord(rec, { env });
  // A second save projects timeline/evidence events.
  rec.packets[0].gateApprovalLog = [{ gateId: "spec-review", approved: true, by: "judge:auto", at: new Date().toISOString() }];
  saveSprintRecord(rec, { env });

  const monitor = buildTideMonitorPayload({ env, repoRoot: REPO_ROOT });
  assert.equal(monitor.ok, true);
  assert.equal(monitor.schema, "tide-monitor/1");
  assert.ok(monitor.eventSummary.total >= 3);
  assert.equal(monitor.health.schema, "tide-health/1");
  assert.ok(monitor.scorecards.modes.some((m) => m.mode === "fast-sprint"));

  const run = buildRunEvalPayload({ runId: "run-api-001", env });
  assert.equal(run.ok, true);
  assert.equal(run.evaluation.metrics.verifiedSuccess, 1);
  assert.ok(run.timeline.length >= 2);
  assert.match(run.summary, /run-api-001/);

  const cards = buildModeScorecardsPayload({ env, repoRoot: REPO_ROOT });
  assert.equal(cards.ok, true);
  assert.ok(cards.profiles["fast-sprint"].taskClasses.implementation > 0.9);
  assert.equal(cards.contracts["spec-driven"].errors.length, 0);

  const routed = buildModeRouterPayload({ goal: "编写接口契约与规格评审", profile: { taskClass: "spec-contract", artifactType: "spec", specReviewNeed: 5 }, env, repoRoot: REPO_ROOT });
  assert.equal(routed.ok, true);
  assert.equal(routed.recommended, "spec-driven");

  const plan = createBenchmarkPlan({
    id: "bench-api",
    tasks: [{ id: "task-a", goal: "implement feature", profile: { taskClass: "implementation", artifactType: "code" } }],
    arms: [{ id: "single-agent-direct", kind: "baseline" }, { id: "fast-sprint", kind: "tide", mode: "fast-sprint" }],
    requiredSamples: 1,
  });
  const planFile = path.join(root, "plan.json");
  fs.writeFileSync(planFile, JSON.stringify(plan), "utf8");
  tagRunForBenchmark(rec, { benchmarkId: "bench-api", taskId: "task-a", arm: "fast-sprint" });
  saveSprintRecord(tagRunForBenchmark(rec, { benchmarkId: "bench-api", taskId: "task-a", arm: "fast-sprint" }), { env });
  const bench = buildBenchmarkPayload({ planFile, env });
  assert.equal(bench.ok, true);
  assert.equal(bench.report.taggedRuns, 1);
  assert.equal(bench.report.status, "insufficient_samples");
});

test("paired benchmark supports multi-packet runs tagged per packet and validates plans", () => {
  const plan = createBenchmarkPlan({
    id: "bench-packet-level",
    tasks: [
      { id: "task-a", goal: "change a" },
      { id: "task-b", goal: "change b" },
    ],
    arms: [
      { id: "single-agent-direct", kind: "baseline" },
      { id: "fast-sprint", kind: "tide", mode: "fast-sprint" },
    ],
    requiredSamples: 1,
  });
  const baseA = tagRunForBenchmark(makeCompletedExample("base-a", { ci: true }), { benchmarkId: plan.id, taskId: "task-a", arm: "single-agent-direct" });
  const baseB = tagRunForBenchmark(makeCompletedExample("base-b", { ci: true }), { benchmarkId: plan.id, taskId: "task-b", arm: "single-agent-direct" });
  const multi = makeCompletedExample("tide-multi", { ci: true, landed: false });
  multi.packets[0].id = "pkt-a";
  multi.packets[1].id = "pkt-b";
  multi.packets[1].status = "integrated";
  multi.packets[1].changedFiles = ["b.js"];
  const tagged = tagRunForBenchmark(multi, { benchmarkId: plan.id, taskId: "task-a", arm: "fast-sprint", sample: 1, packetId: "pkt-a" });
  const taggedBoth = tagRunForBenchmark(tagged, { benchmarkId: plan.id, taskId: "task-b", arm: "fast-sprint", sample: 1, packetId: "pkt-b" });
  assert.equal(benchmarkTagsOf(taggedBoth).length, 2);
  assert.equal(taggedBoth.benchmark.packetId, "pkt-b");
  const report = evaluateBenchmarkReport({ plan, records: [baseA, baseB, taggedBoth] });
  assert.equal(report.status, "complete");
  assert.equal(report.taggedRuns, 4);
  assert.equal(report.cells.length, 4);
  const tideCellA = report.cells.find((c) => c.taskId === "task-a" && c.armId === "fast-sprint");
  const tideCellB = report.cells.find((c) => c.taskId === "task-b" && c.armId === "fast-sprint");
  assert.equal(tideCellA.packets, 1);
  assert.equal(tideCellA.verifiedSuccess, 1);
  assert.equal(tideCellB.packets, 1);
  assert.equal(tideCellB.verifiedSuccess, 1);
  assert.equal(report.comparisons[0].matchedTasks, 2);
  assert.equal(report.ignoredTags.length, 0);
  assert.throws(() => validateBenchmarkPlan({ schema: "tide-mode-benchmark/1", id: "bad", tasks: [], arms: [], rows: [] }), /at least one task/);
  assert.throws(() => validateBenchmarkPlan({ schema: "tide-mode-benchmark/1", id: "bad", tasks: [{ id: "t" }], arms: [{ id: "a" }] }), /rows must be a non-empty array/);
});

test("dispatch health projects FACET task ledger stalls and recent errors into monitor alerts", () => {
  const now = 1_700_000_000_000;
  const health = buildDispatchHealth({
    now,
    staleMs: 30 * 60 * 1000,
    tasks: [
      { taskId: "t-active", waveId: "w1", status: "running", heartbeatAt: now - 10_000, updatedAt: now - 10_000, createdAt: now - 100_000 },
      { taskId: "t-stalled", waveId: "w1", status: "claimed", heartbeatAt: now - 3_600_000, updatedAt: now - 3_600_000, createdAt: now - 5_000_000 },
      { taskId: "t-done", waveId: "w1", status: "completed", updatedAt: now - 1000, createdAt: now - 1000 },
      { taskId: "t-queued", waveId: "w1", status: "queued", updatedAt: now - 1000, createdAt: now - 1000 },
      { taskId: "t-blocked", waveId: "w1", status: "blocked", heartbeatAt: now - 9_000_000, updatedAt: now - 9_000_000, createdAt: now - 9_000_000 },
    ],
    events: [
      { id: 1, taskId: "t-active", kind: "task.gate", detail: { verdict: "block" }, at: now - 5000 },
      { id: 2, taskId: "t-done", kind: "task.complete", detail: {}, at: now - 2000 },
    ],
  });
  assert.equal(health.available, true);
  assert.equal(health.activeTasks, 2);
  assert.equal(health.stalledTasks, 1);
  assert.equal(health.tasksCompleted24h, 1);
  assert.equal(health.taskEvents24h, 2);
  assert.equal(health.eventKindCounts["task.gate"], 1);
  assert.equal(health.recentErrors.length, 1);
  assert.equal(health.stalled[0].taskId, "t-stalled");
  const monitor = buildTideHealth({
    records: [], events: [], workstreams: [], modeDrifts: [], now, dispatch: health,
    alertState: { schema: "tide-alert-acks/1", acks: {} },
  });
  assert.ok(monitor.alerts.some((a) => a.code === "DISPATCH_TASK_STALLED"));
  assert.equal(monitor.counts.dispatchStalledTasks, 1);
  const fakeDb = {
    prepare(sql) {
      if (sql.includes("FROM task_ledger")) {
        return { all: () => [{ task_id: "t1", wave_id: "w1", repo: "/tmp/r", status: "running", attempt: 1, heartbeat_at: now - 1000, updated_at: now - 1000, created_at: now - 5000 }] };
      }
      return { all: () => [{ id: 1, task_id: "t1", attempt: 1, kind: "task.gate", detail: '{"verdict":"block"}', at: now - 2000 }] };
    },
  };
  const snap = readDispatchLedgerSnapshot({ db: fakeDb, now });
  assert.equal(snap.available, true);
  assert.equal(snap.tasks.length, 1);
  assert.equal(snap.tasks[0].taskId, "t1");
  assert.equal(snap.events[0].detail.verdict, "block");
});

test("dispatch health projects multi-node registry status and alerts on offline nodes holding work", () => {
  const now = 1_700_000_000_000;
  const health = buildDispatchHealth({
    now,
    tasks: [
      { taskId: "t-run", status: "running", leaseOwner: "win-a", heartbeatAt: now - 1000, updatedAt: now - 1000, createdAt: now - 10_000 },
      { taskId: "t-offer", status: "offered", assignTo: "win-b", updatedAt: now - 1000, createdAt: now - 10_000 },
      { taskId: "t-done", status: "completed", leaseOwner: "win-a", updatedAt: now - 1000, createdAt: now - 1000 },
    ],
    nodes: [
      { nodeId: "win-a", hostname: "a", status: "online", harness: "doubao-cdp", capabilities: ["windows"], projects: ["facet"], heartbeatAt: now - 1000, staleAfterMs: 180_000 },
      { nodeId: "win-b", hostname: "b", status: "stale", harness: "doubao-cdp", capabilities: ["windows"], projects: ["facet"], heartbeatAt: now - 400_000, staleAfterMs: 180_000 },
    ],
    nodesAvailable: true,
    events: [],
  });
  assert.equal(health.nodesAvailable, true);
  assert.equal(health.nodesTotal, 2);
  assert.equal(health.nodesOnline, 1);
  assert.equal(health.nodesOffline, 1);
  const a = health.nodes.find((n) => n.nodeId === "win-a");
  const b = health.nodes.find((n) => n.nodeId === "win-b");
  assert.equal(a.tasksTotal, 2);
  assert.equal(a.activeTasks, 1);
  assert.equal(b.assignedTasks, 1);
  assert.equal(b.activeTasks, 0);
  assert.equal(health.offlineNodesWithWork.length, 1);
  assert.equal(health.offlineNodesWithWork[0].nodeId, "win-b");
  const monitor = buildTideHealth({
    records: [], events: [], workstreams: [], modeDrifts: [], now, dispatch: health,
    alertState: { schema: "tide-alert-acks/1", acks: {} },
  });
  assert.ok(monitor.alerts.some((a) => a.code === "DISPATCH_NODE_OFFLINE"));
  assert.equal(monitor.counts.dispatchNodesOnline, 1);
  assert.equal(monitor.counts.dispatchNodesOffline, 1);
});

test("benchmark plans persist to the default store and the catalog recomputes reports with baseline records", () => {
  const root = tmpDir("tide-bench-catalog-");
  const env = { ...process.env, HOME: root, TIDE_BENCHMARK_DIR: path.join(root, "benchmarks"), FACET_SPRINT_DIR: path.join(root, "sprint"), TIDE_DISPATCH_DIR: path.join(root, "dispatch") };
  const plan = createBenchmarkPlan({
    id: "bench-catalog",
    tasks: [{ id: "task-a", goal: "implement feature", profile: { taskClass: "implementation", artifactType: "code" } }],
    arms: [{ id: "single-agent-direct", kind: "baseline" }, { id: "fast-sprint", kind: "tide", mode: "fast-sprint" }],
    requiredSamples: 1,
  });
  const planFile = saveBenchmarkPlan(plan, { env });
  assert.equal(listBenchmarkPlans({ env }).length, 1);
  assert.equal(listBenchmarkPlans({ env })[0].plan.id, "bench-catalog");
  const baseRecord = tagRunForBenchmark(makeCompletedExample("cat-base", { ci: true }), { benchmarkId: plan.id, taskId: "task-a", arm: "single-agent-direct" });
  const recordFile = path.join(root, "benchmarks", plan.id, "records", "base.json");
  fs.mkdirSync(path.dirname(recordFile), { recursive: true });
  fs.writeFileSync(recordFile, JSON.stringify(baseRecord), "utf8");
  const tideRecord = tagRunForBenchmark(makeCompletedExample("cat-tide", { ci: true }), { benchmarkId: plan.id, taskId: "task-a", arm: "fast-sprint" });
  saveSprintRecord(tideRecord, { env });
  const report = evaluateBenchmarkReport({ plan, records: [baseRecord, tideRecord] });
  const stored = saveBenchmarkReport(report, { env });
  assert.equal(loadBenchmarkReport(plan.id, { env }).planId, plan.id);
  assert.ok(fs.existsSync(stored));
  const catalog = buildBenchmarkCatalogPayload({ env });
  assert.equal(catalog.count, 1);
  const entry = catalog.entries[0];
  assert.equal(entry.id, "bench-catalog");
  assert.equal(entry.planFile, planFile);
  assert.equal(entry.status, "complete");
  assert.equal(entry.conclusionAllowed, true);
  assert.equal(entry.comparisons[0].matchedTasks, 1);
  assert.equal(entry.savedReportAt, report.generatedAt);
  const view = buildBenchmarkPayload({ env });
  assert.equal(view.plan.id, "bench-catalog");
  assert.equal(view.report.taggedRuns, 2);
});

test("built-in development modes fall back to runtime when the business repo carries no modes/", () => {
  const businessRepo = tmpDir("tide-business-repo-");
  const listed = listDevModes({ repoRoot: businessRepo, env: {} });
  assert.ok(listed.modes.some((m) => m.id === "fast-sprint" && m.ok), "fast-sprint should resolve from builtin modes");
  const snap = loadDevModeSnapshot("fast-sprint", { repoRoot: businessRepo, env: {} });
  assert.equal(snap.id, "fast-sprint");
});
