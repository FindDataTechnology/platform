import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveNarrativeProjectionConfig,
  startNarrativeProjectionSchedule,
} from "../facet/narrative-projection-schedule.js";

test("narrative projection source flags default on", () => {
  const cfg = resolveNarrativeProjectionConfig({ env: {} });
  assert.equal(cfg.topicsEnabled, true);
  assert.equal(cfg.changesEnabled, true);
});

test("narrative projection source flags can switch off per deployment", () => {
  const cfg = resolveNarrativeProjectionConfig({
    env: {
      FACET_NARRATIVE_PROJECTION_TOPICS: "0",
      FACET_NARRATIVE_PROJECTION_CHANGES: " 0 ",
    },
  });
  assert.equal(cfg.topicsEnabled, false);
  assert.equal(cfg.changesEnabled, false);
});

test("schedule passes env source flags into syncWorkNarratives options", async () => {
  let seen = null;
  const schedule = startNarrativeProjectionSchedule({
    env: {
      FACET_NARRATIVE_AUTO_PROJECTION: "1",
      FACET_NARRATIVE_PROJECTION_BOOT_MS: "0",
      FACET_NARRATIVE_PROJECTION_INTERVAL_MS: "600000",
      FACET_NARRATIVE_PROJECTION_TOPICS: "0",
      FACET_NARRATIVE_PROJECTION_CHANGES: "0",
    },
    bootDelayMs: 600000,
    intervalMs: 600000,
    createStore: () => ({}),
    syncFn: async (opts) => {
      seen = opts;
      return {
        goals: { count: 0, results: [], errors: [] },
        changes: { count: 0, results: [], errors: [] },
        work: { count: 0, results: [], errors: [] },
        fleet: { count: 0, results: [], errors: [] },
        topics: { enabled: false, linked: 0, errors: [], error: null },
        errors: [],
        durationMs: 1,
      };
    },
    log: () => {},
  });
  try {
    const res = await schedule.runOnce("manual");
    assert.equal(res.status, "ok");
    assert.equal(seen.topics, false);
    assert.equal(seen.changes, false);
  } finally {
    schedule.stop();
  }
});