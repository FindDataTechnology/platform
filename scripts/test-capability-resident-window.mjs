#!/usr/bin/env node
// ── Resident capability window (deliver-capability-scoped-views task 5.2) ───
//
// The focused assembly consumes the catalog's resident face only when the pack
// declares `needs`. A catalog failure must be an honest fact (+ tool-level trim
// continues), never a throw and never a silent empty window.
//
//   node scripts/test-capability-resident-window.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { loadResidentCapabilityWindow, clearResidentCapabilityCache, residentViewEnabled } =
  await import("../dsh-profile.js");

test("dark by default: no catalog call, null result", async () => {
  const prev = process.env.CAPABILITY_RESIDENT_VIEW;
  delete process.env.CAPABILITY_RESIDENT_VIEW;
  let called = 0;
  const r = await loadResidentCapabilityWindow({
    serverAccess: "[]",
    loader: async () => { called++; return { ok: true, rows: [] }; },
  });
  assert.equal(r, null);
  assert.equal(called, 0);
  if (prev !== undefined) process.env.CAPABILITY_RESIDENT_VIEW = prev;
});

test("unreachable catalog is a fact, not a throw; composition continues", async () => {
  process.env.CAPABILITY_RESIDENT_VIEW = "on";
  clearResidentCapabilityCache();
  const r = await loadResidentCapabilityWindow({
    serverAccess: '[{"server":"s","tools":["t"]}]',
    needs: ["cap.x"],
    packUsed: ["cap.x"],
    loader: async () => { throw new Error("connect ECONNREFUSED"); },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "catalog_unavailable");
});

test("no registered scope is reported as no_scope", async () => {
  process.env.CAPABILITY_RESIDENT_VIEW = "on";
  const r = await loadResidentCapabilityWindow({ serverAccess: null, loader: async () => { throw new Error("should not call"); } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "no_scope");
});

test("a successful window returns the ids and caches per preset", async () => {
  process.env.CAPABILITY_RESIDENT_VIEW = "on";
  clearResidentCapabilityCache();
  let called = 0;
  const loader = async () => { called++; return { ok: true, rows: [{ id: "price.close" }, { id: "gdp.cn" }] }; };
  const a = await loadResidentCapabilityWindow({ serverAccess: "[]", needs: ["price.close"], cacheKey: "k1", loader });
  const b = await loadResidentCapabilityWindow({ serverAccess: "[]", needs: ["price.close"], cacheKey: "k1", loader });
  assert.deepEqual(a.ids, ["price.close", "gdp.cn"]);
  assert.deepEqual(b.ids, a.ids);
  assert.equal(called, 1);
});

test("a degraded verdict surfaces its reason", async () => {
  process.env.CAPABILITY_RESIDENT_VIEW = "on";
  clearResidentCapabilityCache();
  const r = await loadResidentCapabilityWindow({
    serverAccess: "[]",
    loader: async () => ({ ok: false, degraded: { reason: "pack_undeclared" } }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "pack_undeclared");
});

test("residentViewEnabled accepts on-style values only", () => {
  assert.equal(residentViewEnabled({ CAPABILITY_RESIDENT_VIEW: "off" }), false);
  assert.equal(residentViewEnabled({ CAPABILITY_RESIDENT_VIEW: "on" }), true);
  assert.equal(residentViewEnabled({ CAPABILITY_RESIDENT_VIEW: "1" }), true);
});
