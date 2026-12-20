// Tests for the derived deeds projection (change: surface-abilities-and-deeds).
// Run: node --test lib/pack-deeds.test.js
//
// The module is pure over injected readings, so these pin its contract without
// a live registry, fleet or usage table. The negative cases matter most: a
// missing reading must produce NO deed (honest empty), never a fabricated one.

import test from "node:test";
import assert from "node:assert/strict";
import { deriveDeeds, hasDeeds, DEED_LEVEL, DEED_MODE } from "./pack-deeds.js";

test("template: adoption becomes a usage-level deed, no runtime deeds", () => {
  const r = deriveDeeds({
    mode: DEED_MODE.template,
    adoption: { deployments: 3, subscribers: 7, lastAt: 100 },
    // runtime readings handed in by mistake must NOT leak into template mode
    usage: { turns: 99, lastUsedAt: 200 },
    fleetReports: [{ slotValues: { a: 1 }, at: 300 }],
  });
  assert.equal(r.mode, DEED_MODE.template);
  assert.equal(r.instanceId, null);
  assert.equal(r.deeds.length, 1);
  assert.equal(r.deeds[0].kind, "adoption");
  assert.equal(r.deeds[0].level, DEED_LEVEL.usage);
  assert.equal(r.deeds[0].deployments, 3);
  assert.equal(r.deeds[0].subscribers, 7);
});

test("template: no adoption and no verification → empty", () => {
  const r = deriveDeeds({ mode: DEED_MODE.template, adoption: { deployments: 0, subscribers: 0 } });
  assert.deepEqual(r.deeds, []);
  assert.equal(hasDeeds(r), false);
});

test("instance: verification, report and usage are all surfaced and ordered", () => {
  const r = deriveDeeds({
    mode: DEED_MODE.instance,
    instanceId: "fleet-9",
    benchRuns: [{ passed: true, total: 12, at: 50, source: "run-card" }],
    fleetReports: [{ slotValues: { sales_week: "$309" }, blockers: [], at: 80, postId: "post-a", postTitle: "运营岗" }],
    usage: { turns: 41, activeUsers: 5, lastUsedAt: 90, windowDays: 7 },
    adoption: { deployments: 1, subscribers: 1 }, // ignored in instance mode
  });
  assert.equal(r.mode, DEED_MODE.instance);
  assert.equal(r.instanceId, "fleet-9");
  assert.deepEqual(r.deeds.map((d) => d.kind), ["verification", "report", "usage"]);
  assert.equal(r.deeds[1].postId, "post-a");
  assert.equal(r.deeds[1].postTitle, "运营岗");
  assert.equal(r.deeds[2].turns, 41);
});

test("instance: unknown verification run is omitted, never counted as pass", () => {
  const r = deriveDeeds({
    mode: DEED_MODE.instance,
    instanceId: "fleet-1",
    benchRuns: [{ total: 12, at: 1 }, { passed: null }, { passed: false, at: 2 }],
  });
  assert.equal(r.deeds.length, 1);
  assert.equal(r.deeds[0].status, "failed");
});

test("instance: a report with neither slot values nor blockers is not a deed", () => {
  const r = deriveDeeds({
    mode: DEED_MODE.instance,
    instanceId: "fleet-1",
    fleetReports: [{ at: 1 }, { slotValues: {}, blockers: [] }],
  });
  assert.deepEqual(r.deeds, []);
});

test("instance: zero-turn usage does not produce a usage deed", () => {
  const r = deriveDeeds({
    mode: DEED_MODE.instance,
    instanceId: "fleet-1",
    usage: { turns: 0, lastUsedAt: 9 },
  });
  assert.deepEqual(r.deeds, []);
});

test("independent degradation: a missing source never blocks the others", () => {
  const r = deriveDeeds({
    mode: DEED_MODE.instance,
    instanceId: "fleet-1",
    usage: { turns: 3, lastUsedAt: 7 },
    // no benchRuns, no fleetReports
  });
  assert.deepEqual(r.deeds.map((d) => d.kind), ["usage"]);
});

test("instance without instanceId loses instance identity, drops runtime deeds? (kept, but unattributed)", () => {
  const r = deriveDeeds({ mode: DEED_MODE.instance, usage: { turns: 2, lastUsedAt: 1 } });
  assert.equal(r.instanceId, null);
  // The deed is still real usage; it is not invented. Identity absence is a
  // caller bug, surfaced as no instanceId rather than dropped readings.
  assert.equal(r.deeds.length, 1);
});
