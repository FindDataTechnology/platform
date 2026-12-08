#!/usr/bin/env node
// scope-fleet-bridge-by-role: per-role server trim + default role tool sets.
//   node --test scripts/test-fleet-bridge-by-role.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  roleServerFilter,
  DEFAULT_ROLE_TOOLS,
  FLEET_BRIDGE_SERVERS,
  fleetBridgeEndpoint,
  fleetBridgeAcpRows,
} from "../agent-runner/fleet-bridge-rows.js";

test("legacy: no allowedTools keeps every server (byte-identical)", () => {
  assert.equal(roleServerFilter(undefined), null);
  assert.equal(roleServerFilter(null), null);
  const ep = fleetBridgeEndpoint("http://h", { bridgeBase: "http://g/api/runner-fleet" });
  assert.deepEqual(ep.servers.map((s) => s.serverName), [...FLEET_BRIDGE_SERVERS]);
});

test("worker gets fleet, NOT fleet-architect (so fleet_apply is unreachable)", () => {
  const keep = roleServerFilter(DEFAULT_ROLE_TOOLS.worker);
  assert.ok(keep.has("fleet"));
  assert.ok(!keep.has("fleet-architect"));
  const ep = fleetBridgeEndpoint("http://h", { bridgeBase: "http://g/x", allowedTools: DEFAULT_ROLE_TOOLS.worker });
  assert.deepEqual(ep.servers.map((s) => s.serverName), ["fleet"]);
});

test("conductor gets both servers (owns fleet_apply)", () => {
  const keep = roleServerFilter(DEFAULT_ROLE_TOOLS.conductor);
  assert.ok(keep.has("fleet"));
  assert.ok(keep.has("fleet-architect"));
});

test("empty allowedTools → zero servers → zero rows", () => {
  assert.equal(roleServerFilter([]).size, 0);
  const rows = fleetBridgeAcpRows("http://h", { bridgeBase: "http://g/x", allowedTools: [] });
  assert.equal(rows.length, 0);
});

test("no non-conductor default set contains fleet_apply/fleet_draft", () => {
  for (const [role, tools] of Object.entries(DEFAULT_ROLE_TOOLS)) {
    if (role === "conductor") continue;
    assert.ok(!tools.includes("fleet_apply"), `${role} must not default fleet_apply`);
    assert.ok(!tools.includes("fleet_draft"), `${role} must not default fleet_draft`);
  }
});
