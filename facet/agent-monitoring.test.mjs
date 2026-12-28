import test from "node:test";
import assert from "node:assert/strict";
import { buildPackMonitoringReport } from "./agent-monitoring.js";

const now = 1767000000000;

function baseArgs(overrides = {}) {
  return {
    declarations: {
      compiler: "pack-monitoring-declaration/v1",
      counts: {
        declared_packs: 2,
        anomaly_criteria_total: 5,
        invalid_packs: 0,
        validation_errors_total: 0,
        high_severity_packs: 1,
      },
      declarations: [],
    },
    agent: {
      snapshot: {
        agentHeartbeatSeconds: 10,
        agentTurnDurationP50: 120,
        agentTokensPerTurnAvg: 50,
        agentErrorRate5m: 0,
        agentMemoryWriteRate: 0,
        agentMemoryReadRate: 0,
        agentHandoffLatencyP95: 0,
        taskQueueDepth: 0,
        taskCompletionRate5m: 1,
        taskFailureRate5m: 0,
        memoryUsageRatio: 0,
        pendingDistillCount: 0,
      },
      events_24h: 3,
      alerts_24h: 0,
      samples: { lifecycle: 1, duration: 1, tokens: 0, handoff: 0 },
      gauges: { usageBytes: false, quotaBytes: false, pendingDistill: false },
      memory_ratio_available: false,
      health: { healthy: true, trackedAgents: 1, firing: [] },
    },
    usage: {
      turns_total: 2,
      success_count: 2,
      error_count: 0,
      avg_duration_ms: 80,
      active_packs: 1,
      active_agents: 1,
    },
    subagent: { turns_total: 0, tokens_total: null },
    costs: { row_count: 0, usd_total: null },
    billing: { users: 1, balance_usd_total: 39.08 },
    now,
    ...overrides,
  };
}

test("buildPackMonitoringReport keeps real values and makes missing data unavailable", () => {
  const report = buildPackMonitoringReport(baseArgs());
  assert.equal(report.schema, "solution-ops/v1");
  assert.equal(report.domain, "pack-monitoring");
  const byId = Object.fromEntries(report.metrics.map((m) => [m.id, m]));
  assert.equal(byId.monitoring_declared_packs.value, 2);
  assert.equal(byId.usage_success_rate.value, 1);
  assert.equal(byId.usage_error_rate.value, 0);
  assert.equal(byId.agent_heartbeat_seconds.value, 10);
  assert.equal(byId.agent_tokens_per_turn_avg.value, null);
  assert.equal(byId.agent_tokens_per_turn_avg.status, "no_denominator");
  assert.equal(byId.agent_memory_usage_ratio.value, null);
  assert.equal(byId.agent_memory_usage_ratio.gap_code, "memory_gauge_not_reported");
  assert.equal(byId.task_cost_usd_total.value, null);
  assert.equal(byId.task_cost_usd_total.gap_code, "no_task_cost_rows");
  assert.equal(byId.billing_balance_usd_total.value, 39.08);
  assert.equal(report.evaluation.status, "warn");
  assert.equal(report.monitoring.status, "pass");
});

test("buildPackMonitoringReport has no events => rates no_denominator, agent metrics unavailable", () => {
  const report = buildPackMonitoringReport(
    baseArgs({
      agent: {
        snapshot: {},
        events_24h: 0,
        alerts_24h: 0,
        samples: { lifecycle: 0, duration: 0, tokens: 0, handoff: 0 },
        gauges: {},
        memory_ratio_available: false,
        health: { healthy: true, trackedAgents: 0, firing: [] },
      },
      usage: {
        turns_total: 0,
        success_count: 0,
        error_count: 0,
        avg_duration_ms: null,
        active_packs: 0,
        active_agents: 0,
      },
      billing: { users: 0, balance_usd_total: null },
    }),
  );
  const byId = Object.fromEntries(report.metrics.map((m) => [m.id, m]));
  assert.equal(byId.usage_turns_total.value, 0);
  assert.equal(byId.usage_success_rate.value, null);
  assert.equal(byId.usage_success_rate.status, "no_denominator");
  assert.equal(byId.agent_heartbeat_seconds.value, null);
  assert.equal(byId.agent_error_rate_5m.value, null);
  assert.equal(byId.agent_error_rate_5m.gap_code, "no_agent_events");
  assert.equal(byId.billing_snapshot_users.value, 0);
  assert.equal(report.evaluation.status, "warn");
});
