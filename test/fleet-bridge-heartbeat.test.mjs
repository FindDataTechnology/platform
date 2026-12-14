// surface-fleet-bridge-status-to-board 1.1 / 2.1: the bridge's live status is
// mirrored in memory and rides runner_stats as `fleetBridge`, so the board can
// attribute a silent job to a downed bridge. Red before: no reader of the
// status existed and runner_stats carried no bridge field.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordFleetBridgeStatus, fleetBridgeLastStatus } from "../agent-runner/fleet-bridge.js";
import { createFleetSampler } from "../agent-runner/fleet.js";

function fakeDeps() {
  const rows = [];
  return {
    rows,
    reporter: { emit: (ev) => rows.push(ev) },
    manager: { health: () => ({ children: 0, queued: 0, budget: 0, budgetMb: 1024, agents: [] }) },
  };
}

test("recordFleetBridgeStatus mirrors the status in memory", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-status-"));
  const s = { state: "missing", reason: "boom" };
  recordFleetBridgeStatus(home, s, { log() {}, warn() {} });
  assert.equal(fleetBridgeLastStatus(), s);
});

test("sampler rides the provider's status as fleetBridge", () => {
  const { rows, reporter, manager } = fakeDeps();
  const status = { state: "ok", base: "http://x/api/runner-fleet" };
  const sampler = createFleetSampler({ manager, reporter, runnerId: "r1", bridgeStatusProvider: () => status });
  sampler.sample();
  const stats = rows.find((r) => r.kind === "runner_stats");
  assert.deepEqual(stats.payload.fleetBridge, status);
});

test("sampler omits fleetBridge when the provider is absent or throws", () => {
  for (const provider of [null, () => { throw new Error("nope"); }, () => null]) {
    const { rows, reporter, manager } = fakeDeps();
    const sampler = createFleetSampler({ manager, reporter, runnerId: "r1", bridgeStatusProvider: provider });
    sampler.sample();
    const stats = rows.find((r) => r.kind === "runner_stats");
    assert.equal("fleetBridge" in stats.payload, false);
  }
});

// surface-fleet-bridge-status-to-board 3.2: the heartbeat names the agents a
// runner hosts (slugged like the observer's rollup), so the board can attribute
// a silent agent to THIS runner's bridge instead of reading it as idle.
test("sampler rides the hosted agent slugs as agent_slugs", () => {
  const rows = [];
  const reporter = { emit: (ev) => rows.push(ev) };
  const manager = {
    health: () => ({ children: 0, queued: 0, budget: 0, budgetMb: 1, agents: [
      { key: "pack-a", path: "pack-a" },
      { key: "Pack B!", path: "/packs/Pack B!" },
    ] }),
  };
  createFleetSampler({ manager, reporter, runnerId: "r1" }).sample();
  const stats = rows.find((r) => r.kind === "runner_stats");
  assert.deepEqual(stats.payload.agent_slugs, ["pack-a", "packs-pack-b-"]);
});

test("sampler reports an empty agent_slugs for a runner with no agents", () => {
  const { rows, reporter, manager } = fakeDeps();
  createFleetSampler({ manager, reporter, runnerId: "r1" }).sample();
  const stats = rows.find((r) => r.kind === "runner_stats");
  assert.deepEqual(stats.payload.agent_slugs, []);
});
