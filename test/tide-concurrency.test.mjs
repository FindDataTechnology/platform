import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TIDE_CONCURRENCY,
  clampConcurrency,
  resolveSlotTarget,
  resolveSprintCapacityLimit,
} from "../lib/tide-concurrency.js";
import { DEV_MODE_SCHEMA, validateDevModeManifest } from "../lib/development-modes.js";

test("tide concurrency follows deployment slot config instead of a fixed 18 ceiling", () => {
  assert.equal(DEFAULT_TIDE_CONCURRENCY, 18);
  assert.equal(resolveSlotTarget({}), 18);
  assert.equal(resolveSlotTarget({ TIDE_SLOT_TARGET: "28" }), 28);
  assert.equal(resolveSprintCapacityLimit({ TIDE_SLOT_TARGET: "28" }), 28);
  assert.equal(resolveSprintCapacityLimit({ TIDE_SPRINT_CAPACITY: "32" }), 32);
  assert.equal(clampConcurrency(99, 28), 28);
  assert.equal(clampConcurrency(28, 28), 28);
  assert.equal(clampConcurrency("bad", 28, 18), 18);
});

test("development mode planning capacity validates against the configured slot target", () => {
  const manifest = {
    schema: DEV_MODE_SCHEMA,
    id: "wide-mode",
    name: "Wide mode",
    version: "1",
    planning: { sources: ["blueprints"], capacity: 28, limit: 28 },
  };
  const wide = validateDevModeManifest(manifest, {
    expectedId: "wide-mode",
    modeDir: process.cwd(),
    repoRoot: process.cwd(),
    env: { TIDE_SLOT_TARGET: "28" },
  });
  assert.equal(wide.ok, true, wide.errors.join("; "));
  assert.equal(wide.normalized.planning.capacity, 28);

  const narrow = validateDevModeManifest(manifest, {
    expectedId: "wide-mode",
    modeDir: process.cwd(),
    repoRoot: process.cwd(),
    env: {},
  });
  assert.equal(narrow.ok, false);
  assert.ok(narrow.errors.some((e) => /planning\.capacity must be an integer in 1\.\.18/.test(e)));
});