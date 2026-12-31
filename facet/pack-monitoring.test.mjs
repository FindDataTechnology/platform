import test from "node:test";
import assert from "node:assert/strict";
import {
  compilePackMonitoringDeclarations,
  compareRuleValue,
  evaluatePackMonitoringRules,
} from "./pack-monitoring.js";

test("compilePackMonitoringDeclarations keeps prose honest and reports validation errors", () => {
  const rows = [
    {
      pack_id: "p-valid",
      version: 3,
      name: "Valid Pack",
      manifest: JSON.stringify({
        monitoring: {
          anomaly_criteria: ["criterion one", "criterion two"],
          escalate: { threshold: "escalate to owner", severity_default: "high" },
          notify: "proposal-channel",
        },
      }),
    },
    {
      pack_id: "p-invalid",
      version: 1,
      name: "Invalid Pack",
      manifest: {
        monitoring: {
          anomaly_criteria: [],
          escalate: { threshold: "" },
        },
      },
    },
    { pack_id: "p-none", version: 1, name: "No Monitoring", manifest: "{}" },
  ];
  const out = compilePackMonitoringDeclarations(rows);
  assert.equal(out.declarations.length, 2);
  assert.equal(out.counts.declared_packs, 2);
  assert.equal(out.counts.anomaly_criteria_total, 2);
  assert.equal(out.counts.invalid_packs, 1);
  assert.ok(out.counts.validation_errors_total >= 3);
  assert.equal(out.counts.high_severity_packs, 1);
  const valid = out.declarations.find((d) => d.pack_id === "p-valid");
  assert.equal(valid.valid, true);
  assert.equal(valid.rules.length, 2);
  assert.equal(valid.rules[0].executable, false);
  assert.equal(valid.rules[0].requires_operator_review, true);
  const invalid = out.declarations.find((d) => d.pack_id === "p-invalid");
  assert.equal(invalid.valid, false);
  assert.ok(invalid.validation_errors.some((e) => e.code === "monitoring_criteria_empty"));
  assert.ok(invalid.validation_errors.some((e) => e.code === "monitoring_notify_missing"));
});

test("compilePackMonitoringDeclarations compiles structured criteria and rules as executable", () => {
  const rows = [
    {
      pack_id: "p-rule",
      version: 2,
      name: "Rule Pack",
      manifest: JSON.stringify({
        monitoring: {
          anomaly_criteria: [
            "人工备注：错误率异常时人工复核",
            { metric: "pack.usage_error_rate", op: ">=", threshold: 0.05, severity: "high", description: "错误率达到 5%" },
          ],
          rules: [
            { id: "success-low", metric: "usage_success_rate", op: "<", threshold: 0.9 },
            { metric: "agent_tokens_per_turn_avg", op: "gte", threshold: 1000000, severity: "low" },
          ],
          escalate: { threshold: "high 级交 owner", severity_default: "normal" },
          notify: "proposal-channel",
        },
      }),
    },
  ];
  const out = compilePackMonitoringDeclarations(rows);
  assert.equal(out.counts.declared_packs, 1);
  assert.equal(out.counts.anomaly_criteria_total, 4);
  assert.equal(out.counts.executable_rules_total, 3);
  assert.equal(out.counts.prose_only_packs, 0);
  const decl = out.declarations[0];
  assert.equal(decl.valid, true);
  const prose = decl.rules[0];
  assert.equal(prose.executable, false);
  assert.equal(prose.requires_operator_review, true);
  const structured = decl.rules.filter((r) => r.executable === true);
  assert.deepEqual(structured.map((r) => [r.metric, r.op, r.threshold, r.severity]), [
    ["usage_error_rate", "gte", 0.05, "high"],
    ["usage_success_rate", "lt", 0.9, "normal"],
    ["agent_tokens_per_turn_avg", "gte", 1000000, "low"],
  ]);
  assert.equal(structured[1].id, "success-low");
  assert.equal(structured[1].requires_operator_review, false);
});

test("evaluatePackMonitoringRules: triggered/ok/unavailable with named gaps, never fake ok", () => {
  const declarations = compilePackMonitoringDeclarations([
    {
      pack_id: "p-rule",
      version: 2,
      name: "Rule Pack",
      manifest: {
        monitoring: {
          anomaly_criteria: ["manual"],
          rules: [
            { id: "err-high", metric: "usage_error_rate", op: "gte", threshold: 0.05, severity: "high" },
            { id: "err-ok", metric: "usage_error_rate", op: "gt", threshold: 0.5, severity: "low" },
            { id: "tokens-null", metric: "agent_tokens_per_turn_avg", op: "gt", threshold: 10 },
            { id: "missing-metric", metric: "does_not_exist", op: "gt", threshold: 1 },
          ],
          escalate: { threshold: "owner", severity_default: "normal" },
          notify: "proposal-channel",
        },
      },
    },
  ]);
  const metrics = [
    { id: "usage_error_rate", value: 0.07, status: "ok" },
    { id: "agent_tokens_per_turn_avg", value: null, status: "unavailable", gap_code: "no_usage_token_samples" },
  ];
  const result = evaluatePackMonitoringRules({ declarations, metrics, now: 1767000000000 });
  assert.equal(result.engine, "pack-monitoring-rule-engine/v1");
  assert.equal(result.executable, 4);
  assert.equal(result.evaluated, 2);
  assert.equal(result.triggered, 1);
  assert.equal(result.unavailable, 2);
  assert.deepEqual(result.by_severity, { low: 0, normal: 0, high: 1 });
  const byId = Object.fromEntries(result.results.map((r) => [r.rule_id, r]));
  assert.equal(byId["err-high"].status, "triggered");
  assert.equal(byId["err-high"].value, 0.07);
  assert.equal(byId["err-ok"].status, "ok");
  assert.equal(byId["tokens-null"].status, "unavailable");
  assert.equal(byId["tokens-null"].gap_code, "no_usage_token_samples");
  assert.equal(byId["missing-metric"].status, "unavailable");
  assert.equal(byId["missing-metric"].gap_code, "rule_metric_missing");
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].rule_id, "err-high");
  assert.equal(compareRuleValue(1, "eq", 1), true);
  assert.equal(compareRuleValue(1, "neq", 1), false);
  assert.equal(compareRuleValue(1, "nope", 1), null);
});
