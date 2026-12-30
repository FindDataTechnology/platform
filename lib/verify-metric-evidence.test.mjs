import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  METRIC_ASSERTION_KIND,
  VERIFY_METRIC_EVIDENCE_SCHEMA,
  evaluateMetricAssertionForGate,
  evaluateMetricComparison,
  normalizeMetricOp,
  recordMetricEvidence,
  validateMetricEvidence,
  verifyMetricEvidenceIntegrity,
} from "./verify-metric-evidence.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const NOW = Date.parse("2026-12-29T08:00:00.000Z");

function snapshot(value, takenAt = NOW) {
  return {
    schema: "facet-metrics-snapshot/1",
    bucket: "2026-12-29",
    takenAt,
    collectors: [
      { id: "tide", layer: "tide", status: "ok", metrics: { "tide.done_cards": { value, unit: "张", direction: "up" } } },
      { id: "host", layer: "host", status: "ok", metrics: { "host.cpu_load": { value: 0.2, unit: "load" } } },
    ],
  };
}

function tempWorkspace() {
  return mkdtempSync(path.join(tmpdir(), "tide-metric-evidence-"));
}

test("metric ops normalize and compare deterministically", () => {
  assert.equal(normalizeMetricOp(">="), "gte");
  assert.equal(normalizeMetricOp("≥"), "gte");
  assert.equal(normalizeMetricOp("!="), "neq");
  assert.equal(normalizeMetricOp("bogus"), null);
  assert.equal(evaluateMetricComparison(3, "gte", 3), true);
  assert.equal(evaluateMetricComparison(2, "gte", 3), false);
  assert.equal(evaluateMetricComparison(0, "lt", 1), true);
  assert.equal(evaluateMetricComparison(1, "eq", 1), true);
  assert.equal(evaluateMetricComparison(NaN, "gte", 1), null);
});

test("recordMetricEvidence writes hashed evidence + raw snapshot and gate passes it", () => {
  const ws = tempWorkspace();
  try {
    const assertion = { id: "us-demo.A1", kind: METRIC_ASSERTION_KIND, metric: "tide.done_cards", op: ">=", threshold: 1 };
    const out = recordMetricEvidence({ workspace: ws, changeId: "demo-change", assertion, snapshot: snapshot(12), now: NOW });
    assert.equal(out.ok, true, out.errors?.join("; "));
    assert.equal(out.evidenceRel, "openspec/changes/demo-change/notes/verify-evidence/metrics/tide.done_cards.json");
    assert.ok(existsSync(path.join(ws, out.evidenceRel)));
    assert.ok(existsSync(path.join(ws, out.snapshotFile)));
    const doc = JSON.parse(readFileSync(path.join(ws, out.evidenceRel), "utf8"));
    assert.equal(doc.schema, VERIFY_METRIC_EVIDENCE_SCHEMA);
    assert.equal(doc.op, "gte");
    assert.equal(doc.value, 12);
    assert.equal(doc.passed, true);
    assert.equal(doc.assertionId, "us-demo.A1");
    assert.equal(doc.definition.collector, "tide");
    assert.equal(validateMetricEvidence(doc).ok, true);

    const gate = evaluateMetricAssertionForGate({ workspace: ws, changeId: "demo-change", assertion, now: NOW + 1000 });
    assert.equal(gate.ok, true, gate.detail);
    assert.equal(gate.status, "pass");
    assert.equal(gate.proof.at, "2026-12-29T08:00:00.000Z");
    assert.equal(gate.proof.path, out.evidenceRel);
    assert.match(gate.detail, /tide\.done_cards=12 gte 1/);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});

test("failing metric assertion records passed=false and gate fails closed", () => {
  const ws = tempWorkspace();
  try {
    const assertion = { id: "us-demo.A2", kind: METRIC_ASSERTION_KIND, metric: "tide.done_cards", op: "gte", threshold: 50 };
    const out = recordMetricEvidence({ workspace: ws, changeId: "demo-change", assertion, snapshot: snapshot(12), now: NOW });
    assert.equal(out.ok, false);
    assert.equal(out.passed, false);
    assert.equal(out.gate.status, "fail");
    assert.equal(out.gate.code, "METRIC_ASSERTION_FAILED");
    const gate = evaluateMetricAssertionForGate({ workspace: ws, changeId: "demo-change", assertion, now: NOW + 1000 });
    assert.equal(gate.ok, false);
    assert.equal(gate.status, "fail");
    assert.equal(gate.code, "METRIC_ASSERTION_FAILED");
    assert.equal(gate.proof.passed, false);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});

test("missing evidence is unknown; stale, mismatched, tampered evidence fails closed", () => {
  const ws = tempWorkspace();
  try {
    const assertion = { id: "us-demo.A1", kind: METRIC_ASSERTION_KIND, metric: "tide.done_cards", op: "gte", threshold: 1, maxAgeSec: 60 };
    const missing = evaluateMetricAssertionForGate({ workspace: ws, changeId: "demo-change", assertion, now: NOW });
    assert.equal(missing.status, "unknown");
    assert.equal(missing.code, "METRIC_EVIDENCE_MISSING");

    const out = recordMetricEvidence({ workspace: ws, changeId: "demo-change", assertion, snapshot: snapshot(12), now: NOW });
    assert.equal(out.ok, true);
    const stale = evaluateMetricAssertionForGate({ workspace: ws, changeId: "demo-change", assertion, now: NOW + 61_000 });
    assert.equal(stale.status, "fail");
    assert.equal(stale.code, "METRIC_EVIDENCE_STALE");

    const mismatchAssertion = { ...assertion, threshold: 20 };
    const mismatch = evaluateMetricAssertionForGate({ workspace: ws, changeId: "demo-change", assertion: mismatchAssertion, now: NOW });
    assert.equal(mismatch.status, "fail");
    assert.equal(mismatch.code, "METRIC_EVIDENCE_MISMATCH");

    const evPath = path.join(ws, out.evidenceRel);
    const doc = JSON.parse(readFileSync(evPath, "utf8"));
    const tamperedDoc = { ...doc, value: 999 };
    writeFileSync(evPath, JSON.stringify(tamperedDoc));
    const tampered = evaluateMetricAssertionForGate({ workspace: ws, changeId: "demo-change", assertion, now: NOW });
    assert.equal(tampered.status, "fail");
    assert.equal(tampered.code, "METRIC_EVIDENCE_INTEGRITY_FAILED");
    assert.match(tampered.detail, /differs|sha256/);

    // restore evidence; tamper raw snapshot instead → hash mismatch
    writeFileSync(evPath, JSON.stringify(doc));
    const snapPath = path.join(ws, path.dirname(out.evidenceRel), doc.snapshot.file);
    writeFileSync(snapPath, JSON.stringify(snapshot(12), null, 2));
    const rawTamper = evaluateMetricAssertionForGate({ workspace: ws, changeId: "demo-change", assertion, now: NOW });
    assert.equal(rawTamper.status, "fail");
    assert.equal(rawTamper.code, "METRIC_EVIDENCE_INTEGRITY_FAILED");
    assert.match(rawTamper.detail, /sha256 mismatch/);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});

test("validateMetricEvidence rejects schema drift and integrity checker rejects path escape", () => {
  const ws = tempWorkspace();
  try {
    const assertion = { metric: "tide.done_cards", op: "gte", threshold: 1, evidence: "ev/metrics.json" };
    const out = recordMetricEvidence({ workspace: ws, changeId: "x", assertion, snapshot: snapshot(5), now: NOW });
    assert.equal(out.ok, true);
    const doc = JSON.parse(readFileSync(out.absPath, "utf8"));
    assert.equal(validateMetricEvidence({ ...doc, schema: "x" }).ok, false);
    assert.equal(validateMetricEvidence({ ...doc, passed: false }).ok, false);
    const esc = verifyMetricEvidenceIntegrity({ workspace: ws, evidenceRel: "ev/metrics.json", evidenceDoc: { ...doc, snapshot: { ...doc.snapshot, file: "../outside.json" } } });
    assert.equal(esc.ok, false);
    const missing = verifyMetricEvidenceIntegrity({ workspace: ws, evidenceRel: "../escape.json", evidenceDoc: doc });
    assert.equal(missing.ok, false);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});

test("CLI records from a snapshot file / store and exits with assertion status", () => {
  const ws = tempWorkspace();
  try {
    const snapFile = path.join(ws, "snap.json");
    writeFileSync(snapFile, JSON.stringify(snapshot(12), null, 2));
    const storeFile = path.join(ws, "store.json");
    writeFileSync(storeFile, JSON.stringify({ schema: "facet-metrics-store/1", snapshots: [snapshot(3, NOW - 1000), snapshot(12, NOW)] }, null, 2));
    const args = [
      path.join(ROOT, "scripts/tide-verify-metric.mjs"),
      "--change", "cli-change", "--workspace", ws,
      "--metric", "tide.done_cards", "--op", "gte", "--threshold", "1",
      "--now", String(NOW), "--store", storeFile, "--json",
    ];
    const stdout = execFileSync(process.execPath, args, { encoding: "utf8" });
    const payload = JSON.parse(stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.snapshotSource, "store:store.json");
    assert.equal(payload.evidence.value, 12);
    assert.ok(existsSync(payload.evidencePath));

    const failArgs = [
      path.join(ROOT, "scripts/tide-verify-metric.mjs"),
      "--change", "cli-change", "--workspace", ws,
      "--metric", "tide.done_cards", "--op", "lte", "--threshold", "5",
      "--now", String(NOW), "--snapshot", snapFile, "--json",
    ];
    let failed = null;
    try { execFileSync(process.execPath, failArgs, { encoding: "utf8" }); } catch (err) { failed = err; }
    assert.ok(failed, "expected non-zero exit for failed assertion");
    assert.equal(failed.status, 1);
    const failPayload = JSON.parse(failed.stdout);
    assert.equal(failPayload.ok, false);
    assert.equal(failPayload.gate.code, "METRIC_ASSERTION_FAILED");
  } finally { rmSync(ws, { recursive: true, force: true }); }
});
