// biome-ignore-all lint/suspicious/noThenProperty: blueprint acceptance fixtures use given/when/then
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { normalizeCardAcceptance } from "../packages/facet-acceptance/src/acceptance.js";
import { readAcceptanceDecl } from "./story-evidence-decl.js";
import { evidenceFromGate, storyVerdict } from "./story-verdict.js";
import { recordMetricEvidence } from "./verify-metric-evidence.js";
import { buildAcceptanceProbe } from "../server/tide-acceptance-probe.js";
import { fromRunCard, toRunCard } from "../server/run-card-bridge.js";
import { normalizeTaskPlan, validateTaskPlan } from "../server/tide-task-plan.js";

const NOW = Date.now() - 60_000;

function snapshot(value) {
  return {
    schema: "facet-metrics-snapshot/1",
    bucket: "2026-12-29",
    takenAt: NOW,
    collectors: [{ id: "tide", layer: "tide", status: "ok", metrics: { "tide.done_cards": { value, unit: "张", direction: "up" } } }],
  };
}

test("normalizeCardAcceptance and run-card round-trip preserve metric-assertion fields", () => {
  const normalized = normalizeCardAcceptance([{
    id: "us-alpha.A1",
    kind: "metric-assertion",
    metric: "tide.done_cards",
    op: ">=",
    threshold: 1,
    maxAgeSec: 3600,
    evidence: "openspec/changes/c/notes/verify-evidence/metrics/tide.done_cards.json",
  }]);
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.assertions[0].kind, "metric-assertion");
  assert.equal(normalized.assertions[0].op, "gte");
  assert.equal(normalized.assertions[0].threshold, 1);
  assert.equal(normalized.assertions[0].maxAgeSec, 3600);
  assert.match(normalized.assertions[0].evidence, /tide\.done_cards\.json$/);

  const bad = normalizeCardAcceptance([{ id: "us-alpha.A1", kind: "metric-assertion", metric: "m", op: "bogus", threshold: "x" }]);
  assert.ok(bad.errors.some((e) => /metric-assertion/.test(e.error)));

  const acceptance = [{ id: "us-alpha.A1", kind: "metric-assertion", metric: "tide.done_cards", op: "gte", threshold: 1, maxAgeSec: 3600 }];
  const card = toRunCard({ id: "task-1", prompt: "do it", acceptance }, { deadlineSeconds: 60, acceptance });
  const back = fromRunCard(card);
  assert.equal(back.acceptance[0].metric, "tide.done_cards");
  assert.equal(back.acceptance[0].op, "gte");
  assert.equal(back.acceptance[0].threshold, 1);
  assert.equal(back.acceptance[0].maxAgeSec, 3600);
});

test("readAcceptanceDecl keeps metric-assertion payload and probe resolves recorded evidence", async () => {
  const ws = mkdtempSync(path.join(tmpdir(), "tide-metric-acceptance-"));
  try {
    const changeDir = path.join(ws, "openspec", "changes", "change-mt");
    mkdirSync(changeDir, { recursive: true });
    writeFileSync(path.join(changeDir, "acceptance.yaml"), [
      "scenarios:",
      "  - story: us-alpha",
      "    scenario: A1",
      "    kind: metric-assertion",
      "    metric: tide.done_cards",
      "    op: \">=\"",
      "    threshold: 1",
      "    maxAgeSec: 3600",
      "",
    ].join("\n"));
    const decl = readAcceptanceDecl(changeDir);
    assert.equal(decl.ok, true, JSON.stringify(decl.errors));
    assert.equal(decl.scenarios[0].id, "us-alpha.A1");
    assert.equal(decl.scenarios[0].metric, "tide.done_cards");
    assert.equal(decl.scenarios[0].op, ">=");
    assert.equal(decl.scenarios[0].threshold, 1);
    assert.equal(decl.scenarios[0].maxAgeSec, 3600);

    const rec = recordMetricEvidence({
      workspace: ws,
      changeId: "change-mt",
      assertion: { id: "us-alpha.A1", kind: "metric-assertion", metric: "tide.done_cards", op: "gte", threshold: 1 },
      snapshot: snapshot(9),
      now: NOW,
    });
    assert.equal(rec.ok, true, rec.errors?.join("; "));

    const task = { id: "task-mt", changeId: "change-mt", acceptance: [] };
    const probe = buildAcceptanceProbe(task, { workspace: ws, exitCode: 0 }, { treeDeclOf: () => decl.scenarios });
    const items = await probe();
    assert.equal(items.length, 1);
    assert.equal(items[0].id, "us-alpha.A1");
    assert.equal(items[0].status, "pass", JSON.stringify(items[0]));
    assert.equal(items[0].evidence.metric, "tide.done_cards");
    assert.equal(items[0].evidence.value, 9);
    assert.equal(items[0].evidence.path, rec.evidenceRel);

    const gate = { verdict: "pass", settledAt: NOW, checks: [{ id: "acceptance", status: "pass", evidence: { items } }] };
    const evidence = evidenceFromGate("change-mt", gate);
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].storyId, "us-alpha");
    assert.equal(evidence[0].scenarioId, "A1");
    assert.equal(evidence[0].at, new Date(NOW).toISOString());

    const story = {
      id: "us-alpha",
      status: "ready",
      links: { changes: ["change-mt"] },
      acceptance: [{ id: "A1", given: "g", when: "w", then: "t" }],
    };
    const verdict = storyVerdict(story, {
      changes: [{ changeId: "change-mt", gate, reviewVerdict: "pass" }],
      evidence,
      criteriaUpdatedAt: "2026-12-01",
    });
    assert.equal(verdict.verdict, "verified", JSON.stringify(verdict.reasons));
  } finally { rmSync(ws, { recursive: true, force: true }); }
});

test("probe reports missing metric evidence as unknown and failing evidence as fail", async () => {
  const ws = mkdtempSync(path.join(tmpdir(), "tide-metric-acceptance-fail-"));
  try {
    const assertion = { id: "us-alpha.A1", kind: "metric-assertion", metric: "tide.done_cards", op: "gte", threshold: 12 };
    const task = { id: "task-mf", changeId: "change-mf", acceptance: [assertion] };
    const missing = await buildAcceptanceProbe(task, { workspace: ws, exitCode: 0 })();
    assert.equal(missing[0].status, "unknown");
    assert.match(missing[0].evidence.detail, /metric evidence missing/);

    const rec = recordMetricEvidence({ workspace: ws, changeId: "change-mf", assertion, snapshot: snapshot(2), now: NOW });
    assert.equal(rec.ok, false);
    // recorded at NOW; probe uses real clock (within freshness window) and sees the false assertion
    const failed = await buildAcceptanceProbe(task, { workspace: ws, exitCode: 0 })();
    assert.equal(failed[0].status, "fail", JSON.stringify(failed[0]));
    assert.match(failed[0].evidence.detail, /metric assertion failed/);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});

test("task plan validation accepts a complete metric-assertion and rejects incomplete ones", () => {
  const good = normalizeTaskPlan({
    tasks: [{
      id: "1.1", kind: "implement", files: ["lib/x.js"],
      acceptance: [{ id: "us-alpha.A1", kind: "metric-assertion", metric: "tide.done_cards", op: ">=", threshold: 1 }],
    }],
  }, { changeId: "c-mt" });
  assert.deepEqual(validateTaskPlan(good, { changeId: "c-mt" }).errors, []);

  const bad = normalizeTaskPlan({
    tasks: [{
      id: "1.1", kind: "implement", files: ["lib/x.js"],
      acceptance: [{ kind: "metric-assertion", metric: "m" }],
    }],
  }, { changeId: "c-mt" });
  const codes = validateTaskPlan(bad, { changeId: "c-mt" }).errors.map((e) => e.code);
  assert.ok(codes.includes("acceptance_id_required"), JSON.stringify(codes));
  assert.ok(codes.includes("acceptance_op_invalid"), JSON.stringify(codes));
  assert.ok(codes.includes("acceptance_threshold_required"), JSON.stringify(codes));
});
