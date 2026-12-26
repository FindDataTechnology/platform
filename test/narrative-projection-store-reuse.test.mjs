import test from "node:test";
import assert from "node:assert/strict";
import { startNarrativeProjectionSchedule } from "../facet/narrative-projection-schedule.js";

function okSync() {
  return {
    goals: { count: 0, results: [], errors: [] },
    changes: { count: 0, results: [], errors: [] },
    work: { count: 0, results: [], errors: [] },
    fleet: { count: 0, results: [], errors: [] },
    topics: { enabled: false, linked: 0, errors: [], error: null },
    errors: [],
    durationMs: 1,
  };
}

function makeStore({ failStart = false } = {}) {
  const store = {
    closed: 0,
    async getProjectionState() { return { retryCount: 0, consecutiveFailures: 0 }; },
    async recordProjectionRunStart() { if (failStart) throw new Error("Connection terminated due to connection timeout"); },
    async finishProjectionRun() {},
    async close() { store.closed += 1; },
  };
  return store;
}

test("narrative projection schedule reuses one store across ticks and closes it on stop", async () => {
  let created = 0;
  const stores = [];
  const schedule = startNarrativeProjectionSchedule({
    env: { FACET_NARRATIVE_AUTO_PROJECTION: "1" },
    bootDelayMs: 600000,
    intervalMs: 600000,
    createStore: () => {
      created += 1;
      const store = makeStore();
      stores.push(store);
      return store;
    },
    syncFn: async () => okSync(),
    log: () => {},
  });
  try {
    assert.equal((await schedule.runOnce("manual")).status, "ok");
    assert.equal((await schedule.runOnce("manual")).status, "ok");
    assert.equal(created, 1);
    assert.equal(stores[0].closed, 0);
  } finally {
    schedule.stop();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(stores[0].closed, 1);
});

test("narrative projection schedule drops a failed store and reconnects next tick", async () => {
  let created = 0;
  const stores = [];
  const schedule = startNarrativeProjectionSchedule({
    env: { FACET_NARRATIVE_AUTO_PROJECTION: "1" },
    bootDelayMs: 600000,
    intervalMs: 600000,
    createStore: () => {
      created += 1;
      const store = makeStore({ failStart: created === 1 });
      stores.push(store);
      return store;
    },
    syncFn: async () => okSync(),
    log: () => {},
  });
  try {
    const first = await schedule.runOnce("manual");
    assert.equal(first.status, "error");
    assert.equal(stores[0].closed, 1);
    const second = await schedule.runOnce("manual");
    assert.equal(second.status, "ok");
    assert.equal(created, 2);
  } finally {
    schedule.stop();
  }
});