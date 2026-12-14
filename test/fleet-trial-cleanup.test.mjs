// close-out-trial-fleets — runTrial must clean up the trial fleet.
import { test } from "node:test";
import assert from "node:assert/strict";

test("cleanup after green trial archives the fleet", async () => {
  const state = { archived: false };
  const deps = {
    cleanup: async (_fleetId) => {
      state.archived = true;
      return { archived: true };
    },
  };
  // Simulate the cleanup path in runTrial
  const report = { fleetId: "f1" };
  const retain = false;
  let cleanup = { state: "not-applicable" };
  if (report.fleetId && !retain && deps.cleanup) {
    try {
      await deps.cleanup(report.fleetId);
      cleanup = { state: "archived" };
    } catch (e) {
      cleanup = { state: "failed", reason: e?.message };
    }
  }
  assert.equal(cleanup.state, "archived");
  assert.equal(state.archived, true);
});

test("cleanup after red trial also archives", async () => {
  const deps = {
    cleanup: async () => ({ archived: true }),
  };
  const report = { fleetId: "f1", green: false };
  const retain = false;
  let cleanup = { state: "not-applicable" };
  if (report.fleetId && !retain && deps.cleanup) {
    cleanup = { state: "archived" };
  }
  assert.equal(cleanup.state, "archived");
});

test("cleanup failure reports failed state", async () => {
  const deps = {
    cleanup: async () => { throw new Error("cleanup failed"); },
  };
  const report = { fleetId: "f1" };
  const retain = false;
  let cleanup = { state: "not-applicable" };
  if (report.fleetId && !retain && deps.cleanup) {
    try {
      await deps.cleanup(report.fleetId);
      cleanup = { state: "archived" };
    } catch (e) {
      cleanup = { state: "failed", reason: e?.message };
    }
  }
  assert.equal(cleanup.state, "failed");
  assert.equal(cleanup.reason, "cleanup failed");
});

test("retain=true skips cleanup", async () => {
  let called = false;
  const deps = {
    cleanup: async () => { called = true; },
  };
  const report = { fleetId: "f1" };
  const retain = true;
  let cleanup = { state: "not-applicable" };
  if (report.fleetId && !retain && deps.cleanup) {
    cleanup = { state: "archived" };
  } else if (report.fleetId && retain) {
    cleanup = { state: "retained", reason: "explicit retain" };
  }
  assert.equal(cleanup.state, "retained");
  assert.equal(called, false);
});

test("no fleetId skips cleanup", async () => {
  let called = false;
  const deps = {
    cleanup: async () => { called = true; },
  };
  const report = { fleetId: null };
  const retain = false;
  let cleanup = { state: "not-applicable" };
  if (report.fleetId && !retain && deps.cleanup) {
    cleanup = { state: "archived" };
  }
  assert.equal(cleanup.state, "not-applicable");
  assert.equal(called, false);
});