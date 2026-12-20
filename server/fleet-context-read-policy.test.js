// honor-pack-memory-read-policy: the memory injection surface must execute the
// effective read policy, not just the knowledge profile's `memory` block.
// Core negative arm: a member whose effective read.scope is "off" gets no
// memory segment at all (not an empty one), even if a stale `memory` block
// still says enabled.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFleetContext } from "./fleet-context.js";
import { applyReadPolicy, resolveReadPolicy } from "../lib/pack-memory.js";

const SECTION = "【记忆与知识】";

function harness(knowledgeProfile) {
  const scopes = [];
  const deps = {
    db: {
      getFleet: (id) => ({ id, name: "Fleet" }),
      getMember: (id) => ({ id, title: "Post", parentId: null, kpiSlots: [] }),
      listMembers: () => [{ id: "m1", title: "Post", parentId: null, kpiSlots: [] }],
      latestReports: () => new Map(),
      listReports: () => [],
      listTurnEvents: () => [],
    },
    deriveStatuses: () => new Map(),
    decisionDigest: null,
    memoryDigest: async (_fleetId, _title, _memberId, scope) => {
      scopes.push(scope);
      return "成员记忆内容";
    },
    docDigest: null,
    knowledgeDigest: null,
    knowledgeProfile,
  };
  return { deps, scopes };
}

test("NEGATIVE ARM: read.scope=off drops the memory segment (stale memory block cannot resurrect it)", async () => {
  // `read` is the effective policy; `memory` deliberately still says enabled to
  // prove the injection surface consults the resolved read value.
  const { deps, scopes } = harness(async () => ({
    memory: { enabled: true, scope: "own+shared", budget: 1200 },
    read: { scope: "off", budget: 1200 },
  }));
  const context = await buildFleetContext({ fleetId: "f1", memberId: "m1" }, {}, deps);
  assert.equal(context.includes(SECTION), false, "memory segment must be absent");
  assert.deepEqual(scopes, [], "memoryDigest must not be called when scope is off");
});

test("a pack declaring off with no override stops injection through the full resolution", async () => {
  const read = resolveReadPolicy({ packManifest: { memory: { read: { scope: "off" } } } });
  const kp = applyReadPolicy({ memory: { enabled: true, scope: "own+shared", budget: 1200 } }, read);
  const { deps, scopes } = harness(async () => kp);
  const context = await buildFleetContext({ fleetId: "f1", memberId: "m1" }, {}, deps);
  assert.equal(context.includes(SECTION), false);
  assert.deepEqual(scopes, []);
});

test("a fleet override back to on restores injection", async () => {
  const read = resolveReadPolicy({
    fleetOverride: { memory: { scope: "shared" } },
    packManifest: { memory: { read: { scope: "off" } } },
  });
  const kp = applyReadPolicy({ memory: { enabled: true, scope: "own+shared", budget: 1200 } }, read);
  const { deps, scopes } = harness(async () => kp);
  const context = await buildFleetContext({ fleetId: "f1", memberId: "m1" }, {}, deps);
  assert.equal(context.includes(SECTION), true);
  assert.deepEqual(scopes, ["shared"], "memoryDigest receives the effective scope");
});

test("absent knowledge profile keeps the platform default injection (unchanged)", async () => {
  const { deps, scopes } = harness(async () => null);
  const context = await buildFleetContext({ fleetId: "f1", memberId: "m1" }, {}, deps);
  assert.equal(context.includes(SECTION), true);
  assert.deepEqual(scopes, ["own+shared"]);
});
