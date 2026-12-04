// separate-and-search-tasks-by-source 1.1/5.3 — classifyJob pure-function unit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyJob } from "../web/src/lib/tasks-classify.ts";

test("fleet rhythm is detected from sourceTag / cluster / title shape", () => {
  assert.equal(classifyJob({ sourceTag: { fleetId: "f1", memberId: "m1" } }), "fleet");
  assert.equal(classifyJob({ clusterId: "c1" }), "fleet");
  assert.equal(classifyJob({ clusterName: "投研晨会集群" }), "fleet");
  assert.equal(classifyJob({ sessionTitle: "投研晨会集群 · 宏观研究员" }), "fleet");
});

test("plain user automations stay mine", () => {
  assert.equal(classifyJob({}), "mine");
  assert.equal(classifyJob({ sessionTitle: "每周周报" }), "mine");
  assert.equal(classifyJob({ sourceTag: null, clusterId: null, clusterName: null }), "mine");
  // A sourceTag without a fleetId is not a fleet cadence.
  assert.equal(classifyJob({ sourceTag: { memberId: "m1" } }), "mine");
});
