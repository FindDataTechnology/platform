import test from "node:test";
import assert from "node:assert/strict";
import { buildPackMonitoringReport, createAgentMonitoringRuntime } from "./agent-monitoring.js";
import { compilePackMonitoringDeclarations } from "./pack-monitoring.js";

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

test("buildPackMonitoringReport executes structured rules and surfaces token/cost facts", () => {
  const declarations = compilePackMonitoringDeclarations([
    {
      pack_id: "p-rule",
      version: 2,
      name: "Rule Pack",
      manifest: {
        monitoring: {
          anomaly_criteria: ["人工备注：失败率高时人工复核"],
          rules: [
            { id: "err-high", metric: "usage_error_rate", op: "gte", threshold: 0.05, severity: "high" },
            { id: "success-low", metric: "usage_success_rate", op: "<", threshold: 0.5, severity: "normal" },
          ],
          escalate: { threshold: "owner", severity_default: "normal" },
          notify: "proposal-channel",
        },
      },
    },
  ]);
  const report = buildPackMonitoringReport(
    baseArgs({
      declarations,
      usage: {
        turns_total: 10,
        success_count: 8,
        error_count: 2,
        avg_duration_ms: 120,
        active_packs: 1,
        active_agents: 1,
        tokens_total: 1500,
        token_samples: 8,
        cost_usd_total: 0.12,
        cost_samples: 6,
      },
      subagent: { turns_total: 2, tokens_total: 300 },
    }),
  );
  const byId = Object.fromEntries(report.metrics.map((m) => [m.id, m]));
  assert.equal(byId.usage_tokens_total.value, 1500);
  assert.equal(byId.usage_tokens_total.status, "ok");
  assert.equal(byId.usage_cost_usd_total.value, 0.12);
  assert.equal(byId.usage_cost_usd_total.status, "ok");
  assert.equal(byId.subagent_tokens_total.value, 300);
  assert.equal(byId.monitoring_executable_rules_total.value, 2);
  assert.equal(byId.monitoring_rules_triggered.value, 1);
  assert.equal(report.anomaly_rules.triggered, 1);
  assert.equal(report.anomaly_rules.by_severity.high, 1);
  assert.equal(report.anomaly_rules.alerts[0].rule_id, "err-high");
  const ruleCheck = report.evaluation.checks.find((c) => c.id === "anomaly_rules");
  assert.equal(ruleCheck.status, "fail");
  assert.equal(report.evaluation.status, "fail");
  assert.equal(report.declarations.items[0].executable_rules_count, 2);
});

test("buildPackMonitoringReport with prose-only declarations marks rules blocked, not silently green", () => {
  const report = buildPackMonitoringReport(baseArgs());
  const ruleCheck = report.evaluation.checks.find((c) => c.id === "anomaly_rules");
  assert.equal(ruleCheck.status, "blocked");
  assert.match(ruleCheck.detail, /executable=0/);
  const byId = Object.fromEntries(report.metrics.map((m) => [m.id, m]));
  assert.equal(byId.monitoring_executable_rules_total.value, 0);
  assert.equal(byId.monitoring_executable_rules_total.gap_code, "no_executable_rules");
  assert.equal(byId.usage_tokens_total.value, null);
  assert.equal(byId.usage_tokens_total.gap_code, "no_usage_token_samples");
  assert.equal(byId.usage_cost_usd_total.value, null);
  assert.equal(byId.usage_cost_usd_total.gap_code, "no_usage_cost_samples");
});

test("createAgentMonitoringRuntime writes token/cost pack usage and subagent facts to PG", async () => {
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      return { rows: [], rowCount: 1 };
    },
  };
  const nowMs = 1767000000000;
  const runtime = createAgentMonitoringRuntime({ dataRoot: null, pool, env: {}, now: () => nowMs });
  const packRes = await runtime.recordPackUsage({
    ts: nowMs,
    user_email: "u@example.com",
    session_id: "s-1",
    agent_id: "doubao",
    pack_id: "pack-a",
    outcome: "done",
    duration_ms: 123,
    prompt_tokens: 100,
    completion_tokens: 50,
    cache_read_tokens: 10,
    cache_write_tokens: 5,
    model: "doubao-seed",
    cost_usd: 0.0042,
    cost_basis: "price_table",
  });
  assert.equal(packRes.ok, true);
  assert.equal(packRes.total_tokens, 165);
  assert.equal(packRes.cost_usd, 0.0042);
  const packInsert = calls.find((c) => c.sql.includes("INSERT INTO main.pack_usage_events"));
  assert.ok(packInsert);
  assert.match(packInsert.sql, /prompt_tokens, completion_tokens, total_tokens, cache_read_tokens, cache_write_tokens/);
  assert.deepEqual(packInsert.params.slice(9), [100, 50, 165, 10, 5, "doubao-seed", 0.0042, "price_table"]);
  // additive DDL ran for every token/cost column
  assert.ok(calls.some((c) => c.sql.includes("ADD COLUMN IF NOT EXISTS total_tokens BIGINT")));
  assert.ok(calls.some((c) => c.sql.includes("ADD COLUMN IF NOT EXISTS cost_basis TEXT")));

  // Missing usage stays NULL (never fake 0).
  calls.length = 0;
  const noTokens = await runtime.recordPackUsage({ session_id: "s-2", agent_id: "doubao", outcome: "done", duration_ms: 5 });
  assert.equal(noTokens.ok, true);
  assert.equal(noTokens.total_tokens, null);
  const noTokenInsert = calls.find((c) => c.sql.includes("INSERT INTO main.pack_usage_events"));
  assert.deepEqual(noTokenInsert.params.slice(9), [null, null, null, null, null, null, null, null]);

  calls.length = 0;
  const subRes = await runtime.recordSubagentUsage({
    ts: nowMs,
    parent_session_id: "s-1",
    parent_turn_id: "t-1",
    child_session_id: "child-1",
    agent_id: "agent-child",
    pack_id: "pack-a",
    outcome: "ok",
    model: "doubao-seed",
    attribution_source: "upstream",
    prompt_tokens: 20,
    completion_tokens: 30,
  });
  assert.equal(subRes.ok, true);
  assert.equal(subRes.total_tokens, 50);
  const subInsert = calls.find((c) => c.sql.includes("INSERT INTO main.subagent_usage_events"));
  assert.ok(subInsert);
  assert.deepEqual(subInsert.params, [nowMs, "s-1", "t-1", "child-1", "agent-child", "pack-a", "ok", "doubao-seed", "upstream", 20, 30, 50]);
  const badSub = await runtime.recordSubagentUsage({ prompt_tokens: 1 });
  assert.equal(badSub.ok, false);
  assert.match(badSub.error, /child_session_id/);
});
