// ── fleet memory coordinate probe tests (align-fleet-member-memory-coordinate) ─
//
//   node --test scripts/test-fleet-memory-coordinate.mjs
//
// The negative arm is deliberate: a fixture where the member mount and the
// fleet digest point at different roots MUST produce state 1 and name both
// coordinates. A probe that cannot fail is not a probe.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FLEET_MEMORY_PROBE,
  coordinateKey,
  mountCoordinate,
  digestCoordinate,
  memberMountFrom,
  probeFleetMemoryCoordinate,
  describeFleetMemoryCoordinate,
} from "../lib/fleet-memory-coordinate.js";

// Minimal in-memory memory service: pages keyed by root → project.
function fakeIo(store = {}) {
  return {
    store,
    async writePage(coord, marker) {
      store[coord.root] ??= {};
      const root = store[coord.root];
      root[coord.project] ??= [];
      root[coord.project].push(marker);
      return `${coord.project}/notes/${marker}.md`;
    },
    async readDigest(coord, _marker) {
      return (store[coord.root]?.[coord.project] ?? []).join("\n");
    },
    async cleanup(coord, _marker, path) {
      this.lastCleanup = { coord, path };
    },
  };
}

test("coordinates: mount and digest resolve to the same key only when packId=fleetId and agentId=memberId", () => {
  assert.equal(coordinateKey(mountCoordinate({ packId: "f", agentId: "m" })), "d-f/m");
  assert.equal(coordinateKey(digestCoordinate("f", "m")), "d-f/m");
  assert.equal(mountCoordinate(null), null);
  assert.equal(mountCoordinate({ packId: "f" }), null);
  assert.equal(digestCoordinate("f", ""), null);
});

test("consistent: mount === digest, the written marker reads back → state 0", async () => {
  const io = fakeIo();
  const out = await probeFleetMemoryCoordinate({
    fleetId: "fleet_1",
    memberId: "m_1",
    mount: { packId: "fleet_1", agentId: "m_1" },
    io,
    marker: "MARKER-A",
  });
  assert.equal(out.state, FLEET_MEMORY_PROBE.CONSISTENT);
  assert.equal(out.stateName, "consistent");
  assert.equal(out.visible, true);
  assert.equal(coordinateKey(out.mount), "d-fleet_1/m_1");
  assert.equal(coordinateKey(out.digest), "d-fleet_1/m_1");
  assert.ok(io.lastCleanup, "the probe page is cleaned up");
});

test("NEGATIVE ARM: mount root != digest root → state 1 and both coordinates named", async () => {
  const io = fakeIo();
  const out = await probeFleetMemoryCoordinate({
    fleetId: "fleet_1",
    memberId: "m_1",
    // The real shape: the member's MCP mount lives under the entry's pack,
    // while the digest reads the fleet root.
    mount: { packId: "pack_9", agentId: "agent_7" },
    io,
    marker: "MARKER-B",
  });
  assert.equal(out.state, FLEET_MEMORY_PROBE.INCONSISTENT);
  assert.equal(out.stateName, "inconsistent");
  assert.equal(out.visible, false, "a page written at the mount root is invisible at the digest root");
  assert.equal(coordinateKey(out.mount), "d-pack_9/agent_7");
  assert.equal(coordinateKey(out.digest), "d-fleet_1/m_1");
  assert.match(out.reason, /d-pack_9\/agent_7/);
  assert.match(out.reason, /d-fleet_1\/m_1/);
});

test("indeterminate: the memory service write fails → state 2, never reported as consistent", async () => {
  const io = fakeIo();
  io.writePage = async () => { throw new Error("mint HTTP 403"); };
  const out = await probeFleetMemoryCoordinate({
    fleetId: "fleet_1",
    memberId: "m_1",
    mount: { packId: "pack_9", agentId: "agent_7" },
    io,
  });
  assert.equal(out.state, FLEET_MEMORY_PROBE.INDETERMINATE);
  assert.match(out.reason, /mint HTTP 403/);
});

test("indeterminate: an unresolved mount is not silently 'consistent'", async () => {
  const io = fakeIo();
  const out = await probeFleetMemoryCoordinate({ fleetId: "fleet_1", memberId: "m_1", mount: null, io });
  assert.equal(out.state, FLEET_MEMORY_PROBE.INDETERMINATE);
});

test("not applicable: no fleet member → state 3", async () => {
  const out = await probeFleetMemoryCoordinate({ fleetId: "fleet_1", memberId: "", mount: null, io: fakeIo() });
  assert.equal(out.state, FLEET_MEMORY_PROBE.NOT_APPLICABLE);
});

test("debug coordinates name both sides without secrets", () => {
  const d = describeFleetMemoryCoordinate({
    fleetId: "fleet_1",
    memberId: "m_1",
    mount: { packId: "pack_9", agentId: "agent_7" },
  });
  assert.deepEqual(d, {
    fleetId: "fleet_1",
    memberId: "m_1",
    entryPackId: "pack_9",
    entryAgentId: "agent_7",
    mountProject: "d/pack_9/agent_7",
    digestProject: "d/fleet_1/m_1",
    consistent: false,
  });
});

test("memberMountFrom: a pack-declared member uses pack_id + target_id", () => {
  assert.deepEqual(
    memberMountFrom({ member: { packId: "P", targetId: "hc-assembler", targetKind: "persona" } }),
    { packId: "P", agentId: "hc-assembler" },
  );
});

test("memberMountFrom: an a2a member resolves /packs/<packId>/<agentId> from the catalog url", () => {
  const member = { targetKind: "a2a", targetId: "registry-packs-i262-mission-planner" };
  const agents = [
    { id: member.targetId, url: "https://registry.example/agent/packs/i262/mission-planner/" },
  ];
  assert.deepEqual(memberMountFrom({ member, agents }), { packId: "i262", agentId: "mission-planner" });
  // A deployed instance suffix is not part of the memory project.
  const suffixed = [
    { id: member.targetId, url: "https://registry.example/agent/packs/i262/mission-planner/d1da519d4/" },
  ];
  assert.deepEqual(memberMountFrom({ member, agents: suffixed }), { packId: "i262", agentId: "mission-planner" });
  assert.equal(memberMountFrom({ member, agents: [] }), null);
});
