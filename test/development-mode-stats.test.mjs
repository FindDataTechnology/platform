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
  assert.match(picked.recommended.reason, /历史完成率 90%（9\/10 包）/);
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