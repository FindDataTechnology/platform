// ADM decision records (adm-decision/1) + registry digest (registry-version/1).
// Run: node --test packages/facet-kernel/src/adm-decision.test.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registryDigestOf, REGISTRY_VERSION_SCHEMA, resolveCapabilitySet } from "./capability-assembly.js";
import {
  ADM_DECISION_SCHEMA,
  admDecisionId,
  buildAdmDecisionRecord,
  validateAdmDecisionRecord,
} from "./adm-decision.js";
import { createWorkStore } from "./work-store.js";

const ATOMS = [
  {
    id: "demo-pack:alpha",
    pack: "demo-pack",
    localId: "alpha",
    kind: "skill",
    ref: "alpha",
    summary: "甲：目标对齐",
    provides: ["目标对齐", "alpha"],
    triggers: ["新需求"],
    requires: [],
    roles: ["planner"],
    permissions: [],
    verifiers: [],
    cost: 300,
    origin: "declared",
  },
  {
    id: "demo-pack:beta",
    pack: "demo-pack",
    localId: "beta",
    kind: "skill",
    ref: "beta",
    summary: "乙：验收",
    provides: ["验收"],
    triggers: ["验收"],
    requires: [],
    roles: [],
    permissions: [],
    verifiers: [],
    cost: 200,
    origin: "derived",
  },
];

function snapshotOf(atoms) {
  return resolveCapabilitySet({ goal: "新需求 目标对齐", role: "planner", catalog: atoms, permissions: [], budget: {} });
}

test("registryDigestOf: schema + stable regardless of atom order", () => {
  const a = registryDigestOf(ATOMS);
  const b = registryDigestOf([...ATOMS].reverse());
  assert.equal(a.schema, REGISTRY_VERSION_SCHEMA);
  assert.equal(a.schema, "registry-version/1");
  assert.equal(a.atomCount, 2);
  assert.equal(a.digest, b.digest);
  assert.match(a.digest, /^sha256:[0-9a-f]{64}$/);
});

test("registryDigestOf: changes when ANY declared field changes (summary/triggers/roles/permissions/cost)", () => {
  const base = registryDigestOf(ATOMS).digest;
  const variants = [
    ATOMS.map((x, i) => (i === 0 ? { ...x, summary: "甲：目标对齐（改）" } : x)),
    ATOMS.map((x, i) => (i === 0 ? { ...x, triggers: ["新需求", "目标"] } : x)),
    ATOMS.map((x, i) => (i === 0 ? { ...x, roles: ["planner", "verifier"] } : x)),
    ATOMS.map((x, i) => (i === 0 ? { ...x, permissions: ["git.push"] } : x)),
    ATOMS.map((x, i) => (i === 0 ? { ...x, cost: 301 } : x)),
    ATOMS.map((x, i) => (i === 0 ? { ...x, origin: "derived" } : x)),
  ];
  for (const atoms of variants) {
    assert.notEqual(registryDigestOf(atoms).digest, base, "registry digest must change when a declared field changes");
  }
});

test("buildAdmDecisionRecord: decisionId is idempotent on taskId + snapshot + registry", () => {
  const snapshot = snapshotOf(ATOMS);
  const registry = registryDigestOf(ATOMS);
  const a = buildAdmDecisionRecord({ taskId: "t1", snapshot, registry, mode: "off", now: 1000 });
  const b = buildAdmDecisionRecord({ taskId: "t1", snapshot, registry, mode: "shadow", now: 2000 });
  assert.equal(a.schema, ADM_DECISION_SCHEMA);
  assert.equal(a.decisionId, b.decisionId);
  assert.equal(a.decisionId, admDecisionId({ taskId: "t1", snapshotDigest: snapshot.digest, registryDigest: registry.digest }));
  assert.deepEqual(a.decision.selectedIds, ["demo-pack:alpha"]);
  assert.equal(a.snapshot.digest, snapshot.digest);
  assert.equal(a.registry.digest, registry.digest);
  // Blueprint acceptance names registry.registryDigest / decision.snapshotDigest;
  // both aliases mirror the canonical digests and are tamper-checked.
  assert.equal(a.registry.registryDigest, registry.digest);
  assert.equal(a.decision.snapshotDigest, snapshot.digest);
  const changed = buildAdmDecisionRecord({ taskId: "t2", snapshot, registry });
  assert.equal(validateAdmDecisionRecord(a).ok, true);
  assert.notEqual(changed.decisionId, a.decisionId);
});

test("validateAdmDecisionRecord: passes valid record, catches tampering + malformed fields", () => {
  const snapshot = snapshotOf(ATOMS);
  const registry = registryDigestOf(ATOMS);
  const rec = buildAdmDecisionRecord({
    taskId: "t1",
    snapshot,
    registry,
    mode: "shadow",
    now: 1000,
    admProposal: { selectedIds: ["demo-pack:alpha"], confidence: 0.91 },
    fallback: { reason: "scorer_unavailable" },
  });
  assert.deepEqual(validateAdmDecisionRecord(rec), { ok: true, errors: [] });
  const tampered = { ...rec, decisionId: rec.decisionId.replace(/.$/, (c) => (c === "0" ? "1" : "0")) };
  assert.equal(validateAdmDecisionRecord(tampered).ok, false);
  const badMode = { ...rec, mode: "always" };
  assert.equal(validateAdmDecisionRecord(badMode).ok, false);
  const badFallback = { ...rec, fallback: { reason: "made_up" } };
  assert.equal(validateAdmDecisionRecord(badFallback).ok, false);
  const badAlias = { ...rec, decision: { ...rec.decision, snapshotDigest: "sha256:" + "0".repeat(64) } };
  assert.equal(validateAdmDecisionRecord(badAlias).ok, false);
  const badRegistryAlias = { ...rec, registry: { ...rec.registry, registryDigest: "sha256:" + "0".repeat(64) } };
  assert.equal(validateAdmDecisionRecord(badRegistryAlias).ok, false);
});

test("work-store: accepts kind=decision and lists records by task", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-adm-decision-"));
  const store = createWorkStore({ dir, backend: "jsonl" });
  const snapshot = snapshotOf(ATOMS);
  const registry = registryDigestOf(ATOMS);
  const rec = buildAdmDecisionRecord({ taskId: "t1", snapshot, registry, now: 1000 });
  store.append("decision", rec);
  store.append("decision", { ...rec, taskId: "t2", decisionId: "sha256:other" });
  const listed = store.listRecords("decision", { taskId: "t1" });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].decisionId, rec.decisionId);
  assert.equal(listed[0].taskId, "t1");
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});