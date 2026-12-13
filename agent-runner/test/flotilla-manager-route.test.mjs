// flotilla:doubao → manager routing (task 14.3, production link).
// Run: node --test agent-runner/test/flotilla-manager-route.test.mjs
//
// The manager's preflight used to test `names().includes("flotilla:doubao")`,
// which is never true — the profile-qualified declaration was refused as an
// unknown harness before its profile could ever reach the adapter factory.
// This file drives the REAL ChildManager.acquire (no manager mock) so the
// routing link is proven end to end up to the honest bridge boundary:
//
//   - flotilla:doubao  → hosted by the flotilla lane, refused ONCE at the
//                        un-wired turn bridge (task 15.4), not as unknown;
//   - flotilla:nope    → still refused at the preflight (unknown profile is
//                        not made hostable by the wider routing).

import assert from "node:assert/strict";
import { test } from "node:test";

import { ChildManager } from "../manager.js";
import { createHarnessRegistry } from "../harness/registry.js";

const LOG = { log() {}, warn() {}, error() {} };

function manager(log = LOG, acpCommands = {}) {
  return new ChildManager({
    config: {
      residencyMetering: false,
      homeRoot: "/tmp/flotilla-manager-route-homes",
      portBase: 43_100,
      portSpan: 16,
      budgetMb: 1_024,
      maxChildren: 4,
      delegationMax: 2,
      podMaxInflight: 1,
      billingParkEnabled: false,
      respawnAttempts: 3,
      respawnBackoffMs: [2_000, 4_000, 8_000],
    },
    registryClient: { register: async () => ({}), deregister: async () => ({}), heartbeat: async () => ({}) },
    clientFactory: null,
    harnessRegistry: createHarnessRegistry({ acpCommands }),
    log,
  });
}

test("acquire('flotilla:doubao') routes to the flotilla lane and refuses ONCE at the bridge", async () => {
  // "Refused once" is counted from the respawn loop's own log, not a wall
  // clock: a 5s bound false-reds on a loaded CI runner.
  const warnings = [];
  const log = { log() {}, warn: (...args) => warnings.push(args.join(" ")), error() {} };
  await assert.rejects(
    manager(log).acquire({ metadata: { harness: "flotilla:doubao" }, agentId: "a1" }),
    (e) => {
      // Hosted (not "does not host"), and the refusal names the real gap.
      assert.equal(e.code, "UNSUPPORTED_HARNESS");
      assert.match(e.message, /routes to the flotilla session layer/);
      assert.match(e.message, /task 15\.4/);
      return true;
    },
  );
  // A permanent refusal must NOT burn the respawn budget (2+4+8s backoff):
  // a retry would log "cold-start attempt N/4".
  assert.deepEqual(warnings.filter((w) => w.includes("cold-start attempt")), [], "refusal must not be retried as a cold start");
});

test("acquire('flotilla:nope') is still refused as unknown at the preflight (negative control)", async () => {
  await assert.rejects(
    manager().acquire({ metadata: { harness: "flotilla:nope" }, agentId: "a2" }),
    (e) => {
      assert.equal(e.code, "UNSUPPORTED_HARNESS");
      assert.match(e.message, /does not host harness 'flotilla:nope'/);
      return true;
    },
  );
});

test("production allowlist: acquire('flotilla:claude-code') stays on the flotilla lane", async () => {
  // Production's allowlist is exactly {"acp-claude-code": ["claude-code-acp"]}
  // (fd-infra-deploy/all-services/prod/agent-runner-serving.yaml:223). The
  // catalog registers `flotilla:claude-code` as an alias of `claude-code`, so
  // alias resolution used to hand the manager `acp-claude-code` and the turn
  // ran on the legacy acp.js lane — the exact silent bypass the session layer
  // exists to prevent (review r4 must-fix #1). The discriminator: the honest
  // flotilla bridge refusal, not `spawn claude-code-acp ENOENT` from the ACP
  // lane (that binary is absent here, so a hijacked route fails differently).
  await assert.rejects(
    manager(LOG, { "acp-claude-code": ["claude-code-acp"] })
      .acquire({ metadata: { harness: "flotilla:claude-code" }, agentId: "a3" }),
    (e) => {
      assert.equal(e.code, "UNSUPPORTED_HARNESS");
      assert.match(e.message, /routes to the flotilla session layer/);
      assert.doesNotMatch(e.message, /spawn .*ENOENT/);
      return true;
    },
  );
});
