import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { aggregateModeStats, loadModeHistory } from "../lib/development-mode-stats.js";
import { recommendDevModes } from "../lib/development-mode-recommend.js";

function record(mode, packets, extra = {}) {
  return {
    schema: "facet-sprint/1",
    sprintId: `sprint-${mode}-${Math.random().toString(36).slice(2, 8)}`,
    mode,
    packets,
    updatedAt: 1_700_000_000_000,
    ...extra,
  };
}

test("aggregateModeStats summarizes completion, retries, duration, docs and gates per mode", () => {
  const stats = aggregateModeStats([
    record("alpha", [
      {
        status: "integrated",
        attempts: 1,
        startedAt: 1000,
        finishedAt: 5000,
        gateResults: [{ id: "acceptance", status: "passed" }],
        documentResults: [{ status: "present" }],
      },
      {
        status: "integrated",
        attempts: 2,
        startedAt: 2000,
        finishedAt: 4000,
        gateResults: [{ id: "acceptance", status: "passed" }],
        documentResults: [{ status: "present" }],
      },
      {
        status: "no_changes",
        attempts: 1,
        startedAt: 1000,
        finishedAt: 3000,
        gateResults: [],
        documentResults: [],
      },
      {
        status: "verify_failed",
        attempts: 1,
        startedAt: 1000,
        finishedAt: 2000,
        gateResults: [{ id: "acceptance", status: "failed" }, { id: "acceptance", status: "failed" }],
        documentResults: [{ status: "invalid" }],
      },
      { status: "running", attempts: 1 },
    ]),
    record("beta", [{ status: "failed" }, { status: "queued" }]),
    { malformed: true },
  ]);

  assert.equal(stats.totalSprints, 2, "malformed record is skipped");
  const alpha = stats.modes.alpha;
  assert.equal(alpha.sprints, 1);
  assert.equal(alpha.packets, 5);
  assert.equal(alpha.completed, 3);
  assert.equal(alpha.attention, 1);
  assert.equal(alpha.active, 1);
  assert.equal(alpha.finished, 4);
  assert.equal(alpha.completionRate, 0.75);
  assert.equal(alpha.attentionRate, 0.25);
  assert.equal(alpha.retryRate, 0.2);
  assert.equal(alpha.avgDurationSec, 2.3, "(4+2+2+1)s / 4 = 2.25s rounded to 2.3");
  assert.equal(alpha.documentIssues, 1);
  assert.deepEqual(alpha.gateFailures, { acceptance: 1 }, "duplicate failed gates in one packet count once");
  assert.deepEqual(alpha.topGateFailures, [{ id: "acceptance", count: 1 }]);
  assert.equal(stats.modes.beta.completionRate, 0);
  assert.equal(stats.modes.beta.retryRate, 0);
});

test("aggregateModeStats aggregates A2A delivery outcomes and failure reasons per mode", () => {
  const stats = aggregateModeStats([
    record("alpha", [
      {
        status: "integrated",
        a2aLog: [
          { event: "packet_ready", ok: true, endpoint: "http://owner", routedBy: "owner", transportAttempts: 2 },
          { event: "packet_integrated", ok: true },
          { event: "verify_failed", skipped: true, reason: "event_not_subscribed" },
        ],
      },
      {
        status: "verify_failed",
        a2aLog: [
          { event: "packet_ready", ok: false, error: "timeout" },
          { event: "packet_ready", ok: false, error: "timeout" },
          { event: "packet_ready", ok: true },
        ],
      },
    ]),
  ]);
  const a2a = stats.modes.alpha.a2a;
  assert.equal(a2a.attempts, 6);
  assert.equal(a2a.delivered, 3);
  assert.equal(a2a.failed, 2);
  assert.equal(a2a.skipped, 1);
  assert.equal(a2a.retried, 1);
  assert.equal(a2a.deliveryRate, 0.6);
  assert.equal(a2a.events.packet_ready.attempts, 4);
  assert.equal(a2a.events.packet_ready.delivered, 2);
  assert.equal(a2a.events.packet_ready.failed, 2);
  assert.equal(a2a.events.packet_ready.deliveryRate, 0.5);
  assert.equal(a2a.events.packet_integrated.deliveryRate, 1);
  assert.deepEqual(a2a.topFailures, [{ event: "packet_ready", reason: "timeout", count: 2 }]);
});

test("aggregateModeStats aggregates stage-level pass/block/fail rates, duration and gate blocking", () => {
  const hybrid = record("hybrid", [
    {
      status: "verify_failed",
      startedAt: 0,
      finishedAt: 30000,
      stageResults: [
        { stage: "discover", status: "passed", startedAt: 0, finishedAt: 10000 },
        { stage: "model", status: "blocked", startedAt: 10000, finishedAt: 15000, gateBlocking: ["model-docs", "model-docs"] },
      ],
      stageHistory: [
        {
          stageId: "discover",
          stageResults: [
            { stage: "discover", status: "failed", startedAt: 0, finishedAt: 2000 },
            { stage: "model", status: "passed", startedAt: 2000, finishedAt: 6000 },
          ],
        },
      ],
    },
    {
      status: "integrated",
      stageResults: [
        { stage: "discover", status: "passed", startedAt: 1000, finishedAt: 3000 },
        { stage: "model", status: "passed", startedAt: 3000, finishedAt: 9000 },
        { stage: "implement", status: "failed", startedAt: 9000, finishedAt: 12000, gateBlocking: ["impl-docs"] },
      ],
    },
  ], {
    modeSnapshot: {
      method: {
        stages: [
          { id: "discover", title: "探索", method: "Discovery", role: "analyst" },
          { id: "model", title: "建模", method: "DDD", role: "architect" },
          { id: "implement", title: "实现", method: "TDD", role: "engineer" },
        ],
      },
    },
  });
  const stats = aggregateModeStats([hybrid]);
  const stages = stats.modes.hybrid.stages;
  assert.equal(stages.discover.title, "探索");
  assert.equal(stages.discover.method, "Discovery");
  assert.equal(stages.discover.role, "analyst");
  assert.equal(stages.discover.attempts, 3);
  assert.equal(stages.discover.passed, 2);
  assert.equal(stages.discover.failed, 1);
  assert.equal(stages.discover.resolved, 3);
  assert.equal(stages.discover.passRate, 0.6667);
  assert.equal(stages.discover.blockRate, 0);
  assert.equal(stages.discover.failRate, 0.3333);
  assert.equal(stages.discover.avgDurationSec, 4.7);
  assert.equal(stages.discover.other, 0);

  assert.equal(stages.model.attempts, 3);
  assert.equal(stages.model.passed, 2);
  assert.equal(stages.model.blocked, 1);
  assert.equal(stages.model.passRate, 0.6667);
  assert.equal(stages.model.blockRate, 0.3333);
  assert.equal(stages.model.avgDurationSec, 5);
  assert.deepEqual(stages.model.gateBlocking, { "model-docs": 1 }, "duplicate gate ids in one attempt count once");
  assert.deepEqual(stages.model.topGateBlocking, [{ id: "model-docs", count: 1 }]);

  assert.equal(stages.implement.attempts, 1);
  assert.equal(stages.implement.failed, 1);
  assert.equal(stages.implement.passRate, 0);
  assert.equal(stages.implement.failRate, 1);
  assert.equal(stages.implement.avgDurationSec, 3);
  assert.deepEqual(stages.implement.topGateBlocking, [{ id: "impl-docs", count: 1 }]);
});

test("aggregateModeStats leaves stage stats empty for modes without stage results", () => {
  const stats = aggregateModeStats([record("bdd", [{ status: "integrated", stageResults: [{ status: "passed" }] }])]);
  assert.deepEqual(stats.modes.bdd.stages, {});
});

test("aggregateModeStats attributes legacy mode-less facet-sprint records to fast-sprint", () => {
  const legacy = {
    schema: "facet-sprint/1",
    sprintId: "sprint-legacy-1",
    packets: [{ status: "integrated" }, { status: "verify_failed" }],
    updatedAt: 1_700_000_000_000,
  };
  const stats = aggregateModeStats([legacy, record("bdd", [{ status: "queued" }])]);
  assert.equal(stats.totalSprints, 2);
  assert.equal(stats.modes.unknown, undefined);
  assert.equal(stats.modes["fast-sprint"].sprints, 1);
  assert.equal(stats.modes["fast-sprint"].packets, 2);
  assert.equal(stats.modes["fast-sprint"].completionRate, 0.5);
  assert.equal(stats.modes.bdd.sprints, 1);
});

test("loadModeHistory reads sprint directory, skips bad json, and tolerates missing dir", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-history-"));
  try {
    fs.writeFileSync(
      path.join(dir, "sprint-a.json"),
      JSON.stringify(record("bdd", [{ status: "integrated" }, { status: "failed" }])),
    );
    fs.writeFileSync(path.join(dir, "broken.json"), "{not json");
    fs.writeFileSync(path.join(dir, "other.json"), JSON.stringify({ hello: "world" }));
    const history = loadModeHistory({ dir });
    assert.equal(history.exists, true);
    assert.equal(history.totalSprints, 1);
    assert.equal(history.modes.bdd.packets, 2);
    assert.equal(history.modes.bdd.completionRate, 0.5);
    assert.equal(history.errors.length, 1);
    assert.match(history.errors[0], /broken\.json/);

    const missing = loadModeHistory({ dir: path.join(dir, "does-not-exist") });
    assert.equal(missing.exists, false);
    assert.equal(missing.totalSprints, 0);
    assert.deepEqual(missing.modes, {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("recommendDevModes surfaces history and adjusts score only with enough evidence", () => {
  const modes = [
    { id: "alpha", name: "Alpha", ok: true, method: { id: "alpha", name: "Alpha Method" } },
    { id: "beta", name: "Beta", ok: true, method: { id: "beta", name: "Beta Method" } },
  ];
  const history = {
    totalSprints: 4,
    modes: {
      alpha: {
        sprints: 2,
        packets: 10,
        completed: 9,
        attention: 1,
        active: 0,
        finished: 10,
        completionRate: 0.9,
        attentionRate: 0.1,
        retryRate: 0.1,
        avgDurationSec: 120,
        documentIssues: 0,
        topGateFailures: [{ id: "acceptance", count: 1 }],
        a2a: {
          attempts: 6,
          delivered: 3,
          failed: 2,
          skipped: 1,
          deliveryRate: 0.6,
          topFailures: [{ event: "packet_ready", reason: "timeout", count: 2 }],
        },
        stages: {
          model: { id: "model", title: "建模", method: "DDD", role: "architect", attempts: 3, passed: 2, blocked: 1, failed: 0, resolved: 3, passRate: 0.6667, blockRate: 0.3333, failRate: 0, avgDurationSec: 42.6, topGateBlocking: [{ id: "model-docs", count: 1 }] },
        },
      },
      beta: {
        sprints: 2,
        packets: 10,
        completed: 2,
        attention: 8,
        active: 0,
        finished: 10,
        completionRate: 0.2,
        attentionRate: 0.8,
        retryRate: 0.4,
        avgDurationSec: 300,
        documentIssues: 2,
        topGateFailures: [{ id: "delivery-docs", count: 6 }],
      },
    },
  };
  const picked = recommendDevModes({ goal: "alpha beta 工作", modes, history });
  assert.equal(picked.historySummary.totalSprints, 4);
  assert.equal(picked.historySummary.modeCount, 2);
  assert.equal(picked.recommended.id, "alpha");
  assert.equal(picked.recommended.keywordScore, 1);
  assert.equal(picked.recommended.historyScore, 2);
  assert.equal(picked.recommended.score, 3);
  assert.equal(picked.recommended.history.completionRate, 0.9);
  assert.equal(picked.recommended.history.stages.model.title, "建模");
  assert.equal(picked.recommended.history.stages.model.passRate, 0.6667);
  assert.deepEqual(picked.recommended.history.stages.model.topGateBlocking, [{ id: "model-docs", count: 1 }]);
  assert.match(picked.recommended.reason, /历史完成率 90%（9\/10 包）/);
  assert.match(picked.recommended.reason, /阶段证据 1 阶段，最低 建模 通过 67%（2\/3），阻断 33%，均耗 43s，高频阻断 model-docs×1/);
  assert.equal(picked.recommended.history.a2a.deliveryRate, 0.6);
  assert.match(picked.recommended.reason, /A2A 投递 3\/5（60%），失败 2，跳过 1，高频失败 packet_ready×2/);
  const beta = picked.candidates.find((c) => c.id === "beta");
  assert.equal(beta.keywordScore, 1);
  assert.equal(beta.historyScore, -1);
  assert.equal(beta.score, 0);

  const lowSample = recommendDevModes({
    goal: "alpha beta 工作",
    modes,
    history: { modes: { alpha: { sprints: 1, packets: 2, completed: 2, attention: 0, finished: 2, completionRate: 1 } } },
  });
  assert.equal(lowSample.candidates.find((c) => c.id === "alpha").historyScore, 0, "needs 3 finished packets");
});

test("recommendDevModes exposes normalized stage evidence and ignores malformed stage rows", () => {
  const modes = [{ id: "hybrid", name: "Hybrid", ok: true, method: { id: "hybrid", name: "Hybrid Method" } }];
  const picked = recommendDevModes({
    goal: "混合方法 端到端方法",
    modes,
    history: {
      totalSprints: 1,
      modes: {
        hybrid: {
          sprints: 1,
          packets: 2,
          completed: 1,
          attention: 1,
          active: 0,
          finished: 2,
          completionRate: 0.5,
          stages: {
            discover: { title: "探索", attempts: 1, passed: 1, blocked: 0, failed: 0, resolved: 1, passRate: 1, blockRate: 0, failRate: 0, avgDurationSec: 8, unknown: "drop" },
            model: { title: "建模", attempts: 2, passed: 1, blocked: 1, failed: 0, resolved: 2, passRate: 0.5, blockRate: 0.5, failRate: 0, topGateBlocking: [{ id: "model-docs", count: 2 }, { count: 1 }] },
            "": { attempts: 3, passed: 1, resolved: 1, passRate: 1 },
            broken: null,
          },
        },
      },
    },
  });
  const history = picked.recommended.history;
  assert.equal(history.stages.discover.title, "探索");
  assert.equal(history.stages.discover.avgDurationSec, 8);
  assert.equal(Object.hasOwn(history.stages.discover, "unknown"), false);
  assert.deepEqual(history.stages.model.topGateBlocking, [{ id: "model-docs", count: 2 }]);
  assert.equal(Object.hasOwn(history.stages, ""), false);
  assert.equal(Object.hasOwn(history.stages, "broken"), false);
  assert.match(picked.recommended.reason, /最低 建模 通过 50%（1\/2），阻断 50%/);
});
test("recommendDevModes supports reliability and speed strategies without changing balanced default", () => {
  const modes = [
    { id: "slow-safe", name: "Slow Safe", ok: true, method: { id: "custom", name: "Custom" } },
    { id: "fast-ok", name: "Fast OK", ok: true, method: { id: "custom", name: "Custom" } },
  ];
  const history = {
    modes: {
      "slow-safe": {
        sprints: 1,
        packets: 4,
        finished: 4,
        completed: 2,
        completionRate: 0.5,
        attentionRate: 0,
        avgDurationSec: 5000,
        a2a: { attempts: 4, delivered: 4, failed: 0, skipped: 0, deliveryRate: 1 },
      },
      "fast-ok": {
        sprints: 1,
        packets: 4,
        finished: 4,
        completed: 2,
        completionRate: 0.5,
        attentionRate: 0,
        avgDurationSec: 120,
        a2a: { attempts: 4, delivered: 0, failed: 4, skipped: 0, deliveryRate: 0 },
      },
    },
  };
  const balanced = recommendDevModes({ goal: "", modes, history });
  assert.equal(balanced.strategy, "balanced");
  assert.equal(balanced.recommended.id, "fast-ok");
  assert.equal(balanced.candidates.find((c) => c.id === "slow-safe").strategyScore, 0);

  const reliability = recommendDevModes({ goal: "", modes, history, strategy: "reliability" });
  assert.equal(reliability.strategy, "reliability");
  assert.equal(reliability.recommended.id, "slow-safe");
  assert.equal(reliability.recommended.strategyScore, 2);
  assert.match(reliability.recommended.reason, /策略 reliability 加分 \+2/);
  assert.equal(reliability.candidates.find((c) => c.id === "fast-ok").strategyScore, -2);

  const speed = recommendDevModes({ goal: "", modes, history, strategy: "speed" });
  assert.equal(speed.recommended.id, "fast-ok");
  assert.equal(speed.candidates.find((c) => c.id === "fast-ok").strategyScore, 2);
  assert.equal(speed.candidates.find((c) => c.id === "slow-safe").strategyScore, -2);
});
