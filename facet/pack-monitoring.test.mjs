import test from "node:test";
import assert from "node:assert/strict";
import { compilePackMonitoringDeclarations } from "./pack-monitoring.js";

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
