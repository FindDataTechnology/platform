// Surface deployed harness to callers (surface-deployed-harness-to-callers 2.1)
//
//   node --test test/surface-deployed-harness-to-callers.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { deployToRegistry } from "../lib/agent-serving.js";

// Every registry call succeeds; agent list is empty (no port occupancy).
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ total_count: 0, items: [], has_next: false }) });

function manifestWith(serving) {
  return {
    name: "pack",
    agents: [{ id: "agent1", name: "Agent 1", persona: "p", serving: { protocol: "a2a", ...serving } }],
  };
}

async function deploy({ manifest, harnessOverrides }) {
  return deployToRegistry({
    packId: "p1",
    version: 1,
    manifest,
    runnerBaseUrl: "http://runner:8791",
    packsPublicBase: "http://packs",
    fetchImpl: fakeFetch,
    harnessOverrides,
    reassuranceDelays: [],
  });
}

test("deployed[] echoes the effective harness (deployer choice)", async () => {
  const out = await deploy({ manifest: manifestWith({ harness: "dsh" }), harnessOverrides: { agent1: "acp-claude-code" } });
  assert.equal(out.deployed[0].harness, "acp-claude-code");
});

test("deployed[] echoes the serving-declared harness when no override", async () => {
  const out = await deploy({ manifest: manifestWith({ harness: "dsh" }), harnessOverrides: {} });
  assert.equal(out.deployed[0].harness, "dsh");
});

test("deployed[] harness is null when nothing is declared (runner default)", async () => {
  const out = await deploy({ manifest: manifestWith({}), harnessOverrides: {} });
  assert.equal(out.deployed[0].harness, null);
});
