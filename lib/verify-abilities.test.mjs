import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { evaluateVerifyAbility, listVerifyAbilities, verifyAbilityById } from "./verify-abilities.js";
import { recordMetricEvidence } from "./verify-metric-evidence.js";

const NOW = Date.now() - 60_000;

test("verify abilities list is stable and carries evidence contracts", () => {
  const list = listVerifyAbilities();
  assert.deepEqual(list.map((a) => a.id), ["ci-evidence", "ui-evidence", "metric-assertion"]);
  assert.equal(verifyAbilityById("metric-assertion").acceptanceKind, "metric-assertion");
  assert.equal(verifyAbilityById("ci-evidence").gateCheckId, "verify-evidence-bundle");
  assert.equal(evaluateVerifyAbility("nope", {}).status, "unknown");
});

test("ui-evidence ability separates non-UI, missing customer view and present visual evidence", () => {
  const raw = { scenarios: [{ id: "s1", result: "pass", artifacts: [] }] };
  const na = evaluateVerifyAbility("ui-evidence", { bundle: raw, changedFiles: ["lib/x.js"] });
  assert.equal(na.ok, true);
  assert.equal(na.status, "not_applicable");

  const missing = evaluateVerifyAbility("ui-evidence", { bundle: raw, changedFiles: ["web/src/App.tsx"] });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "UI_EVIDENCE_MISSING");

  const noVisual = evaluateVerifyAbility("ui-evidence", {
    bundle: { ...raw, customerView: { visible: true, scenarioIds: ["s1"] } },
    changedFiles: ["web/src/App.tsx"],
  });
  assert.equal(noVisual.ok, false);
  assert.equal(noVisual.code, "UI_VISUAL_ARTIFACT_MISSING");
});

test("metric-assertion ability evaluates recorded metric evidence via the registry", () => {
  const ws = mkdtempSync(path.join(tmpdir(), "tide-verify-abilities-"));
  try {
    const assertion = { id: "us-alpha.A1", kind: "metric-assertion", metric: "tide.done_cards", op: "gte", threshold: 1 };
    const snapshot = {
      schema: "facet-metrics-snapshot/1", bucket: "2026-12-29", takenAt: NOW,
      collectors: [{ id: "tide", layer: "tide", status: "ok", metrics: { "tide.done_cards": { value: 4, unit: "张" } } }],
    };
    const rec = recordMetricEvidence({ workspace: ws, changeId: "ability-change", assertion, snapshot, now: NOW });
    assert.equal(rec.ok, true, rec.errors?.join("; "));
    const res = evaluateVerifyAbility("metric-assertion", { workspace: ws, changeId: "ability-change", assertion, now: NOW + 1000 });
    assert.equal(res.ability, "metric-assertion");
    assert.equal(res.ok, true, res.detail);
    assert.equal(res.status, "pass");
    assert.equal(res.proof.value, 4);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});
