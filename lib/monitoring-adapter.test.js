import test from "node:test";
import assert from "node:assert/strict";
import { createMonitoringAdapter } from "./monitoring-adapter.js";

test("monitoring adapter computes heartbeat and error-rate alerts", async () => {
  let clock = 1_000_000;
  const sent = [];
  const adapter = createMonitoringAdapter({
    now: () => clock,
    deliver: async (message, channels) => {
      sent.push({message, channels});
      return {overallSuccess: true, results: []};
    },
  });

  adapter.record({category: "agent.lifecycle", type: "started", source: {kind: "agent", id: "a1"}, payload: {}});
  clock += 305_000;
  let out = await adapter.evaluate();
  assert.equal(out.results.find((r) => r.rule === "agent_stalled")?.action, "firing");
  assert.ok(sent.some((s) => s.channels.includes("mattermost")));

  for (let i = 0; i < 10; i += 1) {
    adapter.record({category: "task.execution", type: "failed", source: {kind: "agent", id: "a1"}, payload: {}});
  }
  for (let i = 0; i < 90; i += 1) {
    adapter.record({category: "task.execution", type: "completed", source: {kind: "agent", id: "a1"}, payload: {}});
  }
  out = await adapter.evaluate();
  assert.equal(out.metrics.agentErrorRate5m, 0.1);
  assert.equal(out.metrics.taskFailureRate5m, 0.1);

  clock += 305_000;
  adapter.record({category: "agent.lifecycle", type: "started", source: {kind: "agent", id: "a1"}, payload: {}});
  out = await adapter.evaluate();
  assert.equal(out.results.find((r) => r.rule === "agent_stalled")?.action, "resolved");
});

test("monitoring adapter evaluates quota and distill backlog rules", async () => {
  const sent = [];
  const adapter = createMonitoringAdapter({deliver: async (m, c) => { sent.push({m, c}); return {overallSuccess: true}; }});
  adapter.setGauge("quotaBytes", 100);
  adapter.setGauge("usageBytes", 95);
  adapter.setGauge("pendingDistill", 1500);
  const out = await adapter.evaluate();
  assert.equal(out.results.find((r) => r.rule === "memory_quota_exceeded")?.action, "firing");
  assert.equal(out.results.find((r) => r.rule === "distillation_backlog")?.action, "firing");
  assert.equal(sent.length, 2);
});

test("a re-fired alert is suppressed inside the hour window", async () => {
  let clock = 1_000_000;
  const adapter = createMonitoringAdapter({now: () => clock, deliver: async () => ({overallSuccess: true})});
  adapter.setGauge("pendingDistill", 1500);
  assert.equal((await adapter.evaluate()).results.find((r) => r.rule === "distillation_backlog")?.action, "firing");
  adapter.setGauge("pendingDistill", 0);
  assert.equal((await adapter.evaluate()).results.find((r) => r.rule === "distillation_backlog")?.action, "resolved");
  clock += 60_000;
  adapter.setGauge("pendingDistill", 2000);
  assert.equal((await adapter.evaluate()).results.find((r) => r.rule === "distillation_backlog")?.action, "suppressed");
});
