// separate-and-search-tasks-by-source 1.1/5.3 — classifyJob pure-function unit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyJob } from "../web/src/lib/tasks-classify.ts";

test("fleet cadence is detected from sourceTag or origin.fleet", () => {
  assert.equal(classifyJob({ sourceTag: { fleetId: "f1", memberId: "m1" } }), "fleet");
  // Legacy era jobs carry origin.fleet.* with sourceTag:null (cron-runner fleetTagOf).
  assert.equal(classifyJob({ origin: { fleet: { fleetId: "f1", memberId: "m1" } } }), "fleet");
  assert.equal(
    classifyJob({ sourceTag: null, origin: { fleet: { fleetId: "f1" } } }),
    "fleet",
  );
});

test("title dot only counts as fleet when it prefixes a real fleet name", () => {
  const fleets = ["投研晨会集群", "识律"];
  assert.equal(classifyJob({ sessionTitle: "投研晨会集群 · 宏观研究员" }, fleets), "fleet");
  assert.equal(classifyJob({ sessionTitle: "识律 · 合同审查套件" }, fleets), "fleet");
  // A user's own automation whose title merely contains a middle dot stays mine.
  assert.equal(classifyJob({ sessionTitle: "识律 · 合同审查套件" }, ["投研晨会集群"]), "mine");
  assert.equal(classifyJob({ sessionTitle: "周报 · 季度复盘" }), "mine");
});

test("plain user automations and manually-created cluster tasks stay mine", () => {
  assert.equal(classifyJob({}), "mine");
  assert.equal(classifyJob({ sessionTitle: "每周周报" }), "mine");
  assert.equal(classifyJob({ sourceTag: null, clusterId: "c1", clusterName: "人工集群" }), "mine");
  // A sourceTag without a fleetId is not a fleet cadence.
  assert.equal(classifyJob({ sourceTag: { memberId: "m1" } }), "mine");
});
