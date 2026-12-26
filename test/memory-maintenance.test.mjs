import assert from "node:assert/strict";
import test from "node:test";

import {
  MEMORY_MAINTENANCE_SCHEMA,
  MEMORY_MAINTENANCE_DEFAULT_POLICY,
  normalizeMaintenancePolicy,
  evaluateMemoryMaintenance,
  buildMemoryMaintenanceRunId,
} from "../lib/memory-maintenance.js";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

test("normalizeMaintenancePolicy applies defaults, aliases and bounds", () => {
  assert.deepEqual(normalizeMaintenancePolicy(), MEMORY_MAINTENANCE_DEFAULT_POLICY);
  const p = normalizeMaintenancePolicy({ stale_days: 7, max_age_days: 3, max_contradictions: 0, min_confidence: 2 });
  assert.equal(p.staleDays, 7);
  assert.equal(p.maxAgeDays, 7, "maxAgeDays never below staleDays");
  assert.equal(p.maxContradictions, 1);
  assert.equal(p.minConfidence, 1);
  assert.equal(normalizeMaintenancePolicy({ staleDays: 99999 }).staleDays, 3650);
});

test("evaluateMemoryMaintenance classifies expire, review, keep deterministically", () => {
  const entry = (over) => ({
    entryId: over.entryId,
    tenantId: "t1",
    projectId: "p1",
    scope: "project",
    kind: "decision",
    subject: over.entryId,
    title: over.entryId,
    status: "active",
    confidence: 0.8,
    usedCount: 0,
    successCount: 0,
    contradictedCount: 0,
    createdAt: NOW - 5 * DAY,
    updatedAt: NOW - 5 * DAY,
    lastVerifiedAt: NOW - 5 * DAY,
    ...over,
  });
  const entries = [
    entry({ entryId: "e-healthy", usedCount: 3, successCount: 3, createdAt: NOW - 10 * DAY, lastVerifiedAt: NOW - 5 * DAY }),
    entry({ entryId: "e-contradicted", contradictedCount: 2, successCount: 1 }),
    entry({ entryId: "e-never-used", createdAt: NOW - 120 * DAY, updatedAt: NOW - 120 * DAY, lastVerifiedAt: NOW - 120 * DAY }),
    entry({ entryId: "e-unverified", contradictedCount: 1 }),
    entry({ entryId: "e-low-confidence", confidence: 0.2 }),
    entry({
      entryId: "e-stale-idle",
      usedCount: 2,
      successCount: 2,
      createdAt: NOW - 50 * DAY,
      updatedAt: NOW - 40 * DAY,
      lastVerifiedAt: NOW - 40 * DAY,
    }),
    entry({
      entryId: "e-recent-verified",
      usedCount: 1,
      successCount: 1,
      createdAt: NOW - 50 * DAY,
      lastVerifiedAt: NOW - 5 * DAY,
    }),
    entry({ entryId: "e-superseded", status: "superseded" }),
    entry({ entryId: "e-expired", status: "expired" }),
  ];
  const plan = evaluateMemoryMaintenance(entries, { now: NOW });
  assert.equal(plan.schema, MEMORY_MAINTENANCE_SCHEMA);
  assert.equal(plan.summary.scanned, 9);
  assert.equal(plan.summary.active, 7);
  assert.equal(plan.summary.superseded, 1);
  assert.equal(plan.summary.expired, 1);
  assert.equal(plan.summary.expire, 2);
  assert.equal(plan.summary.review, 3);
  assert.equal(plan.summary.keep, 2);
  assert.deepEqual(plan.summary.byReason, {
    contradicted_dominant: 1,
    contradicted_unverified: 1,
    low_confidence: 1,
    never_reused_stale: 1,
    stale_idle: 1,
  });
  const byId = Object.fromEntries(plan.actions.map((a) => [a.entryId, a]));
  assert.equal(byId["e-contradicted"].action, "expire");
  assert.equal(byId["e-contradicted"].reason, "contradicted_dominant");
  assert.equal(byId["e-never-used"].action, "expire");
  assert.equal(byId["e-never-used"].reason, "never_reused_stale");
  assert.equal(byId["e-unverified"].action, "review");
  assert.equal(byId["e-unverified"].reason, "contradicted_unverified");
  assert.equal(byId["e-low-confidence"].action, "review");
  assert.equal(byId["e-low-confidence"].reason, "low_confidence");
  assert.equal(byId["e-stale-idle"].action, "review");
  assert.equal(byId["e-stale-idle"].reason, "stale_idle");
  assert.equal(byId["e-healthy"], undefined);
  assert.equal(byId["e-recent-verified"], undefined);
  assert.deepEqual(plan.expireEntryIds.sort(), ["e-contradicted", "e-never-used"]);
  assert.deepEqual(plan.reviewEntryIds.sort(), ["e-low-confidence", "e-stale-idle", "e-unverified"]);
  assert.equal(plan.actions[0].reason, "never_reused_stale", "expire actions ordered by idle days desc");
  assert.equal(plan.actions[1].reason, "contradicted_dominant");
  assert.equal(plan.actions[2].reason, "stale_idle", "review actions ordered by idle days desc");
});

test("evaluateMemoryMaintenance boundaries: success shields pressure, age threshold exact", () => {
  const base = {
    tenantId: "t", projectId: "p", scope: "project", kind: "fact", status: "active",
    confidence: 0.8, usedCount: 1, successCount: 1, contradictedCount: 0,
    createdAt: NOW, updatedAt: NOW, lastVerifiedAt: NOW,
  };
  const plan = evaluateMemoryMaintenance([
    { ...base, entryId: "pressure", successCount: 3, contradictedCount: 2 },
    { ...base, entryId: "unverified", successCount: 2, contradictedCount: 2 },
    { ...base, entryId: "age-just-under", usedCount: 0, successCount: 0, createdAt: NOW - 90 * DAY + 1, updatedAt: NOW - 90 * DAY + 1, lastVerifiedAt: NOW - 90 * DAY + 1 },
    { ...base, entryId: "age-at-limit", usedCount: 0, successCount: 0, createdAt: NOW - 90 * DAY, updatedAt: NOW - 90 * DAY, lastVerifiedAt: NOW - 90 * DAY },
  ], { now: NOW });
  const byId = Object.fromEntries(plan.actions.map((a) => [a.entryId, a]));
  assert.equal(byId.pressure.action, "review");
  assert.equal(byId.pressure.reason, "contradicted_pressure");
  assert.equal(byId.unverified.action, "review");
  assert.equal(byId.unverified.reason, "contradicted_unverified");
  assert.equal(byId["age-at-limit"].action, "expire");
  assert.equal(byId["age-just-under"].action, "review");
  assert.equal(byId["age-just-under"].reason, "stale_idle", "not-yet-expired never-used entries stay review until maxAgeDays");
  // Custom policy can lower thresholds.
  const custom = evaluateMemoryMaintenance([
    { ...base, entryId: "one-contradiction", successCount: 5, contradictedCount: 1 },
  ], { now: NOW, policy: { maxContradictions: 1, staleDays: 100, maxAgeDays: 200 } });
  assert.equal(custom.actions[0].action, "review");
  assert.equal(custom.actions[0].reason, "contradicted_pressure");
  // Missing createdAt falls back to `now` and stays active without action.
  const empty = evaluateMemoryMaintenance([{ entryId: "new", status: "active", createdAt: NOW, updatedAt: NOW, lastVerifiedAt: NOW, confidence: 0.8 }], { now: NOW });
  assert.equal(empty.summary.active, 1);
  assert.equal(empty.actions.length, 0);
});

test("buildMemoryMaintenanceRunId is deterministic and sensitive to apply/expiry/time", () => {
  const base = { tenantId: "t", projectId: "p", scope: "s", apply: false, at: NOW, expiredEntryIds: [], actionCount: 2, actor: "cli" };
  const a = buildMemoryMaintenanceRunId(base);
  const b = buildMemoryMaintenanceRunId({ ...base });
  assert.match(a, /^mmr:[0-9a-f]{20}$/);
  assert.equal(a, b);
  assert.notEqual(a, buildMemoryMaintenanceRunId({ ...base, apply: true }));
  assert.notEqual(a, buildMemoryMaintenanceRunId({ ...base, expiredEntryIds: ["e1"] }));
  assert.notEqual(a, buildMemoryMaintenanceRunId({ ...base, at: NOW + 1 }));
  assert.equal(
    buildMemoryMaintenanceRunId({ ...base, expiredEntryIds: ["b", "a"] }),
    buildMemoryMaintenanceRunId({ ...base, expiredEntryIds: ["a", "b"] }),
  );
});