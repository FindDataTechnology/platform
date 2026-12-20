// The page rail's open/closed contract (openspec: shell-space-ownership, D2).
//
// The point of these cases is the two ways a localStorage-backed toggle goes
// wrong in production rather than in a demo: storage that throws (private
// mode, quota) must degrade to "expanded" instead of a blank column, and the
// key must be per-rail so closing the market's facets does not also close the
// pack detail's outline.
//
//   node --test scripts/test-collapsible-rail.mjs

import test from "node:test";
import assert from "node:assert/strict";

const { readRailCollapsed, writeRailCollapsed } = await import("../web/src/lib/rail-storage.ts");

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    dump: () => Object.fromEntries(map),
  };
}

const throwing = {
  getItem() {
    throw new Error("SecurityError: storage is disabled");
  },
  setItem() {
    throw new Error("QuotaExceededError");
  },
};

test("defaults to expanded when nothing is stored", () => {
  assert.equal(readRailCollapsed("market", memoryStorage()), false);
});

test("round-trips through the namespaced key", () => {
  const s = memoryStorage();
  writeRailCollapsed("market", true, s);
  assert.deepEqual(s.dump(), { "rail.collapsed.market": "true" });
  assert.equal(readRailCollapsed("market", s), true);
  writeRailCollapsed("market", false, s);
  assert.equal(readRailCollapsed("market", s), false);
});

test("keys are independent per rail", () => {
  const s = memoryStorage();
  writeRailCollapsed("market", true, s);
  assert.equal(readRailCollapsed("market", s), true);
  assert.equal(readRailCollapsed("pack-detail", s), false);
});

test("a value other than 'true' reads as expanded, not as collapsed", () => {
  assert.equal(readRailCollapsed("market", memoryStorage({ "rail.collapsed.market": "1" })), false);
  assert.equal(readRailCollapsed("market", memoryStorage({ "rail.collapsed.market": "" })), false);
});

test("throwing storage degrades to expanded and a silent write", () => {
  assert.equal(readRailCollapsed("market", throwing), false);
  assert.doesNotThrow(() => writeRailCollapsed("market", true, throwing));
});

test("no storage at all is treated as expanded", () => {
  assert.equal(readRailCollapsed("market", null), false);
  assert.doesNotThrow(() => writeRailCollapsed("market", true, null));
});
